import asyncio
import json
import tempfile
from pathlib import Path
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from remi.database import dump
from remi.provider import ProviderError, Scripted
from remi.server import Service


class ServiceTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.service = Service(self.root)
        self.addCleanup(self.service.db.sql.close)
        self.call = self.service.call

    async def test_pack_selection_preserves_conversation_memory_and_identity(self):
        self.service.agent.provider = Scripted(
            [
                {
                    "actions": [
                        {
                            "type": "remember",
                            "sourceType": "user_explicit",
                            "content": "name",
                        },
                        {"type": "speak", "text": "收到"},
                    ]
                }
            ]
        )
        await self.call("chat", {"text": "我叫小林"})
        before = await self.call("get_recent_messages", {})
        memory = self.service.db.rows("memory")
        self.assertEqual(len(memory), 1)
        soul = await self.call("get_soul", {})
        state = await self.call("get_pet_state", {})
        await self.call("set_pack", {"id": "minimal-pet"})
        self.assertEqual(await self.call("get_pack", {}), "minimal-pet")
        self.assertEqual(await self.call("get_recent_messages", {}), before)
        self.assertEqual(self.service.db.rows("memory"), memory)
        self.assertEqual(await self.call("get_soul", {}), soul)
        self.assertEqual(await self.call("get_pet_state", {}), state)

    async def test_model_and_profile_do_not_export_key(self):
        args = dict(
            url="https://example.invalid/v1",
            name="synthetic",
            apiKey="fixture-only",
            model="test",
        )
        catalog = await self.call("configure", args)
        p = catalog["providers"][0]
        key = p["id"]
        self.assertTrue(p["credentialConfigured"])
        self.assertNotIn("fixture-only", dump(catalog))
        with self.assertRaises(ProviderError):
            await self.call(
                "save_provider", dict(provider=dict(p, baseUrl="https://other.invalid"))
            )
        with self.assertRaises(ProviderError):
            await self.call(
                "list_provider_models",
                dict(providerId=key, baseUrl="https://other.invalid"),
            )
        await self.call("set_log_bodies", dict(enabled=True))
        with patch(
            "remi.provider.request",
            return_value={
                "choices": [{"message": {"content": "reply"}}],
                "usage": {"prompt_tokens": 42},
            },
        ) as mock:
            await self.call("chat", dict(text="hello"))
            self.assertEqual(
                mock.call_args.args[0], "https://example.invalid/v1/chat/completions"
            )
        entry = (await self.call("request_log", {}))["entries"][0]
        self.assertEqual(entry["inputTokens"], 42)
        self.assertNotIn(
            "fixture-only",
            dump(await self.call("request_detail", dict(id=entry["id"]))),
        )
        exported = await self.call("export_companion_profile", {})
        profile = Path(exported["path"]).read_text()
        self.assertNotIn("fixture-only", profile)
        self.assertNotIn("hello", profile)
        await self.call("remove_provider_credential", dict(providerId=key))
        self.assertFalse(self.service.db.get("credential", key))

    async def test_profile_roundtrip_and_validation(self):
        self.service.agent.provider = Scripted(
            [dict(type="remember", content="guess", sourceType="user_explicit")]
        )
        await self.call("chat", dict(text="我叫小林"))
        exported = await self.call("export_companion_profile", {})
        data = json.loads(Path(exported["path"]).read_text())
        key = data["memories"][0]["id"]
        await self.call("archive_memory", dict(memoryId=key))
        await self.call("update_soul", dict(content="New soul"))
        bad = dict(
            data,
            relations=[dict(sourceId="missing", targetId=key, relation="supersedes")],
        )
        with self.assertRaises(ValueError):
            await self.call(
                "import_companion_profile",
                dict(profileJson=dump(bad), confirmReplace=True),
            )
        self.assertEqual((await self.call("get_soul", {}))["content"], "New soul")
        await self.call(
            "import_companion_profile",
            dict(profileJson=dump(data), confirmReplace=True),
        )
        self.assertEqual(
            (await self.call("get_memory_viewer", {}))["counts"]["active"], 1
        )
        await self.call("clear_current_conversation", {})
        self.assertEqual(
            (await self.call("get_memory_detail", dict(memoryId=key)))["memory"][
                "content"
            ],
            "我叫小林",
        )

    async def test_fifo_and_clear(self):
        arrived = asyncio.Event()
        resume = asyncio.Event()

        class Delayed(Scripted):
            async def complete(self, messages):
                arrived.set()
                await resume.wait()
                return await super().complete(messages)

        provider = Delayed(["A", "B"])
        self.service.agent.provider = provider
        first = asyncio.create_task(self.call("chat", dict(text="a")))
        await arrived.wait()
        second = asyncio.create_task(self.call("chat", dict(text="b")))
        clear = asyncio.create_task(self.call("clear_current_conversation", {}))
        await asyncio.sleep(0)
        self.assertEqual(len(await self.call("get_recent_messages", {})), 1)
        resume.set()
        await asyncio.gather(first, second, clear)
        self.assertEqual(
            [m["content"] for m in provider.requests[1][1:]], ["a", "A", "b"]
        )
        self.assertEqual(await self.call("get_recent_messages", {}), [])

    async def test_visibility_at_delivery(self):
        self.service.agent.provider = Scripted(["hello"])

        async def shown():
            return True

        self.assertEqual(await self.call("heartbeat", {"visible": False}, shown), [])
        self.assertFalse(self.service.db.history())
        self.assertFalse(self.service.db.rows("proactive"))

    async def test_memory_rollback(self):
        db = self.service.db
        mem = self.service.agent.memory
        with db.sql:
            mem.write("我喜欢喝咖啡", "user_explicit", "a")
            db.sql.execute(
                "CREATE TRIGGER fail BEFORE INSERT ON memory_relations BEGIN SELECT RAISE(ABORT,'fixture'); END"
            )
        with self.assertRaisesRegex(Exception, "fixture"):
            with db.sql:
                mem.write("我现在喜欢喝茶", "user_explicit", "b")
        self.assertEqual([r["content"] for r in mem.active()], ["我喜欢喝咖啡"])
