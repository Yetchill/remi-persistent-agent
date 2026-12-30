"""Portable profiles intentionally omit credentials, requests, and conversation history."""

import json
import re

from .commands import settings
from .database import dump, uid
from .memory.policy import TRUST


def current(db):
    s = db.setting("settings")
    rows = db.rows("memory")
    rel = [r for r in rows if r["kind"] == "relationship" and r["status"] == "active"]
    catalog = db.setting("catalog")
    meta = {}
    for p in catalog["providers"]:
        if p["id"] == catalog.get("activeProviderId"):
            meta.update(
                providerId=p["id"],
                providerName=p["displayName"],
                providerType=p["type"],
            )
            for m in p["models"]:
                if m["id"] == catalog.get("activeModelId"):
                    meta.update(modelId=m["modelId"], modelName=m["displayName"])
    return dict(
        formatVersion=1,
        agentName=s["petName"],
        soul=db.setting("soul")["content"],
        soulVersion=db.setting("soul")["soulVersion"],
        createdAt=db.now(),
        memories=rows,
        relations=db.rows("relation"),
        relationshipState=dict(
            available=bool(rel),
            summary="\n".join(r["content"] for r in rel),
            memoryIds=[r["id"] for r in rel],
        ),
        behavior=s,
        activePetPackId=db.get("config", "pack", "remi-hanfu-v1"),
        provider=meta,
    )


def validate(data):
    data["behavior"] = settings(data["behavior"])
    if (
        data["formatVersion"] != 1
        or not 0 < len(data["soul"].strip()) <= 100000
        or data["soulVersion"] < 1
        or not re.fullmatch("[A-Za-z0-9_-]{1,80}", data["activePetPackId"])
    ):
        raise ValueError()
    ids = set()
    for r in data["memories"]:
        if (
            r["id"] in ids
            or not r["id"].strip()
            or not r["content"].strip()
            or r["status"] not in ("active", "outdated", "archived", "merged")
            or r["kind"] not in ("semantic", "episodic", "relationship")
        ):
            raise ValueError()
        if (
            not 0 <= r["confidence"] <= 1
            or not 0 <= r["importance"] <= 1
            or r["sourceType"] not in TRUST
        ):
            raise ValueError()
        if any(
            type(r[k]) is not int for k in ("accessCount", "createdAt", "updatedAt")
        ):
            raise ValueError()
        if any(
            r.get(k) is not None and type(r[k]) is not int
            for k in ("validFrom", "validTo")
        ):
            raise ValueError()
        ids.add(r["id"])
    seen = set()
    for r in data["relations"]:
        key = r["sourceId"], r["targetId"], r["relation"]
        if (
            key in seen
            or key[0] not in ids
            or key[1] not in ids
            or key[2]
            not in (
                "supports",
                "contradicts",
                "supersedes",
                "derived_from",
                "merged_into",
            )
        ):
            raise ValueError()
        seen.add(key)
    count = sum(r["kind"] == "relationship" for r in data["memories"])
    return dict(
        agentName=data["behavior"]["petName"],
        memoryCount=len(ids),
        relationshipAvailable=bool(count),
        relationshipMemoryCount=count,
        **{
            k: data[k]
            for k in (
                "createdAt",
                "soulVersion",
                "formatVersion",
                "activePetPackId",
                "provider",
            )
        },
    )


def profile(service, cmd, args):
    db = service.db
    old = current(db)
    data = old if cmd == "export_companion_profile" else json.loads(args["profileJson"])
    preview = validate(data)
    if cmd == "preview_companion_profile":
        return preview
    importing = cmd == "import_companion_profile"
    if importing and args.get("confirmReplace") is not True:
        raise ValueError()
    folder = service.root / "profile-exports"
    folder.mkdir(exist_ok=True)
    path = folder / f"{'backup' if importing else 'profile'}-{uid()}.json"
    with path.open("x") as file:
        file.write(dump(old))
    if not importing:
        return dict(preview=preview, path=str(path))
    for table in ("relation", "memory", "operation"):
        db.remove(table)
    for r in reversed(data["memories"]):
        db.put("memory", r["id"], r)
    for r in data["relations"]:
        db.add(
            "relation",
            **{k: r[k] for k in ("sourceId", "targetId", "relation", "createdAt")},
        )
    db.patch("soul", content=data["soul"], soulVersion=data["soulVersion"])
    db.put("config", "settings", data["behavior"])
    db.put("config", "pack", data["activePetPackId"])
    service.agent.scheduler.reset()
    return dict(preview=preview, backupPath=str(path))
