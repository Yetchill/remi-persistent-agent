"""Replay only the tracked G scenarios through the production loop, with fresh SQLite per case."""

import asyncio
import csv
from pathlib import Path

from remi.agent.runtime import Runtime
from remi.database import Database
from remi.provider import Scripted


async def replay():
    source = Path(__file__).resolve().parents[1] / "docs/agent-evaluation/negations.csv"
    results = []
    with source.open() as stream:
        for case in csv.DictReader(stream):
            if case["variant"] != "G":
                continue
            db = Database()
            try:
                response = {
                    "actions": [
                        {
                            "type": "remember",
                            "content": "model guess",
                            "sourceType": "user_explicit",
                        },
                        {"type": "speak", "text": "收到"},
                    ]
                }
                runtime = Runtime(db, Scripted([response, response]))
                for key in ("initial", "second"):
                    await runtime.chat(case[key])
                op = db.rows("operation", 1)[0]["operation"]
                memories = db.rows("memory")
                active = {r["content"] for r in memories if r["status"] == "active"}
                provenance = all(
                    r["sourceType"] == "user_explicit" and r["sourceRef"]
                    for r in memories
                )
                superseded = any(
                    r["relation"] == "supersedes"
                    and r["targetId"] == memories[-1]["id"]
                    for r in db.rows("relation")
                )
                expected = {case["second"]}
                if case["expected"] == "ADD":
                    expected.add(case["initial"])
                results.append(
                    (
                        case["case"],
                        op,
                        op == case["expected"]
                        and expected == active
                        and provenance
                        and len(memories) == 2
                        and superseded == (op == "SUPERSEDE"),
                    )
                )
            finally:
                db.sql.close()
    return results


if __name__ == "__main__":
    rows = asyncio.run(replay())
    for case, op, ok in rows:
        print(case, op, "PASS" if ok else "FAIL")
    print(f"Scripted Python · {sum(ok for _, _, ok in rows)}/{len(rows)}")
    raise SystemExit(not rows or not all(ok for _, _, ok in rows))
