"""Local process tests. No ambient provider, key or user data."""

import concurrent.futures
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from remi.cli import ClientError, rpc


class ProcessTests(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/private/tmp", prefix="remi-test-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict(
            os.environ,
            REMI_HOME=tmp.name,
            REMI_OFFLINE_SCRIPT='["one","two","three","four"]',
        )
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(self.stop)

    def stop(self):
        try:
            rpc("stop", start=False, timeout=3)
        except (ClientError, OSError):
            pass
        for _ in range(50):
            if not (self.root / "agent.sock").exists():
                break
            time.sleep(0.02)

    def cli(self, *args):
        return subprocess.run(
            [sys.executable, "-I", "-m", "remi", *args],
            text=True,
            capture_output=True,
            timeout=10,
            check=True,
        ).stdout.strip()

    def test_concurrent_start_and_turns(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            replies = list(pool.map(lambda n: self.cli("chat", str(n)), range(4)))
        self.assertEqual(set(replies), {"one", "two", "three", "four"})
        self.assertTrue(rpc("status")["offline"])
        self.assertEqual(
            [r["role"] for r in rpc("get_recent_messages")], ["user", "assistant"] * 4
        )
        self.assertEqual((self.root / "agent.sqlite3").stat().st_mode & 0o777, 0o600)
        self.cli("stop")
        self.assertFalse((self.root / "agent.sock").exists())

    def test_crash_reconnect_history(self):
        self.assertEqual(self.cli("chat", "你好"), "one")
        status = rpc("status", start=False)
        self.assertTrue(status["offline"])
        os.kill(status["pid"], signal.SIGKILL)
        for _ in range(100):
            try:
                rpc("status", start=False, timeout=0.1)
            except (ClientError, OSError):
                break
            time.sleep(0.02)
        self.assertNotEqual(rpc("status")["pid"], status["pid"])
        self.assertIn("你好", self.cli("history"))

    def test_no_replay_after_disconnect_or_timeout(self):
        path = self.root / "agent.sock"
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(path))
            listener.listen()
            listener.settimeout(0.5)

            def receive():
                client, _ = listener.accept()
                with client:
                    self.assertIn(b"chat", client.recv(4096))
                    time.sleep(0.06)

            with concurrent.futures.ThreadPoolExecutor() as pool:
                for timeout, error in [(0.01, TimeoutError), (1, ClientError)]:
                    future = pool.submit(receive)
                    with self.assertRaises(error):
                        rpc("chat", text="do not replay", timeout=timeout)
                    future.result()
            with self.assertRaises(TimeoutError):
                listener.accept()
        path.unlink()

    def test_local_provider_over_http(self):
        import json
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        from remi.database import dump

        os.environ.pop("REMI_OFFLINE_SCRIPT")
        os.environ["no_proxy"] = "127.0.0.1"
        requests = []

        class LocalModel(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def respond(self, body):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(dump(body).encode())

            def do_GET(self):
                self.respond({"data": [{"id": "fake"}]})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                requests.append((self.path, self.headers.get("Authorization"), body))
                content = (
                    dump(
                        dict(
                            type="skill_call",
                            skillId="notes.create",
                            input=dict(content="hello"),
                        )
                    )
                    if len(requests) == 1
                    else "已记录"
                )
                self.respond({"choices": [{"message": {"content": content}}]})

        with HTTPServer(("127.0.0.1", 0), LocalModel) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}/v1"
                catalog = rpc(
                    "configure", url=url, model="fake", name="fixture", apiKey="dummy"
                )
                models = rpc(
                    "list_provider_models",
                    baseUrl=url,
                    providerId=catalog["activeProviderId"],
                )
                self.assertEqual(models[0]["id"], "fake")
                self.assertEqual(self.cli("chat", "请记一条笔记"), "已记录")
                self.assertEqual(len(requests), 2)
                self.assertEqual(
                    requests[0][:2], ("/v1/chat/completions", "Bearer dummy")
                )
                self.assertIn(
                    "SKILL OBSERVATION", requests[1][2]["messages"][-1]["content"]
                )
                self.assertEqual(len(rpc("search_notes")), 1)
            finally:
                server.shutdown()
                thread.join()
