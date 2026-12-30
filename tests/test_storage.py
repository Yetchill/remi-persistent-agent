"""Synthetic SQLite fixtures only. No live provider or daily Remi directory."""

import json
import sqlite3
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import patch

from remi.agent.context import timeline
from remi.database import Database, dump
from remi.memory.manager import Memory
from remi.provider import ProviderError, Scripted, selected
from remi.server import Service
from remi.tools.builtin import items, tasks
from remi.trace import complete, overview

MARKER = "synthetic-private-marker-0123456789"


def legacy(path, *, invalid=False):
    sql = sqlite3.connect(path)
    try:
        sql.executescript("""
          PRAGMA journal_mode=WAL;
          PRAGMA secure_delete=OFF;
          CREATE TABLE records(seq INTEGER PRIMARY KEY,kind TEXT NOT NULL,id TEXT NOT NULL,
            data TEXT NOT NULL CHECK(json_valid(data)),UNIQUE(kind,id));
          CREATE INDEX by_kind ON records(kind,seq);
          CREATE INDEX pending_reminders ON records(json_extract(data,'$.dueAt'),seq)
             WHERE kind='task' AND json_extract(data,'$.kind')='reminder'
             AND json_extract(data,'$.status')='pending';
        """)

        def add(collection, key, **fields):
            put(collection, key, dict(id=key, **fields))

        def put(kind, key, data):
            sql.execute(
                "INSERT INTO records(kind,id,data) VALUES(?,?,?)",
                (kind, key, dump(data)),
            )

        put("credential", "fake", MARKER)
        put(
            "config",
            "catalog",
            dict(
                providers=[
                    dict(
                        id="fake",
                        type="openai-compatible",
                        displayName="fake",
                        enabled=True,
                        credentialConfigured=True,
                        baseUrl="https://example.invalid/v1",
                        models=[dict(id="m", modelId="local", enabled=True)],
                    )
                ],
                activeProviderId="fake",
                activeModelId="m",
            ),
        )
        put("config", "soul", dict(content="合成人格", soulVersion=3))
        put("config", "pack", "test-pack")
        add("message", "u", role="user", timestamp=10, content="查时间", eventId="turn")
        add(
            "message",
            "a",
            role="assistant",
            timestamp=10,
            content="答复",
            eventId="turn",
        )
        add(
            "trace",
            "t",
            eventId="turn",
            timestamp=10,
            actionType="skill:time.local",
            success=True,
            reason=None,
            payloadJson=dump(dict(receipt=dict(local="00:00", timezone="UTC"))),
        )
        add(
            "request",
            "req",
            timestamp=10,
            eventId="turn",
            agentStep=1,
            eventType="USER_MESSAGE",
            provider="fake",
            model="local",
            latencyMs=5,
            success=True,
            error=None,
            inputTokens=4,
            outputTokens=2,
            hasBody=True,
            soulVersion=3,
            retrievedMemoryIds=["m1"],
            injectedMemoryCount=1,
        )
        put("body", "req", ["[]", "{}"])
        add("proactive", "pr", timestamp=11, text="测试主动消息")
        add(
            "task",
            "task",
            title="提醒",
            kind="reminder",
            status="pending",
            createdAt=1,
            updatedAt=2,
            dueAt=5,
            deliveryClaimedAt=10,
        )
        add("note", "n", content="旧笔记", createdAt=12, updatedAt=12)
        add(
            "relation",
            "r",
            sourceId="m2",
            targetId="m1",
            relation="supersedes",
            createdAt=3,
        )
        for key, content, status in [
            ("m1", "我叫小甲", "outdated"),
            ("m2", "我叫小乙", "active"),
        ]:
            add(
                "memory",
                key,
                content=content,
                kind="semantic",
                status=status,
                importance=0.7,
                confidence=1,
                createdAt=2,
                updatedAt=3,
                accessCount=1,
                pinned=True,
                sourceRef="turn",
                sourceType="user_explicit",
                validFrom=None,
                validTo=None,
            )
        add(
            "operation",
            "op",
            operation="SUPERSEDE",
            memoryId="m2",
            timestamp=3,
            sourceEventId="turn",
            reasonLabel="same_slot_new_value",
            relatedMemoryIdsJson=dump(["m1"]),
            detailJson=dump(dict(test=True)),
        )
        if invalid:
            put("future_type", "future", {"v": 1})
        sql.commit()
    finally:
        sql.close()


