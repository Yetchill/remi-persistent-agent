"""A desktop tick is also a liveness signal. Only a ready UI can lease reminders."""

import random

from .agent.heartbeat import limits


class Scheduler:
    def __init__(self, db):
        self.db = db
        self.visible = False
        self.last_tick = None
        self.started = db.now()
        self.status = dict(
            inFlight=False,
            gateStatus="N/A",
            providerStatus="NOT_CALLED",
            decisionStatus="N/A",
            bubbleStatus="NOT_EMITTED",
        )
        self.reset()

    def reset(self):
        settings = self.db.setting("settings")
        interval = round(
            settings["agentHeartbeatIntervalSeconds"] * random.uniform(750, 1250)
        )
        if settings["heartbeatDevMode"]:
            interval = min(30000, max(10000, interval))
        self.next = self.db.now() + interval

    def diagnostics(self):
        s = self.db.setting("settings")
        return dict(
            self.status,
            enabled=s["agentHeartbeat"],
            schedulerRunning=self.last_tick is not None
            and self.db.now() - self.last_tick < 5000,
            schedulerStartedAt=self.started,
            nextHeartbeatAt=self.next,
            lastTickAt=self.last_tick,
            quietHoursEnabled=s["quietHoursEnabled"],
            quietHoursStart=s["quietHoursStart"],
            quietHoursEnd=s["quietHoursEnd"],
            doNotDisturb=s["doNotDisturb"],
            devMode=s["heartbeatDevMode"],
            proactiveInteractionEnabled=s["proactiveInteraction"],
            **limits(self.db),
        )

    def report(self, stage, visible=None):
        suffix = stage.removeprefix("bubble_")
        if suffix in ("emitted", "received", "rendered", "suppressed"):
            # Renderer and emitter use independent IPC connections.
            order = ["NOT_EMITTED", "EMITTED", "RECEIVED", "RENDERED", "SUPPRESSED"]
            if suffix == "rendered" and visible is False:
                suffix = "suppressed"
            if order.index(suffix.upper()) >= order.index(self.status["bubbleStatus"]):
                self.status["bubbleStatus"] = suffix.upper()
            self.status["lastBubble" + suffix.title() + "At"] = self.db.now()

    def tick(self, visible, ready):
        now = self.db.now()
        self.last_tick = now
        self.visible = visible
        self.status["lastBubbleVisible"] = visible
        if not ready or visible:
            return {}
        reminder = self.db.claim_due(now, 30000)
        if reminder:
            return dict(reminder=reminder)
        if (
            self.next <= now
            and self.db.setting("settings")["agentHeartbeat"]
            and not self.status["inFlight"]
        ):
            self.reset()
            return dict(heartbeat=True)
        return {}

    def acknowledge(self, key, token, shown):
        return self.db.acknowledge(key, token, shown)
