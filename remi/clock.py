import time
from datetime import UTC, datetime

DAY = 86_400_000


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def snapshot(ms):
    local = datetime.fromtimestamp(ms / 1000).astimezone()
    return dict(
        timestamp=ms,
        iso=local.astimezone(UTC).isoformat(),
        local=local.isoformat(),
        date=str(local.date()),
        time=str(local.time()),
        weekday=local.strftime("%A"),
        timezone=local.tzname(),
    )
