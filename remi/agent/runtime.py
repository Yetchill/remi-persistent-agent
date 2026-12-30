import asyncio

from ..database import uid
from ..memory.manager import Memory, MemoryDenied
from ..provider import ProviderError, selected
from ..scheduler import Scheduler
from . import heartbeat, loop
from .actions import Invalid

FALLBACK = "我刚才没有组织好回复。你可以再说一次，我会直接回答你。"


class Runtime:
    def __init__(self, db, provider=None, timeout=150):
        self.db = db
        self.provider = provider
        self.timeout = timeout
        self.memory = Memory(db)
        self.scheduler = Scheduler(db)
        self.queue = asyncio.Lock()
        self.waiting = 0

    async def chat(self, text):
        text = text.strip()
        if not 0 < len(text) <= 32000:
            raise ValueError("Invalid message")
        self.waiting += 1
        try:
            async with self.queue:
                event = uid()
                with self.db.sql:
                    self.db.add(
                        "message",
                        role="user",
                        content=text,
                        timestamp=self.db.now(),
                        eventId=event,
                    )
                    self.db.patch(
                        "state",
                        activity="thinking",
                        lastUserInteractionAt=self.db.now(),
                    )
                    self.db.trace(event, "USER_MESSAGE")
                try:
                    return await self.turn(event, text)
                finally:
                    with self.db.sql:
                        if self.db.setting("state")["activity"] in (
                            "thinking",
                            "talking",
                        ):
                            self.db.patch("state", activity="idle")
        finally:
            self.waiting -= 1

    async def check(self, forced=False, source="manual", visibility=None):
        async with self.queue:
            event = uid()
            status = self.scheduler.status
            status.update(
                lastBubbleRenderedAt=None,
                lastProviderError=None,
                inFlight=True,
                lastTriggerSource=source,
                lastGateMode="force_speak" if forced else "production",
                providerStatus="NOT_CALLED",
                decisionStatus="N/A",
                bubbleStatus="NOT_EMITTED",
                lastBlockReason=None,
            )
            try:
                return await self.turn(event, None, forced, visibility)
            except (ProviderError, TimeoutError):
                status.update(
                    providerStatus="ERROR", lastProviderError="provider_error"
                )
                return []
            finally:
                status.update(inFlight=False)
                with self.db.sql:
                    self.db.patch("state", lastHeartbeatAt=self.db.now())

    def blocked(self, event, forced, delivery=False):
        reason = heartbeat.gate(self.db, self.scheduler.visible, forced)
        if self.waiting:
            reason = "user_waiting"
        if (
            delivery
            and self.scheduler.last_tick is not None
            and self.db.now() - self.scheduler.last_tick > 5000
        ):
            reason = "desktop_offline"
        status = self.scheduler.status
        status.update(
            gateStatus="BLOCKED" if reason else "PASS",
            lastGateAllowed=not reason,
            lastBlockReason=reason,
        )
        if reason:
            status.update(lastResult="BLOCKED")
            with self.db.sql:
                self.db.trace(
                    event, "speak_blocked" if delivery else "heartbeat_blocked", reason
                )
        return reason

    async def turn(self, event, user, forced=False, visibility=None):
        proactive = user is None
        db = self.db
        if proactive and self.blocked(event, forced):
            return []
        try:
            provider = self.provider or selected(db)
            async with asyncio.timeout(self.timeout):
                batch = await loop.run(self, provider, event, user, forced)
            if proactive:
                self.scheduler.status.update(providerStatus="SUCCESS")
        except Invalid:
            with db.sql:
                db.trace(event, "invalid_agent_action", "validation")
            batch = [dict(type="noop")] if proactive else []
        except (ProviderError, TimeoutError):
            with db.sql:
                db.trace(event, "invalid_or_failed_response", "provider")
            raise
        if proactive:
            if not batch:
                return []
            a = batch[0]
            if a["type"] == "speak":
                if visibility:
                    self.scheduler.visible = await visibility()
                if self.blocked(event, forced, True):
                    return []
                if not heartbeat.safe_speech(db, a["text"]):
                    batch = [dict(type="noop")]
            decision = batch[0]["type"]
            self.scheduler.status.update(
                lastAgentDecision=decision,
                lastResult=decision.upper(),
                decisionStatus="SPEAK" if decision == "speak" else "NOOP",
            )
        elif not any(a["type"] == "speak" for a in batch):
            batch.append(dict(type="speak", text=FALLBACK))
        with db.sql:
            return [self.apply(a, event, user) for a in batch]

    def apply(self, a, event, user):
        db = self.db
        name = a["type"]
        result = dict(action=a)
        if name == "speak":
            now = db.now()
            result["message"] = db.add(
                "message",
                role="assistant",
                content=a["text"],
                timestamp=now,
                eventId=event,
            )
            db.patch("state", lastAgentInteractionAt=now)
            if user is None:
                db.add("proactive", text=a["text"], timestamp=now)
                db.trim("proactive", 100)
                self.scheduler.status["lastProactiveMessage"] = a["text"]
                db.trace(event, "proactive_speak")
        elif name == "remember":
            try:
                self.memory.grounded(a, user, event)
            except MemoryDenied:
                db.trace(event, "remember", "unconfirmed_memory")
                return dict(action=dict(type="noop"))
        else:
            patch = {
                "sleep": dict(activity="sleeping", mood="sleepy"),
                "wake": dict(activity="idle", mood="neutral"),
                "wander": dict(activity="wandering"),
                "set_activity": dict(activity=a.get("activity")),
                "set_goal": dict(currentGoal=a.get("goal")),
                "set_mood": dict(mood=a.get("mood")),
            }.get(name)
            if patch and (
                patch.get("activity") != "wandering"
                or db.setting("settings")["autoWander"]
            ):
                db.patch("state", **patch)
        db.trace(event, name)
        return result
