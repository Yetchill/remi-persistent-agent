import json

from ..clock import snapshot
from ..config import PROMPTS
from ..database import dump
from ..tools.registry import describe
from .heartbeat import signals


def timeline(db, history):
    # The model sees plain role/content messages. Correlate timestamps by
    # ordinal, not by matching or quoting user-controlled message text.
    events = {}
    times = []
    for index, row in enumerate(history, 1):
        sent = snapshot(row["timestamp"])
        times.append(
            dict(
                index=index,
                role=row["role"],
                timestamp=row["timestamp"],
                local=sent["local"],
                timezone=sent["timezone"],
            )
        )
        if row.get("eventId"):
            events.setdefault(row["eventId"], index)
    receipts = []
    for row in db.recent_receipts(events):
        receipts.append(
            dict(
                messageIndex=events[row["eventId"]],
                skillId=row["actionType"][6:],
                ok=True,
                at=snapshot(row["timestamp"])["local"],
                result=json.loads(row["payloadJson"])["receipt"],
            )
        )
    return times, receipts[::-1]


def build(runtime, provider, user, forced):
    db = runtime.db
    heartbeat = user is None
    event = "AGENT_HEARTBEAT" if heartbeat else "USER_MESSAGE"
    soul = db.setting("soul")
    state = db.setting("state")
    now = db.now()
    history = db.history()
    times, receipts = timeline(db, history)
    rows = runtime.memory.retrieve(user or event)
    sections = {
        "SOUL": soul["content"],
        "SOUL VERSION": soul["soulVersion"],
        "AGENT IDENTITY": "Follow SOUL as your identity across model changes.",
        "RUNTIME BACKEND": f"Provider = {provider.name}\nModel ID = {provider.model}",
        "CURRENT STATE": dump(
            {k: state.get(k) for k in ("mood", "activity", "currentGoal")}
        ),
        "CURRENT EVENT": event,
        "CURRENT LOCAL TIME": dump(snapshot(now)),
        "MESSAGE TIMES": dump(times),
        "TIME POLICY": (
            "Indices start at 1 for the conversation following this system message. "
            "Interpret past time reports and relative dates at their send or lookup time. "
            "A different time now does not invalidate an earlier report. "
            "Tool permissions here apply only to this turn, including read-only heartbeats. "
            "Receipts document past success. Check current tasks before claiming a reminder "
            "is pending, delivered or cancelled. Missing receipts prove nothing."
        ),
        "TURN BOUNDARY": "Act only on this event. Do not repeat earlier requests unless explicitly asked.",
        "MEMORY POLICY": "Inferences are unconfirmed. Interpret relative dates against observedAt.",
    }
    if receipts:
        sections["RECENT TOOL RECEIPTS"] = dump(receipts)
    if rows:
        sections["RELEVANT MEMORIES"] = "\n".join(
            dump(dict(r, observedAt=snapshot(r["createdAt"])["iso"])) for r in rows
        )
    summary = runtime.memory.relationship()
    if summary:
        sections["RELATIONSHIP SUMMARY"] = summary
    sections["SKILL REGISTRY"] = describe(heartbeat)
    sections["AVAILABLE ACTIONS + OUTPUT CONTRACT"] = (
        PROMPTS / "actions.txt"
    ).read_text()
    if heartbeat:
        sections["HEARTBEAT SIGNALS"] = dump(signals(db, now))
    mode = "heartbeat" if heartbeat else "chat"
    sections[mode.upper() + " POLICY"] = (PROMPTS / (mode + ".txt")).read_text()
    if forced:
        sections["FORCE HEARTBEAT SPEAK E2E"] = (
            "Choose one brief harmless speak action."
        )
    system = "\n\n".join(f"[{k}]\n{v}" for k, v in sections.items())
    metadata = dict(
        soulVersion=soul["soulVersion"],
        retrievedMemoryIds=[r["id"] for r in rows],
        injectedMemoryCount=len(rows),
    )
    return metadata, [dict(role="system", content=system)] + [
        dict(role=r["role"], content=r["content"]) for r in history
    ]
