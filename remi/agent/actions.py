import json
import re
import xml.etree.ElementTree as ET

from ..database import dump

MOODS = ("neutral", "happy", "sleepy", "curious", "sad")
ACTIVITIES = ("idle", "wandering", "sleeping", "talking", "thinking")
MARKUP = re.compile(
    r"</?\s*(?:[|｜]{1,2}DSML|(?:skill_call|tool_call|function_call|parameter|invoke|tool_calls)\b)",
    re.IGNORECASE,
)
INTERNAL = re.compile(
    r"""\[(?:SKILL OBSERVATION|SKILL STEP NORMALIZED)\]|["'](?:skillId|skill_call|tool_calls|actions)["']\s*:""",
    re.IGNORECASE,
)
RESERVED = {
    "constructor",
    "prototype",
    "__proto__",
    "toString",
    "hasOwnProperty",
    "valueOf",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
}


class Invalid(ValueError):
    pass


class FormatError(Invalid):
    pass


def require(test):
    if not test:
        raise FormatError("Invalid tool markup")


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise FormatError("Duplicate JSON fields")
    return result


def decode(raw):
    # json.loads also accepts non-finite numbers by default. A protocol value
    # must round-trip through the same strict JSON encoder as observations.
    obj = json.loads(raw, object_pairs_hook=unique_fields)
    dump(obj).encode()
    return obj


def markup(raw):
    require(
        len(raw) <= 24000 and "<!" not in raw and "<?" not in raw and "xmlns" not in raw
    )
    marker = re.match(r"^<(｜｜DSML｜｜|\|\|DSML\|\|) calls>", raw)
    if marker:
        prefix = marker[1] + " "
        require(
            all(tag.startswith((prefix, "/" + prefix)) for tag in raw.split("<")[1:])
        )
        raw = raw.replace("<" + prefix, "<").replace("</" + prefix, "</")
    else:
        require(re.match(r"^<skill_call\s", raw))
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        raise FormatError("Invalid XML") from None
    if marker:
        require(
            root.tag == "calls"
            and not root.attrib
            and not (root.text or "").strip()
            and len(root)
        )
    calls = []
    for node in root if marker else [root]:
        require(not (node.tail or "").strip() and not (node.text or "").strip())
        require(
            node.tag == ("invoke" if marker else "skill_call") and len(node.attrib) == 1
        )
        name = node.get("name" if marker else "id")
        params = {}
        for field in node:
            key = field.get("name", "")
            require(
                field.tag == "parameter"
                and len(field) == 0
                and not (field.tail or "").strip()
            )
            require(
                len(field.attrib) == (2 if marker else 1)
                and re.fullmatch(r"[a-zA-Z]\w*", key, re.ASCII)
                and key not in RESERVED
                and key not in params
            )
            value = (field.text or "").strip()
            if marker:
                require(field.get("string") in ("true", "false"))
                if field.get("string") == "false":
                    try:
                        value = decode(value)
                    except ValueError:
                        raise FormatError("Invalid typed parameter") from None
            elif key == "limit" and value.isdecimal():
                value = int(value)
            params[key] = value
        if marker and name == "skill_call":
            require(set(params) == {"skillId", "input"})
            name = params.pop("skillId")
        if marker and "input" in params:
            require(len(params) == 1 and isinstance(params["input"], dict))
            params = params["input"]
        require(
            isinstance(name, str)
            and re.fullmatch(r"[a-zA-Z][\w.-]{0,119}", name, re.ASCII)
            and not RESERVED.intersection(params)
        )
        calls.append(dict(type="skill_call", skillId=name, input=params))
    return {"actions": calls}


def validate(item):
    if not isinstance(item, dict):
        raise Invalid("Invalid action")
    kind = item.get("type")
    if not isinstance(kind, str):
        raise Invalid("Invalid action type")
    fields = {
        "skill_call": {"skillId", "input"},
        "speak": {"text"},
        "remember": {"content", "sourceType"},
        "set_goal": {"goal"},
        "set_activity": {"activity"},
        "set_mood": {"mood"},
    }
    if item.keys() - {"type"} - fields.get(kind, set()):
        raise FormatError("Unexpected action fields")

    def text(key, limit):
        value = item.get(key)
        if not isinstance(value, str) or not value.strip():
            raise Invalid("Missing required text")
        return value.strip()[:limit]

    if kind in ("noop", "wander", "sleep", "wake"):
        return dict(type=kind)
    if kind == "skill_call":
        if not isinstance(item.get("input"), dict) or len(dump(item["input"])) > 20000:
            raise Invalid("Invalid input")
        # Every registered parameter is scalar. DSML has already unwrapped
        # the one supported input object before reaching this boundary.
        if RESERVED.intersection(item["input"]) or any(
            isinstance(v, (dict, list)) for v in item["input"].values()
        ):
            raise Invalid("Nested tool input")
        name = text("skillId", 121)
        if not re.fullmatch(r"[a-zA-Z][\w.-]{0,119}", name, re.ASCII):
            raise Invalid("Invalid tool name")
        return dict(type=kind, skillId=name, input=item["input"])
    if kind == "speak":
        value = text("text", 4000)
        if MARKUP.search(value) or INTERNAL.search(value):
            raise FormatError("Protocol in speech")
        return dict(type=kind, text=value)
    if kind == "remember":
        return dict(
            type=kind, content=text("content", 2000), sourceType=item.get("sourceType")
        )
    if kind == "set_goal":
        return dict(type=kind, goal=text("goal", 500))
    if kind == "set_activity" and item.get("activity") in ACTIVITIES:
        return dict(type=kind, activity=item["activity"])
    if kind == "set_mood" and item.get("mood") in MOODS:
        return dict(type=kind, mood=item["mood"])
    raise Invalid("Unsupported action")


def parse(raw):
    raw = raw.strip()
    try:
        obj = decode(raw)
    except ValueError:
        if MARKUP.search(raw):
            obj = markup(raw)
        elif (
            not raw
            or "{" in raw
            or raw.startswith("[")
            or "```" in raw
            or INTERNAL.search(raw)
        ):
            # Never search prose, quotes, fences or concatenated messages for
            # an executable fragment. The loop can request one clean envelope.
            raise FormatError("Expected a complete response") from None
        else:
            obj = dict(type="speak", text=raw)
    if not isinstance(obj, dict) or not ("actions" in obj or "type" in obj):
        raise FormatError("Missing envelope")
    if "actions" in obj and (
        obj.keys() - {"intent", "actions"} or not isinstance(obj.get("intent", ""), str)
    ):
        raise FormatError("Unexpected envelope fields")
    batch = obj.get("actions", [obj])
    if not isinstance(batch, list) or not 1 <= len(batch) <= 32:
        raise Invalid("Invalid batch")
    return [validate(item) for item in batch]
