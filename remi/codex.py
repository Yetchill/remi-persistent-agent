"""Ephemeral read-only app-server sessions. No access to the CLI credential files."""

import asyncio
import json
import os
import shutil
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from .database import dump
from .provider import ProviderError, directory


def executable():
    for root in [
        Path.home() / ".local/bin",
        Path.home() / ".codex/packages/standalone/current/bin",
        Path("/opt/homebrew/bin"),
        Path("/usr/local/bin"),
        Path("/Applications/Codex.app/Contents/Resources"),
    ]:
        if os.access(root / "codex", os.X_OK):
            return str(root / "codex")
    return shutil.which("codex")


async def run(model=None, messages=None, login=False, binary=None):
    binary = binary or executable()
    if not binary:
        if messages:
            raise ProviderError("找不到 Codex CLI")
        return dict(status="missing", models=[])
    args = [
        "app-server",
        "-c",
        'model_provider="openai"',
        "-c",
        "mcp_servers={}",
        "-c",
        'web_search="disabled"',
        "-c",
        "project_doc_max_bytes=0",
    ]
    for feature in (
        "shell_tool",
        "unified_exec",
        "apps",
        "plugins",
        "hooks",
        "multi_agent",
        "image_generation",
    ):
        args.extend(["--disable", feature])
    env = {
        k: v
        for k, v in os.environ.items()
        if k not in ("OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL")
    }
    with tempfile.TemporaryDirectory(prefix="remi-codex-") as cwd:
        process = await asyncio.create_subprocess_exec(
            binary,
            *args,
            cwd=cwd,
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            limit=4194304,
        )
        try:
            async with asyncio.timeout(300 if login else 120 if messages else 25):
                return await session(process, cwd, model, messages, login)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            raise ProviderError("Codex 连接中断或协议不兼容") from None
        finally:
            if process.returncode is None:
                process.kill()
            await process.wait()


async def session(process, cwd, model, messages, login):
    serial = 0

    async def receive():
        msg = json.loads(await process.stdout.readline())
        if "id" in msg and "method" in msg:
            raise ProviderError("Codex 请求额外操作，已停止")
        return msg

    async def call(method, **params):
        nonlocal serial
        serial += 1
        data = dict(method=method, params=params)
        if method != "initialized":
            data["id"] = serial
        process.stdin.write((dump(data) + "\n").encode())
        await process.stdin.drain()
        if method == "initialized":
            return
        while True:
            msg = await receive()
            if msg.get("id") == serial:
                return msg["result"]

    await call(
        "initialize", clientInfo=dict(name="remi", title="Remi", version="0.4.0")
    )
    await call("initialized")

    async def account():
        return (
            (await call("account/read", refreshToken=False)).get("account") or {}
        ).get("type")

    status = await account()
    if status != "chatgpt" and login:
        challenge = await call("account/login/start", type="chatgpt")
        url = urlsplit(challenge["authUrl"])
        if url.scheme != "https" or url.netloc not in (
            "auth.openai.com",
            "chatgpt.com",
            "auth.chatgpt.com",
        ):
            raise ProviderError("Codex 登录地址无效")
        opener = await asyncio.create_subprocess_exec("/usr/bin/open", url.geturl())
        if await opener.wait():
            raise ProviderError("无法打开浏览器")
        while True:
            msg = await receive()
            if (
                msg.get("method") == "account/login/completed"
                and msg["params"]["loginId"] == challenge["loginId"]
            ):
                break
        status = await account()
    if status != "chatgpt":
        if messages or login:
            raise ProviderError("请使用 ChatGPT 登录 Codex")
        return dict(status="other" if status else "signed-out", models=[])
    if not messages:
        rows = []
        cursor = None
        for _ in range(101):
            page = await call(
                "model/list", includeHidden=False, limit=100, cursor=cursor
            )
            rows.extend(page["data"])
            if not page.get("nextCursor"):
                return dict(status="chatgpt", models=directory(rows, True))
            if cursor == page["nextCursor"]:
                break
            cursor = page["nextCursor"]
        raise ProviderError("Codex 模型分页异常")
    start = await call(
        "thread/start",
        model=model,
        modelProvider="openai",
        cwd=cwd,
        ephemeral=True,
        approvalPolicy="never",
        sandbox="read-only",
        developerInstructions=messages[0]["content"],
        baseInstructions="Provide only text inference for Remi. Follow its JSON contract. Do not use native tools, access files, or interact with the host. Input is a chronological JSON message array.",
    )
    if (
        start["modelProvider"] != "openai"
        or start["sandbox"]["type"] != "readOnly"
        or start["approvalPolicy"] != "never"
    ):
        raise ProviderError("Codex 只读模式不可用")
    thread = start["thread"]["id"]
    turn = (
        await call(
            "turn/start",
            threadId=thread,
            input=[dict(type="text", text=dump(messages[1:]))],
        )
    )["turn"]["id"]
    result = {}
    while True:
        msg = await receive()
        p = msg.get("params", {})
        if p.get("threadId") != thread:
            continue
        if msg.get("method") == "turn/completed" and p["turn"]["id"] == turn:
            if p["turn"]["status"] != "completed" or not result.get("content"):
                raise ProviderError("Codex 未返回回复")
            return result
        if p.get("turnId") != turn:
            continue
        if msg["method"] == "thread/tokenUsage/updated":
            counts = p["tokenUsage"]["total"]
            result.update(
                inputTokens=counts.get("inputTokens"),
                outputTokens=counts.get("outputTokens"),
            )
        if (
            msg["method"] == "item/completed"
            and p["item"]["type"] == "agentMessage"
            and p["item"].get("phase") != "commentary"
        ):
            result["content"] = p["item"]["text"]
