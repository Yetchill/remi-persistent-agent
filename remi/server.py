"""One local service per private data directory. JSON lines, with one visibility challenge before proactive speech."""

import asyncio
import fcntl
import json
import os
import signal
from pathlib import Path

from .agent.runtime import Runtime
from .commands import dispatch
from .config import home, prepare
from .database import Database, dump, uid
from .provider import ProviderError, Scripted, configure, models

MAX_BYTES = 8 * 1024 * 1024


class Service:
    def __init__(self, root, provider=None):
        self.root = root
        self.db = Database(root / "agent.sqlite3")
        self.agent = Runtime(self.db, provider)
        self.stop = asyncio.Event()
        self.connections = set()
        self.last = asyncio.get_running_loop().time()
        self.login = None
        with self.db.sql:
            if self.db.setting("state")["activity"] in ("thinking", "talking"):
                self.db.patch("state", activity="idle")
            self.db.trace(uid(), "SERVICE_STARTED")

    async def call(self, cmd, args, visibility=None):
        agent = self.agent
        if cmd == "status":
            return dict(pid=os.getpid(), protocol=1, offline=agent.provider is not None)
        if cmd == "stop":
            self.stop.set()
            return True
        if cmd == "chat":
            return await agent.chat(args["text"])
        if cmd == "heartbeat":
            agent.scheduler.visible = args["visible"]
            return await agent.check(
                args.get("force", False), args.get("source", "manual"), visibility
            )
        if cmd == "list_provider_models":
            return await models(self.db, args)
        if cmd == "codex_models":
            from .codex import run

            if not args["login"]:
                return await run()
            if self.login:
                raise ProviderError("已有登录正在进行")
            self.login = asyncio.create_task(run(login=True))
            try:
                return await self.login
            except asyncio.CancelledError:
                raise ProviderError("登录已取消") from None
            finally:
                self.login = None
        if cmd == "cancel_codex_login":
            if self.login:
                self.login.cancel()
            return
        # A clear, profile swap or model change must not split a chat turn.
        if cmd in (
            "clear_current_conversation",
            "import_companion_profile",
            "app_closing",
            "save_provider",
            "delete_provider",
            "set_active_model",
            "set_provider_credential",
            "replace_provider_credential",
            "remove_provider_credential",
            "configure",
        ):
            async with agent.queue:
                with self.db.sql:
                    if cmd == "configure":
                        key, mid = uid(), uid()
                        p = dict(
                            id=key,
                            type="openai-compatible",
                            baseUrl=args["url"],
                            displayName=args["name"],
                            enabled=True,
                            models=[
                                dict(
                                    id=mid,
                                    modelId=args["model"],
                                    displayName=args["model"],
                                    enabled=True,
                                )
                            ],
                        )
                        configure(self.db, "save_provider", dict(provider=p))
                        if args.get("apiKey"):
                            configure(
                                self.db,
                                "set_provider_credential",
                                dict(providerId=key, apiKey=args["apiKey"]),
                            )
                        return configure(
                            self.db,
                            "set_active_model",
                            dict(providerId=key, modelId=mid),
                        )
                    return dispatch(self, cmd, args)
        with self.db.sql:
            return dispatch(self, cmd, args)

    async def handle(self, reader, writer):
        task = asyncio.current_task()
        self.connections.add(task)
        try:
            try:
                line = await asyncio.wait_for(reader.readline(), 5)
                if not line.endswith(b"\n"):
                    return
                request = json.loads(line)

                async def visibility():
                    writer.write(b'{"check":"visible"}\n')
                    await writer.drain()
                    reply = await asyncio.wait_for(reader.readline(), 3)
                    return (
                        json.loads(reply).get("visible") is not False if reply else True
                    )

                async with asyncio.timeout(
                    315 if request.get("cmd") == "codex_models" else 170
                ):
                    result = await self.call(
                        request["cmd"], request.get("args", {}), visibility
                    )
                reply = dump({"value": result}).encode()
                if len(reply) > MAX_BYTES:
                    raise ProviderError("响应过大")
            except TimeoutError:
                reply = dump(dict(error="请求超时，请先检查操作结果")).encode()
            except ProviderError as e:
                reply = dump(dict(error=str(e))).encode()
            except Exception as e:
                with self.db.sql:
                    self.db.trace(uid(), "rpc_error", type(e).__name__)
                reply = dump(dict(error="请求无效或本地操作失败")).encode()
            writer.write(reply + b"\n")
            await writer.drain()
        except ConnectionError:
            pass
        finally:
            writer.close()
            self.connections.discard(task)
            self.last = asyncio.get_running_loop().time()


async def serve(root, provider=None, idle=90):
    path = root / "agent.sock"
    with (root / "agent.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        if path.is_socket():
            path.unlink()
        service = Service(root, provider)
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, service.stop.set)
        try:
            async with await asyncio.start_unix_server(
                service.handle, path, limit=MAX_BYTES
            ) as server:
                while not service.stop.is_set():
                    try:
                        await asyncio.wait_for(service.stop.wait(), 1)
                    except TimeoutError:
                        if (
                            not service.connections
                            and loop.time() - service.last >= idle
                        ):
                            break
                server.close()
            if service.connections:
                _, pending = await asyncio.wait(service.connections, timeout=3)
                for t in pending:
                    t.cancel()
                await asyncio.gather(*pending, return_exceptions=True)
        finally:
            path.unlink(missing_ok=True)
            with service.db.sql:
                service.db.trace(uid(), "SERVICE_STOPPED")
            service.db.sql.close()


def main():
    os.umask(0o077)
    script = os.environ.get("REMI_OFFLINE_SCRIPT")
    if script and (
        not os.environ.get("REMI_HOME")
        or home() == Path.home() / "Library/Application Support/RemiAgent"
    ):
        raise SystemExit("离线服务需要独立 REMI_HOME")
    root = prepare(home())
    provider = Scripted(json.loads(script)) if script else None
    asyncio.run(serve(root, provider))


if __name__ == "__main__":
    main()
