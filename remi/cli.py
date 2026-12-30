import argparse
import getpass
import json
import socket
import subprocess
import sys
import threading
import time

from .config import home, prepare
from .database import dump


class ClientError(Exception):
    pass


def connect(root, start):
    path = str(root / "agent.sock")
    client = socket.socket(socket.AF_UNIX)
    try:
        client.connect(path)
    except (FileNotFoundError, ConnectionRefusedError):
        client.close()
        if not start:
            raise ClientError("服务未运行") from None
        prepare(root)
        # Only retry connecting. Never replay a request after sending any bytes.
        child = subprocess.Popen(
            [sys.executable, "-I", "-m", "remi.server"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        threading.Thread(target=child.wait, daemon=True).start()
        for _ in range(100):
            time.sleep(0.03)
            try:
                return connect(root, False)
            except ClientError:
                if child.poll() not in (None, 0):
                    break
        raise ClientError("服务启动失败，请用 remi serve 查看原因") from None
    return client


def rpc(cmd, start=True, timeout=180, **args):
    root = home()
    if root.exists():
        prepare(root)
    with connect(root, start) as client:
        client.settimeout(timeout)
        client.sendall((dump(dict(cmd=cmd, args=args)) + "\n").encode())
        with client.makefile("rb") as stream:
            line = stream.readline(8388610)
        if not line.endswith(b"\n"):
            raise ClientError("服务连接中断，未自动重发")
        reply = json.loads(line)
        if "error" in reply:
            raise ClientError(reply["error"])
        return reply["value"]


def chat(text):
    for result in rpc("chat", text=text):
        if "message" in result:
            print(result["message"]["content"])


def main():
    parser = argparse.ArgumentParser(prog="remi")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("chat").add_argument("text", nargs="*")
    for name in ("serve", "status", "stop", "history", "start"):
        commands.add_parser(name)
    setup = commands.add_parser("configure")
    setup.add_argument("--url", required=True)
    setup.add_argument("--model", required=True)
    setup.add_argument("--name", default="API")
    args = parser.parse_args()
    try:
        match args.command:
            case "serve":
                from .server import main as serve

                serve()
            case "chat":
                if args.text:
                    chat(" ".join(args.text))
                else:
                    while True:
                        try:
                            line = input("你 > " if sys.stdin.isatty() else "")
                        except EOFError:
                            break
                        if line.strip() in ("/exit", "/quit"):
                            break
                        if line.strip():
                            chat(line)
            case "configure":
                secret = getpass.getpass("API Key（本地无密钥服务可留空）> ")
                rpc(
                    "configure",
                    url=args.url,
                    name=args.name,
                    model=args.model,
                    apiKey=secret,
                )
                print("已选择", args.model)
            case "status" | "start":
                print(dump(rpc("status", start=args.command == "start")))
            case "history":
                for row in rpc("get_recent_messages", limit=12):
                    print(row["role"], row["content"])
            case "stop":
                rpc("stop", start=False)
                for _ in range(100):
                    if not (home() / "agent.sock").exists():
                        break
                    time.sleep(0.05)
                else:
                    raise ClientError("等待服务退出超时")
    except (OSError, RuntimeError, ClientError, ValueError) as exc:
        parser.exit(1, f"Remi · {exc}\n")
    except KeyboardInterrupt:
        parser.exit(130)


if __name__ == "__main__":
    main()
