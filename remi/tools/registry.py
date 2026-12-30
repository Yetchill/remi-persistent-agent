import json

from ..config import PROMPTS
from ..memory.manager import MemoryDenied
from ..trace import overview
from .builtin import agenda, items, text, time_tool

TOOLS = json.loads((PROMPTS / "tools.json").read_text())
READ = {t["id"] for t in TOOLS if t["permission"] == "SAFE_READ"}
WRITE = {t["id"] for t in TOOLS if t["permission"] == "LOCAL_WRITE"}


def describe(heartbeat):
    return "\n".join(
        f"{'read' if t['id'] in READ else 'write'} {t['id']}({t['parameters']}) {t['description']}".strip()
        for t in TOOLS
        if t["id"] in READ or not heartbeat and t["id"] in WRITE
    )


def execute(runtime, call, event, user):
    name, args = call["skillId"], call["input"]
    if name not in READ and name not in WRITE:
        return dict(ok=False, error="Skill is unavailable")
    if user is None and name not in READ:
        return dict(ok=False, error="Heartbeat cannot invoke LOCAL_WRITE")
    try:
        with runtime.db.sql:
            return dict(ok=True, output=dispatch(runtime, name, args, event, user))
    except MemoryDenied:
        return dict(
            ok=False,
            error="Memory unchanged. Require a direct current user statement about the same subject and attribute. Ask for clarification.",
        )
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError, OSError):
        return dict(
            ok=False,
            error="Invalid arguments or unknown item. Check the tool signature and ID.",
        )


def dispatch(runtime, name, args, event, user):
    db, mem = runtime.db, runtime.memory
    group, op = name.split(".")
    limit = max(1, min(50, int(args.get("limit", 6 if group == "memory" else 20))))
    if group == "time":
        return time_tool(op, args, db.now())
    if group in ("notes", "todo", "reminder"):
        return items(db, group, op, args, limit)
    if name == "tasks.agenda":
        return agenda(db, limit)
    if name == "memory.save":
        return mem.grounded(args, user, event)
    if name == "memory.update":
        text(args, "content")
        return mem.grounded(args, user, event, target=text(args, "memoryId"))
    if name == "memory.inspect":
        return mem.inspect("get_memory_detail", text(args, "memoryId"))
    if name == "memory.search":
        return mem.retrieve(text(args, "query"), limit)
    if name == "relationship.summary":
        return dict(summary=mem.relationship())
    if name == "companion.status":
        return dict(
            petState=db.setting("state"), interactionPolicy=db.setting("settings")
        )
    if name == "diagnostics.runtime":
        return dict(overview(db), heartbeat=runtime.scheduler.diagnostics())
    raise ValueError("Unknown tool")
