from datetime import datetime, timedelta

from ..clock import snapshot


def text(args, key, limit=2000):
    value = args.get(key)
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit:
        raise ValueError("Invalid text")
    return value.strip()


def number(value):
    if type(value) not in (int, float) or not -1e15 < value < 1e15:
        raise ValueError("Invalid number")
    return value


def time_tool(name, args, now):
    if name == "local":
        return snapshot(now)
    base = number(args.get("baseTimestamp", now))
    if name == "calculate":
        amount = number(args["amount"])
        if abs(amount) > 3650:
            raise ValueError("Invalid duration")
        unit = args["unit"]
        delta = {
            "minutes": 60000,
            "hours": 3600000,
            "days": 86400000,
            "weeks": 604800000,
        }[unit]
        return dict(
            base=snapshot(base),
            amount=amount,
            unit=unit,
            result=snapshot(int(base + amount * delta)),
        )
    days = int(number(args["dayOffset"]))
    hour, minute = int(number(args["hour"])), int(number(args.get("minute", 0)))
    if not 0 <= days <= 3650:
        raise ValueError("Invalid date")
    target = (datetime.fromtimestamp(base / 1000) + timedelta(days=days)).replace(
        hour=hour, minute=minute, second=0, microsecond=0, fold=0
    )
    if datetime.fromtimestamp(target.timestamp()) != target:
        raise ValueError("Nonexistent local time")
    return dict(
        base=snapshot(base),
        dayOffset=days,
        hour=hour,
        minute=minute,
        result=snapshot(int(target.timestamp() * 1000)),
    )


def tasks(db, kind=None, all_items=False):
    where = "1" if all_items else "status='pending'"
    if kind:
        where += " AND kind=?"
    return list(
        db.select(
            "task",
            where,
            (kind,) if kind else (),
            order="due_at ASC NULLS LAST,created_at,seq DESC",
        )
    )


def agenda(db, limit):
    now = db.now()
    rows = tasks(db)
    counts = dict(total=len(rows), overdue=0, today=0, upcoming=0, unscheduled=0)
    for r in rows:
        timing = "unscheduled"
        if "dueAt" in r:
            due = r["dueAt"]
            r.update(due=snapshot(due), dueInMs=due - now)
            timing = (
                "overdue"
                if due < now
                else "today"
                if r["due"]["date"] == snapshot(now)["date"]
                else "upcoming"
            )
        r["timing"] = timing
        counts[timing] += 1
    return dict(
        generatedAt=snapshot(now),
        counts=counts,
        items=rows[:limit],
        returned=len(rows[:limit]),
    )


def items(db, group, op, args, limit=20):
    note = group == "notes"
    table = "note" if note else "task"
    now = db.now()
    if op == "search":
        q = args.get("query", "").lower()
        return list(
            db.select("note", "instr(unicode_lower(content),?)>0", (q,), limit=limit)
        )
    if op == "list":
        return tasks(db, group, args.get("includeCompleted") is True)
    if op == "create":
        if note:
            return db.add(
                table,
                content=text(args, "content", 20000),
                createdAt=now,
                updatedAt=now,
            )
        if group not in ("todo", "reminder"):
            raise ValueError("Invalid kind")
        fields = dict(
            kind=group,
            title=text(args, "title", 500),
            status="pending",
            createdAt=now,
            updatedAt=now,
        )
        if group == "reminder" or args.get("dueAt") is not None:
            due = int(number(args["dueAt"]))
            snapshot(due)
            fields["dueAt"] = due
        return db.add(table, **fields)
    key = text(args, "id")
    row = db.get(table, key)
    if not row or (group != "task" and not note and row["kind"] != group):
        raise ValueError("Unknown ID")
    if op == "delete":
        return bool(db.remove(table, key))
    if note:
        row.update(content=text(args, "content", 20000))
    else:
        status = {"complete": "done", "cancel": "cancelled"}.get(op, args.get("status"))
        if status not in ("done", "pending", "cancelled"):
            raise ValueError("Invalid status")
        row.update(status=status)
        row.pop("deliveryClaimedAt", None)
        if status == "pending":
            row.pop("deliveredAt", None)
    return db.put(table, key, dict(row, updatedAt=now))
