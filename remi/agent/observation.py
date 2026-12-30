"""Bound encoded tool output without cutting a JSON string, escape or UTF-8 sequence."""

from ..database import dump

MAX_BYTES = 12_000


def _preview(value, width, count):
    if isinstance(value, str) and len(value) > width:
        return value[:width] + "…"
    if isinstance(value, list):
        return [_preview(item, width, count) for item in value[:count]]
    if isinstance(value, dict):
        return {k: _preview(v, width, count) for k, v in value.items()}
    return value


def observation(name, result):
    full = dict(skillId=name, **result)
    encoded = dump(full)
    size = len(encoded.encode())
    if size <= MAX_BYTES:
        return encoded

    # Keep returned IDs, timestamps, task states and counts intact for the
    # normal tool schemas. Reduce text and list length before serialization.
    head = dict(skillId=name, ok=result["ok"], truncated=True, originalBytes=size)
    key = "output" if result["ok"] else "error"
    data = result.get(key)
    items = data.get("items") if isinstance(data, dict) else data
    if isinstance(items, list):
        head["totalItems"] = len(items)
    for width, count in ((2048, 16), (512, 12), (128, 8), (64, 4), (48, 1)):
        preview = _preview(data, width, count)
        if isinstance(items, list):
            returned = min(count, len(items))
            head["returnedItems"] = returned
            if isinstance(preview, dict) and "returned" in preview:
                preview["returned"] = returned
        encoded = dump(dict(head, **{key: preview}))
        if len(encoded.encode()) <= MAX_BYTES:
            return encoded

    # Unknown or unusually wide nested objects can exceed the budget even
    # after shortening every string. Never send a broken fragment.
    if "totalItems" in head:
        head["returnedItems"] = 0
    return dump(dict(head, omitted=True))


def receipt(name, result):
    """Whitelist only server-generated facts, never tool input or free text."""
    if not result["ok"]:
        return None
    output = result.get("output")
    if name in ("time.local", "time.calculate", "time.at_local"):
        when = output if name == "time.local" else output["result"]
        return {"local": when["local"], "timezone": when["timezone"]}
    if name in (
        "reminder.create",
        "reminder.cancel",
        "reminder.complete",
        "todo.create",
        "todo.cancel",
        "todo.complete",
    ):
        return {k: output[k] for k in ("status", "dueAt") if k in output}
    if name in ("reminder.delete", "todo.delete") and output is True:
        return {"deleted": True}
    return None
