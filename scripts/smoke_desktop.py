"""Run only the workspace's debug binary built with tauri/custom-protocol."""

import os
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from remi.cli import ClientError, rpc
from remi.database import dump


def wait(check, seconds=15):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        try:
            result = check()
            if result:
                return result
        except (ClientError, OSError):
            pass
        time.sleep(0.2)
    raise AssertionError(f"Timed out waiting for {check}")


def smoke(root):
    os.environ.update(
        REMI_HOME=str(root),
        REMI_OFFLINE_SCRIPT='["离线测试完成。","共享服务测试通过。"]',
    )
    binary = Path(__file__).resolve().parents[1] / "src-tauri/target/debug/remi"

    if "--bundle" in sys.argv:
        binary = binary.parent / "bundle/macos/Remi.app/Contents/MacOS/remi"

    def status():
        return rpc("status", start=False, timeout=2)

    def started():
        with sqlite3.connect(f"file:{root}/agent.sqlite3?mode=ro", uri=True) as db:
            return db.execute(
                "SELECT count(*) FROM traces WHERE action_type='APP_STARTED'"
            ).fetchone()[0]

    if "--legacy" in sys.argv:
        legacy = sqlite3.connect(root / "agent.sqlite3")
        try:
            with legacy:
                legacy.execute("""CREATE TABLE records(seq INTEGER PRIMARY KEY,kind TEXT NOT NULL,
                    id TEXT NOT NULL,data TEXT NOT NULL CHECK(json_valid(data)),UNIQUE(kind,id))""")
                legacy.execute(
                    "INSERT INTO records(kind,id,data) VALUES('message','old',?)",
                    (
                        dump(
                            dict(
                                id="old",
                                role="user",
                                content="合成旧库消息",
                                timestamp=1,
                            )
                        ),
                    ),
                )
        finally:
            legacy.close()

    app = subprocess.Popen([binary])
    try:
        initial = wait(status)
        assert initial["offline"]
        wait(started)
        print("Pet WebView started", flush=True)
        if "--legacy" in sys.argv:
            assert rpc("get_recent_messages")[0]["id"] == "old"
            print("Desktop upgraded synthetic records database", flush=True)
        subprocess.run([binary], check=True, timeout=6)
        assert status()["pid"] == initial["pid"] and app.poll() is None
        print("Duplicate desktop exited", flush=True)
        rpc("stop", start=False)
        wait(lambda: status()["pid"] != initial["pid"])
        print("Reconnected to a fresh service", flush=True)
        task = rpc("create_task_item", kind="reminder", title="离线提醒测试", dueAt=1)

        def delivered():
            rows = rpc("list_task_items", kind="reminder", includeCompleted=True)
            return (
                len(rows) == 1
                and rows[0]["id"] == task["id"]
                and rows[0].get("deliveredAt")
            )

        when = wait(delivered)
        print("Native reminder acknowledged", flush=True)
        rpc(
            "update_app_settings",
            settings=dict(heartbeatDevMode=True, agentHeartbeatIntervalSeconds=10),
        )

        last = None

        def rendered():
            nonlocal last
            d = rpc("get_heartbeat_diagnostics")
            state = tuple(
                d.get(k)
                for k in (
                    "schedulerRunning",
                    "lastBubbleVisible",
                    "gateStatus",
                    "lastBlockReason",
                    "providerStatus",
                    "decisionStatus",
                    "bubbleStatus",
                )
            )
            if state != last:
                print(
                    "Scheduler, visibility, gate, block, provider, decision, bubble",
                    state,
                    flush=True,
                )
                last = state
            return d["bubbleStatus"] == "RENDERED" and d.get("lastBubbleRenderedAt")

        wait(rendered, 22)
        assert when == delivered()
        assert rpc("get_recent_messages")[-1]["content"] == "离线测试完成。"
        print("Scheduled heartbeat returned through React and rendered", flush=True)
        before = status()["pid"]
        answer = subprocess.check_output(
            [sys.executable, "-I", "-m", "remi", "chat", "共享测试"],
            text=True,
            timeout=5,
        )
        assert answer.strip() == "共享服务测试通过。"
        assert rpc("get_recent_messages")[-1]["content"] == answer.strip()
        assert status()["pid"] == before and when == delivered()
        print("CLI used the same service and history", flush=True)
    finally:
        if app.poll() is None:
            app.terminate()
        app.wait(timeout=5)
        try:
            rpc("stop", start=False)
        except (ClientError, OSError):
            pass
        wait(lambda: not (root / "agent.sock").exists(), 5)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="remi-desktop-") as tmp:
        smoke(Path(tmp))
