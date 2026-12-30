import itertools
import unicodedata
from datetime import datetime

from ..clock import snapshot

HOUR = 3600000


def quiet(s, now):
    start, end = s["quietHoursStart"], s["quietHoursEnd"]
    current = datetime.fromtimestamp(now / 1000).strftime("%H:%M")
    return s["quietHoursEnabled"] and (
        start <= current < end if start <= end else current >= start or current < end
    )


def limits(db):
    s, now = db.setting("settings"), db.now()
    last_speech, hour_count = db.sql.execute(
        """
        SELECT max(timestamp),count(*) FILTER(WHERE timestamp>?)
        FROM (SELECT timestamp FROM proactive_messages ORDER BY seq DESC LIMIT 100)
        WHERE timestamp<=?""",
        (now - HOUR, now),
    ).fetchone()
    cooldown = (
        s["proactiveCooldownMinutes"]
        * 60000
        * {"low": 1.5, "normal": 1, "high": 0.6}[s["proactiveFrequency"]]
    )
    last = db.setting("state").get("lastUserInteractionAt")
    return dict(
        proactiveMessagesThisHour=hour_count,
        cooldownRemainingMs=max(0, int(last_speech + cooldown - now))
        if last_speech is not None
        else 0,
        recentInteractionRemainingMs=max(0, last + 300000 - now)
        if last is not None
        else 0,
    )


def gate(db, visible, forced=False):
    s = db.setting("settings")
    activity = db.setting("state")["activity"]
    if visible:
        return "visible_bubble"
    if not s["agentHeartbeat"]:
        return "heartbeat_disabled"
    if not s["proactiveInteraction"]:
        return "proactive_interaction_off"
    if s["doNotDisturb"]:
        return "do_not_disturb"
    if quiet(s, db.now()):
        return "quiet_hours"
    if activity == "sleeping":
        return "agent_sleeping"
    if activity in ("thinking", "talking"):
        return "agent_busy"
    if not forced:
        history = limits(db)
        if history["recentInteractionRemainingMs"]:
            return "recent_user_interaction"
        if history["proactiveMessagesThisHour"] >= s["maxProactiveMessagesPerHour"]:
            return "hourly_limit"
        if history["cooldownRemainingMs"]:
            return "cooldown"
    return None


def signals(db, now):
    state = db.setting("state")
    count, overdue, soon = db.sql.execute(
        """
        SELECT count(*),count(*) FILTER(WHERE due_at<=?),count(*) FILTER(WHERE due_at>? AND due_at<=?)
        FROM tasks WHERE kind='reminder' AND status='pending'""",
        (now, now, now + HOUR),
    ).fetchone()
    interaction = {}
    for role in ("User", "Agent"):
        last = state.get(f"last{role}InteractionAt")
        if last is not None and last <= now:
            interaction[f"minutesSince{role}Interaction"] = (now - last) // 60000
    return dict(
        localTime=snapshot(now),
        companion={k: state.get(k) for k in ("mood", "activity", "currentGoal")},
        interaction=interaction,
        proactiveHistory=dict(
            messagesThisHour=limits(db)["proactiveMessagesThisHour"],
            recentMessages=[r["text"] for r in reversed(db.rows("proactive", 4))],
        ),
        pendingReminders=dict(
            count=count,
            overdueCount=overdue,
            dueSoonCount=soon,
        ),
    )


def normalize(t):
    return "".join(c for c in unicodedata.normalize("NFKC", t).lower() if c.isalnum())


def safe_speech(db, text):
    if not text.strip() or len(text.strip()) > 80:
        return False
    a = normalize(text)
    for row in db.rows("proactive", 8):
        b = normalize(row["text"])
        if a == b:
            return False
        if min(len(a), len(b)) >= 8:
            left, right = set(itertools.pairwise(a)), set(itertools.pairwise(b))
            if 2 * len(left & right) / (len(left) + len(right)) >= 0.82:
                return False
    return True
