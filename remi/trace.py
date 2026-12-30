from collections import Counter

from .database import dump


def overview(db):
    counts = Counter(
        dict(
            db.sql.execute(
                "SELECT kind,count(*) FROM memories WHERE status='active' GROUP BY kind"
            )
        )
    )
    return dict(
        petState=db.setting("state"),
        memoryCount=sum(counts.values()),
        traceCount=db.sql.execute("SELECT count(*) FROM traces").fetchone()[0],
        semanticCount=counts["semantic"],
        episodicCount=counts["episodic"],
        relationshipCount=counts["relationship"],
        recentSkillCalls=list(
            db.select("trace", "action_type GLOB 'skill:*'", limit=10)
        ),
        recentFailures=list(db.select("trace", "success=0", limit=10)),
        lastProactiveAction=next(
            db.select("trace", "action_type='proactive_speak'", limit=1), None
        ),
    )


async def complete(db, provider, messages, event, step, heartbeat, metadata):
    started = db.now()
    log = db.log_bodies
    response = None
    try:
        response = await provider.complete(messages)
        return response["content"]
    finally:
        with db.sql:
            details = response or {}
            record = db.add(
                "request",
                timestamp=started,
                eventId=event,
                **metadata,
                agentStep=step,
                eventType="AGENT_HEARTBEAT" if heartbeat else "USER_MESSAGE",
                model=provider.model,
                provider=provider.name,
                latencyMs=db.now() - started,
                success=response is not None,
                error=None if response else "Provider error",
                inputTokens=details.get("inputTokens"),
                outputTokens=details.get("outputTokens"),
                hasBody=log,
            )
            if log:
                db.put(
                    "body",
                    record["id"],
                    [dump(messages), dump(response) if response else None],
                )
            db.trim("request", 200)
