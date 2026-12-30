import os
from pathlib import Path

PROMPTS = Path(__file__).parent / "prompts"
DEFAULTS = dict(
    petName="Remi",
    petSize="large",
    autoWander=False,
    wanderIntervalSeconds=30,
    movementSpeed="normal",
    proactiveInteraction=True,
    proactiveFrequency="normal",
    agentHeartbeat=True,
    agentHeartbeatIntervalSeconds=600,
    heartbeatDevMode=False,
    proactiveCooldownMinutes=30,
    maxProactiveMessagesPerHour=2,
    doNotDisturb=False,
    quietHoursEnabled=False,
    quietHoursStart="23:00",
    quietHoursEnd="08:00",
)
PET = dict(mood="neutral", activity="idle", x=120, y=120, opacity=1.0)
SOUL = dict(content=(PROMPTS / "SOUL.md").read_text(), soulVersion=1)


def home():
    return (
        Path(
            os.environ.get("REMI_HOME")
            or Path.home() / "Library/Application Support/RemiAgent"
        )
        .expanduser()
        .resolve()
    )


def prepare(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise RuntimeError("请为 REMI_HOME 选择权限为 700 的个人目录")
    return path
