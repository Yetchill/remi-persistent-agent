from ..database import dump
from ..tools.registry import READ, WRITE, execute
from ..trace import complete
from .actions import FormatError, Invalid, parse
from .context import build
from .observation import observation, receipt

MAX_STEPS = 5


async def run(runtime, provider, event, user, forced=False):
    db = runtime.db
    heartbeat = user is None
    with db.sql:
        metadata, messages = build(runtime, provider, user, forced)
    previous = None
    retried = False
    for step in range(1, MAX_STEPS + 1):
        if heartbeat:
            runtime.scheduler.status.update(lastProviderRequestAt=db.now())
        try:
            raw = await complete(
                db, provider, messages, event, step, heartbeat, metadata
            )
        finally:
            if heartbeat:
                runtime.scheduler.status.update(lastProviderResponseAt=db.now())
        try:
            batch = parse(raw)
        except FormatError:
            if heartbeat or retried or step == MAX_STEPS:
                raise
            retried = True
            with db.sql:
                db.trace(event, "response_format_retry", agentStep=step)
            messages.append(
                dict(
                    role="user",
                    content='[FORMAT CORRECTION] Return only JSON {"actions":[...]} with speak or skill_call. Use previous observations. Do not repeat completed operations.',
                )
            )
            continue
        calls = [a for a in batch if a["type"] == "skill_call"]
        if not calls:
            if heartbeat:
                if forced and (len(batch) != 1 or batch[0]["type"] != "speak"):
                    messages.append(
                        dict(
                            role="user",
                            content="[FORCE SPEAK CONTRACT VIOLATION] Return exactly one safe speak.",
                        )
                    )
                    continue
                if len(batch) != 1 or batch[0]["type"] not in (
                    "speak",
                    "noop",
                    "wander",
                    "sleep",
                    "wake",
                ):
                    raise Invalid("Unsafe heartbeat")
            return batch
        if len(calls) != len(batch):
            messages.append(
                dict(
                    role="user",
                    content="[SKILL STEP NORMALIZED] Mixed step rejected. Nothing in this step ran. Send only tool calls or only final actions.",
                )
            )
            continue
        for call in calls:
            name = call["skillId"]
            if previous == call:
                result = dict(ok=False, error="Repeated identical Skill call blocked")
            else:
                result = execute(runtime, call, event, user)
            previous = call
            evidence = receipt(name, result)
            with db.sql:
                db.trace(
                    event,
                    "skill:" + (name if name in READ or name in WRITE else "unknown"),
                    result.get("error"),
                    agentStep=step,
                    **({"receipt": evidence} if evidence else {}),
                )
            messages.extend(
                [
                    dict(role="assistant", content=dump(call)),
                    dict(
                        role="user",
                        content="[SKILL OBSERVATION]\n" + observation(name, result),
                    ),
                ]
            )
    with db.sql:
        db.trace(event, "agent_step_limit", "step_limit")
    return (
        []
        if heartbeat
        else [
            dict(
                type="speak",
                text="我试了几次，但这次没能可靠完成。你可以换个说法再试一次。",
            )
        ]
    )