class StorageTests(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "agent.sqlite3"
        self.vault = self.path.parent / "credentials" / self.path.name

    def open(self, now=1000):
        db = Database(self.path, clock=lambda: now)
        self.addCleanup(db.sql.close)
        return db

    def assert_legacy_intact(self):
        sql = sqlite3.connect(self.path)
        try:
            self.assertEqual(sql.execute("PRAGMA user_version").fetchone()[0], 0)
            self.assertEqual(
                sql.execute(
                    "SELECT count(*) FROM records WHERE kind='credential'"
                ).fetchone()[0],
                1,
            )
            self.assertEqual(
                sql.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall(),
                [("records",)],
            )
            self.assertEqual(sql.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        finally:
            sql.close()

    def test_upgrade_keeps_links_order_and_separates_credentials(self):
        legacy(self.path)
        db = self.open()
        self.assertEqual(db.sql.execute("PRAGMA user_version").fetchone()[0], 1)
        self.assertEqual(db.sql.execute("PRAGMA journal_mode").fetchone()[0], "wal")
        self.assertEqual(db.sql.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(
            db.sql.execute(
                "SELECT content,event_id FROM messages ORDER BY seq"
            ).fetchall(),
            [("查时间", "turn"), ("答复", "turn")],
        )
        self.assertEqual(
            db.sql.execute(
                "SELECT kind,status,source_ref FROM memories ORDER BY seq"
            ).fetchall(),
            [("semantic", "outdated", "turn"), ("semantic", "active", "turn")],
        )
        self.assertEqual(db.setting("soul")["soulVersion"], 3)
        self.assertEqual(db.get("config", "pack"), "test-pack")
        self.assertEqual(db.rows("request")[0]["retrievedMemoryIds"], ["m1"])
        self.assertEqual(db.get("body", "req"), ["[]", "{}"])
        self.assertEqual(db.rows("note")[0]["content"], "旧笔记")
        self.assertEqual(db.rows("proactive")[0]["timestamp"], 11)
        self.assertEqual(timeline(db, db.history())[1][0]["messageIndex"], 1)
        self.assertEqual(db.get("task", "task")["deliveryClaimedAt"], 10)
        self.assertIsNone(db.claim_due(11, 30000))
        mem = Memory(db)
        self.assertEqual(mem.retrieve("我叫什么？")[0]["id"], "m2")
        detail = mem.inspect("get_memory_detail", "m1")
        self.assertEqual(detail["relations"][0]["sourceId"], "m2")
        self.assertEqual(detail["operations"][0]["operation"], "SUPERSEDE")
        self.assertTrue(db.get("memory", "m2")["pinned"] is True)
        self.assertTrue(selected(db).key == MARKER)
        db.sql.commit()
        db.sql.close()
        self.assertEqual(self.vault.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.vault.parent.stat().st_mode & 0o777, 0o700)
        main = sqlite3.connect(self.path)
        try:
            tables = {
                r[0]
                for r in main.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            }
            self.assertFalse({"records", "credentials"} & tables)
            self.assertTrue(
                {
                    "memories",
                    "messages",
                    "memory_relations",
                    "memory_operations",
                    "tasks",
                    "notes",
                    "requests",
                    "request_bodies",
                    "traces",
                    "settings",
                    "proactive_messages",
                }
                <= tables
            )
            self.assertFalse(any(MARKER in line for line in main.iterdump()))
        finally:
            main.close()
        for f in self.path.parent.glob("agent.sqlite3*"):
            self.assertFalse(MARKER.encode() in f.read_bytes())
        reopened = self.open()
        self.assertEqual(len(reopened.history()), 2)
        self.assertEqual(reopened.get("memory", "m2")["accessCount"], 2)
        self.assertTrue(selected(reopened).key == MARKER)
        with reopened.sql:
            cat = reopened.setting("catalog")
            cat["providers"][0]["baseUrl"] = "https://other.invalid"
            reopened.put("config", "catalog", cat)
        with self.assertRaises(ProviderError):
            selected(reopened)

    def test_unknown_data_aborts_upgrade_without_loss(self):
        legacy(self.path, invalid=True)
        with self.assertRaisesRegex(ValueError, "Unsupported legacy"):
            Database(self.path)
        self.assert_legacy_intact()
        sql = sqlite3.connect(self.path)
        try:
            with sql:
                sql.execute("DELETE FROM records WHERE kind='future_type'")
        finally:
            sql.close()
        self.assertTrue(selected(self.open()).key == MARKER)

    def test_crash_before_upgrade_commit_recovers_both_files(self):
        legacy(self.path)
        # Exit after copying keys and dropping records, before user_version/COMMIT.
        code = """
import sys,os
from remi import storage
from remi.database import Database
original=storage.migrate
def crash(sql,tables):
    original(sql,tables)
    os._exit(73)
storage.migrate=crash
Database(sys.argv[1])
"""
        proc = subprocess.run(
            [sys.executable, "-I", "-c", code, str(self.path)], timeout=10
        )
        self.assertEqual(proc.returncode, 73)
        self.assert_legacy_intact()
        db = self.open()
        self.assertTrue(selected(db).key == MARKER)
        self.assertEqual(len(db.rows("memory")), 2)

    def test_two_connections_only_one_claim_and_stale_token_rejected(self):
        db = self.open()
        with db.sql:
            key = items(db, "reminder", "create", dict(title="测试", dueAt=50))["id"]
        barrier = Barrier(2)

        def claim(_):
            client = Database(self.path)
            try:
                barrier.wait(timeout=4)
                with client.sql:
                    return client.claim_due(100, 30000)
            finally:
                client.sql.close()

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(claim, range(2)))
        self.assertEqual([r["id"] for r in results if r], [key])
        with db.sql:
            self.assertIsNone(db.claim_due(30099, 30000))
            self.assertEqual(db.claim_due(30100, 30000)["id"], key)
            self.assertFalse(db.acknowledge(key, 100, True))
            self.assertTrue(db.acknowledge(key, 30100, True))
            self.assertFalse(db.acknowledge(key, 30100, True))
        self.assertEqual(self.open().get("task", key)["status"], "done")

    def test_relationship_order_expiry_and_trust_without_full_reads(self):
        db = self.open()
        mem = Memory(db)
        with db.sql:

            def rel(content, source):
                return mem.write("Remi " + content, source, "ref")["memory"]

            oldest = rel("shared first", "conversation")
            rel("inferred", "agent_inferred")
            rel("untrusted", "heartbeat")
            rel("shared second", "system")
            expired = rel("expired", "user_explicit")
            mem.change(expired, validTo=1000)
            mem.change(oldest, importance=1)
            with patch.object(db, "rows", side_effect=AssertionError("full scan")):
                self.assertEqual(
                    mem.relationship(), "Remi shared second\nRemi shared first"
                )
                self.assertEqual(mem.retrieve("shared")[0]["id"], oldest["id"])
            self.assertEqual(db.get("memory", expired["id"])["status"], "outdated")
            self.assertEqual(
                mem.viewer({"status": "active", "query": "second"})["counts"]["total"],
                5,
            )
            rel("a" * 1990, "user_explicit")
            self.assertEqual(len(mem.relationship()), 2000)

    def test_filters_order_and_literal_matches(self):
        db = self.open()
        with db.sql:
            for title, due in [("later", 100), ("no time", None), ("early", 1)]:
                items(db, "todo", "create", dict(title=title, dueAt=due))
            items(db, "notes", "create", dict(content="Ä_100%"))
            items(db, "notes", "create", dict(content="no wildcard"))
            self.assertEqual(
                [r["title"] for r in tasks(db)], ["early", "later", "no time"]
            )
            self.assertEqual(len(items(db, "notes", "search", dict(query="ä_100%"))), 1)
            self.assertEqual(len(items(db, "notes", "search", dict(query="%"))), 1)

    def test_related_ids_exact_match_and_rollback(self):
        db = self.open()
        mem = Memory(db)
        with db.sql:
            old = mem.write("我叫小林", "user_explicit", "u")["memory"]["id"]
            mem.write("我叫小唐", "user_explicit", "v")
            mem.log("RETRIEVE", related=[old + "-suffix"])
            result = mem.inspect("delete_memory", old)
        self.assertEqual(result["relationsDeleted"], 1)
        self.assertEqual(result["operationsDeleted"], 2)
        self.assertEqual(
            json.loads(db.rows("operation")[1]["relatedMemoryIdsJson"]),
            [old + "-suffix"],
        )
        self.assertEqual(db.sql.execute("PRAGMA foreign_key_check").fetchall(), [])


class LogTests(IsolatedAsyncioTestCase):
    async def test_retention_no_request_scan_and_cascade(self):
        with tempfile.TemporaryDirectory() as root:
            service = Service(Path(root))
            db = service.db
            try:
                db.log_bodies = True
                provider = Scripted(["ok"] * 205)
                with patch.object(db, "rows", side_effect=AssertionError("full read")):
                    for n in range(205):
                        await complete(db, provider, [], str(n), 1, False, {})
                self.assertEqual(len(db.rows("request")), 200)
                self.assertEqual(db.rows("request")[-1]["eventId"], "5")
                self.assertEqual(len(db.rows("body")), 200)
                with db.sql:
                    for i in range(2004):
                        db.trace(str(i), "test")
                    db.trace("latest", "skill:time.local", receipt={"timezone": "UTC"})
                self.assertEqual(overview(db)["traceCount"], 2000)
                self.assertEqual(len(db.recent_receipts({"latest": 1})), 1)
                with db.sql:
                    for _ in range(128):
                        db.trace("filler", "test")
                self.assertFalse(db.recent_receipts({"latest": 1}))
                await service.call("clear_request_log", {})
                self.assertFalse(db.rows("body"))
                self.assertFalse(db.rows("request"))
                self.assertEqual(overview(db)["traceCount"], 2000)
            finally:
                db.sql.close()
