import re

from .agent.actions import ACTIVITIES, MOODS
from .config import DEFAULTS
from .database import uid
from .provider import configure
from .tools.builtin import items
from .trace import overview


def settings(values):
    s = {k: values.get(k, v) for k, v in DEFAULTS.items()}
    if any(type(s[k]) is not type(v) for k, v in DEFAULTS.items()):
        raise ValueError("Invalid settings")
    s["petName"] = s["petName"].strip()[:60]
    if (
        not s["petName"]
        or s["petSize"] not in ("small", "medium", "large")
        or s["movementSpeed"] not in ("slow", "normal", "fast")
        or s["proactiveFrequency"] not in ("low", "normal", "high")
    ):
        raise ValueError("Invalid setting")
    for k in ("quietHoursStart", "quietHoursEnd"):
        if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", s[k]):
            raise ValueError("Invalid time")
    for k, low, high in (
        ("wanderIntervalSeconds", 20, 120),
        ("proactiveCooldownMinutes", 5, 240),
        ("maxProactiveMessagesPerHour", 0, 10),
        (
            "agentHeartbeatIntervalSeconds",
            *((10, 30) if s["heartbeatDevMode"] else (600, 7200)),
        ),
    ):
        s[k] = min(high, max(low, s[k]))
    return s


def dispatch(service, cmd, a):
    db, agent = service.db, service.agent
    mem, scheduler = agent.memory, agent.scheduler
    match cmd:
        case "get_pack":
            return db.get("config", "pack", "remi-hanfu-v1")
        case "set_pack":
            return db.put("config", "pack", a["id"])
        case "get_app_settings":
            return db.setting("settings")
        case "update_app_settings":
            result = db.put("config", "settings", settings(a["settings"]))
            scheduler.reset()
            return result
        case "get_pet_state":
            return db.setting("state")
        case "update_pet_state":
            p = a["patch"]
            if (
                p.get("activity", "idle") not in ACTIVITIES
                or p.get("mood", "neutral") not in MOODS
            ):
                raise ValueError()
            if "opacity" in p:
                p["opacity"] = min(1, max(0.2, p["opacity"]))
            return db.patch("state", **p)
        case "get_soul":
            return db.setting("soul")
        case "update_soul":
            content = a["content"].strip()
            if not 0 < len(content) <= 100000:
                raise ValueError()
            return db.patch(
                "soul",
                content=content,
                soulVersion=db.setting("soul")["soulVersion"] + 1,
            )
        case "get_recent_messages":
            return db.history(min(100, max(1, a.get("limit", 12))))
        case "clear_current_conversation":
            db.trace(uid(), "CONVERSATION_CLEARED")
            return db.remove("message")
        case "app_started" | "app_closing" | "pet_click" | "pet_drag":
            if cmd == "pet_click":
                db.patch("state", lastUserInteractionAt=db.now())
            if cmd == "app_closing":
                mem.consolidate()
            db.trace(uid(), cmd.upper())
        case "get_runtime_overview":
            return overview(db)
        case "request_log":
            return dict(logBodies=db.log_bodies, entries=db.rows("request", 200))
        case "set_log_bodies":
            db.log_bodies = a["enabled"] is True
        case "request_detail":
            return db.get("body", a["id"], ["{}", None])
        case "clear_request_log":
            db.remove("request")
        case "get_heartbeat_diagnostics":
            return scheduler.diagnostics()
        case "report_heartbeat_stage":
            scheduler.report(a["update"]["stage"], a["update"].get("visible"))
        case "tick":
            return scheduler.tick(a["visible"], a["ready"])
        case "ack":
            return scheduler.acknowledge(a["id"], a["token"], a["shown"])
        case (
            "get_provider_catalog"
            | "save_provider"
            | "set_provider_credential"
            | "replace_provider_credential"
            | "remove_provider_credential"
            | "delete_provider"
            | "set_active_model"
        ):
            return configure(db, cmd, a)
        case "get_memory_viewer":
            return mem.viewer(a.get("filter"), a.get("operationLimit", 100))
        case (
            "get_memory_detail"
            | "edit_memory"
            | "archive_memory"
            | "restore_memory"
            | "pin_memory"
            | "delete_memory"
        ):
            return mem.inspect(cmd, a["memoryId"], a.get("edit"))
        case "consolidate_memories":
            return mem.consolidate()
        case "get_relationship_summary":
            return mem.relationship()
        case "retrieve_memories":
            return mem.retrieve(a["query"], a.get("limit", 6))
        case "create_note" | "update_note" | "delete_note" | "search_notes":
            return items(db, "notes", cmd.split("_")[0], a, a.get("limit", 20))
        case (
            "create_task_item"
            | "list_task_items"
            | "set_task_item_status"
            | "delete_task_item"
        ):
            return items(
                db,
                a.get("kind") or ("task" if cmd != "list_task_items" else None),
                cmd.split("_")[0],
                a,
            )
        case (
            "export_companion_profile"
            | "preview_companion_profile"
            | "import_companion_profile"
        ):
            from .profile import profile

            return profile(service, cmd, a)
        case _:
            raise ValueError("Unknown command")
