"""Regression scenarios from the independent review. No network or wall-clock changes."""

import json
from datetime import datetime
from unittest import IsolatedAsyncioTestCase

from remi.agent.actions import Invalid, parse
from remi.agent.observation import MAX_BYTES, observation
from remi.agent.runtime import Runtime
from remi.clock import snapshot
from remi.database import Database, dump
from remi.provider import Scripted
from remi.tools.registry import execute
from tests.test_agent import call


def section(messages, key):
    return json.loads(
        messages[0]["content"].split(f"[{key}]\n", 1)[1].split("\n\n", 1)[0]
    )


def last_observation(provider):
    raw = provider.requests[-1][-1]["content"]
    prefix, data = raw.split("\n", 1)
    assert prefix == "[SKILL OBSERVATION]"
    return json.loads(data)


class ReviewTests(IsolatedAsyncioTestCase):
    def setUp(self):
        self.now = int(datetime(2026, 12, 30, 23, 50).timestamp() * 1000)
        self.db = Database(clock=lambda: self.now)
        self.addCleanup(self.db.sql.close)
        self.agent = Runtime(self.db)
        self.mem = self.agent.memory

    def script(self, *responses):
        self.agent.provider = Scripted(responses)
        return self.agent.provider

    def seed(self, content="我叫小林", source="user_explicit"):
        with self.db.sql:
            return self.mem.write(content, source, "seed")["memory"]["id"]

    async def test_greetings_and_explicit_requests_are_retrievable_verbatim(self):
        for intro in (
            "你好，我叫小林。",
            "你记一下我，我的名字是小林。",
            "请帮我记住，我的名字是小林。",
            "你好呀！请帮我记一下，我叫小林。",
        ):
            with self.subTest(intro=intro):
                db = Database(clock=lambda: self.now)
                self.addCleanup(db.sql.close)
                agent = Runtime(
                    db,
                    Scripted(
                        [
                            dict(
                                type="remember",
                                sourceType="user_explicit",
                                content="我叫猜测",
                            )
                        ]
                    ),
                )
                await agent.chat(intro)
                found = agent.memory.retrieve("我叫什么？")
                self.assertEqual([r["content"] for r in found], [intro])
                self.assertEqual(found[0]["sourceType"], "user_explicit")
                agent.provider = Scripted(
                    [
                        call(
                            "memory.update", memoryId=found[0]["id"], content="我叫小唐"
                        ),
                        "好的",
                    ]
                )
                await agent.chat("你可以叫我小唐")
                self.assertTrue(last_observation(agent.provider)["ok"])
                self.assertEqual(
                    [r["content"] for r in agent.memory.retrieve("我是谁")],
                    ["你可以叫我小唐"],
                )
                self.assertEqual(db.get("memory", found[0]["id"])["status"], "outdated")

    async def test_mentions_cannot_create_or_replace_a_name(self):
        examples = (
            "我叫小林这句话是例句",
            "你好，我叫小林这句话是个例子。",
            "请帮我记住，“我叫小林”是台词。",
            "我叫小林这句话怎么翻译",
            "假如我叫小林。",
            "My name is Lin is an example sentence.",
        )
        for text in examples:
            with self.subTest(text=text):
                self.script(
                    call("memory.save", content="我叫小林", sourceType="user_explicit"),
                    dict(
                        type="remember", content="我叫小林", sourceType="user_explicit"
                    ),
                )
                await self.agent.chat(text)
                self.assertFalse(self.mem.retrieve("我是谁"))
                self.assertFalse(self.mem.active())
        old = self.seed("你可以叫我小唐")
        for text in examples:
            self.script(call("memory.update", memoryId=old, content="我叫小林"), "好的")
            await self.agent.chat(text)
            self.assertFalse(last_observation(self.agent.provider)["ok"])
        self.assertEqual([r["id"] for r in self.mem.active()], [old])

    async def test_remember_prefix_preserves_preference_owner(self):
        family = self.seed("姐姐喜欢喝咖啡。")
        previous = None
        for text in (
            "记住，我喜欢喝咖啡。",
            "我现在喜欢喝红茶。",
            "记住，我现在喜欢喝绿茶。",
            "请帮我记住我现在喜欢喝咖啡。",
            "你记一下我，我现在喜欢喝茶。",
        ):
            provider = self.script(
                call("memory.save", sourceType="user_explicit", content="模型改写"),
                "记好了",
            )
            await self.agent.chat(text)
            output = last_observation(provider)["output"]
            self.assertEqual(output["decision"], "SUPERSEDE" if previous else "ADD")
            self.assertEqual(output["memory"]["content"], text)
            if previous:
                self.assertEqual(output["lifecycle"]["relatedMemoryIds"], [previous])
            previous = output["memory"]["id"]
            self.assertEqual({m["id"] for m in self.mem.active()}, {family, previous})

    async def test_pure_question_cannot_impersonate_inspector_or_save(self):
        key = self.seed()
        for question in (
            "我叫什么？",
            "我叫什么",
            "你记得我的名字吗",
            "我叫小唐吗？",
            "假如我叫小唐",
            "姐姐说“我叫小唐”",
            "What's my name?",
        ):
            with self.subTest(question=question):
                provider = self.script(
                    {
                        "actions": [
                            call("memory.update", memoryId=key, content="我叫小唐"),
                            call(
                                "memory.save",
                                content="我叫小唐",
                                sourceType="user_explicit",
                            ),
                            call(
                                "memory.save",
                                content="我叫小唐",
                                sourceType="agent_inferred",
                            ),
                        ]
                    },
                    {
                        "actions": [
                            {"type": "remember", "content": "我叫小唐"},
                            {
                                "type": "remember",
                                "content": "我叫小唐",
                                "sourceType": "user_explicit",
                            },
                            {"type": "speak", "text": "我先确认一下。"},
                        ]
                    },
                )
                await self.agent.chat(question)
                observations = [
                    json.loads(m["content"].split("\n", 1)[1])
                    for m in provider.requests[-1]
                    if m["content"].startswith("[SKILL OBSERVATION]")
                ]
                self.assertEqual([o["ok"] for o in observations], [False] * 3)
                self.assertEqual(
                    [r["content"] for r in self.db.rows("memory")], ["我叫小林"]
                )
                self.assertEqual(self.db.get("memory", key)["sourceRef"], "seed")
        self.assertFalse(self.db.rows("relation"))
        self.assertFalse(
            any(r["operation"] == "USER_EDIT" for r in self.db.rows("operation"))
        )

    async def test_genuine_change_uses_turn_provenance_and_preserves_old_record(self):
        key = self.seed()
        correction = "更正一下，我叫小唐。"
        provider = self.script(
            call("memory.update", memoryId=key, content="我叫小唐"), "收到"
        )
        await self.agent.chat(correction)
        result = last_observation(provider)
        self.assertTrue(result["ok"])
        self.assertEqual(result["output"]["decision"], "SUPERSEDE")
        active = self.mem.active()[0]
        self.assertEqual(active["content"], correction)
        self.assertEqual(active["sourceType"], "user_explicit")
        self.assertEqual(active["sourceRef"], self.db.history()[0]["eventId"])
        self.assertEqual(self.db.get("memory", key)["status"], "outdated")
        self.assertEqual(self.db.get("memory", key)["content"], "我叫小林")
        self.assertEqual(self.mem.retrieve("我叫什么")[0]["id"], active["id"])
        # Only the inspector path is allowed to mark manual provenance.
        edited = self.mem.inspect("edit_memory", active["id"], dict(content="我叫小苏"))
        self.assertEqual(
            (edited["sourceType"], edited["sourceRef"]),
            ("user_correction", "memory-inspector"),
        )
        self.assertEqual(self.db.rows("operation", 1)[0]["operation"], "USER_EDIT")

    async def test_target_subject_and_source_checks(self):
        name = self.seed()
        drink = self.seed("我喜欢喝咖啡。")
        family = self.seed("姐姐喜欢喝咖啡。")
        for key, user in (
            (name, "我喜欢喝茶。"),
            (name, "我朋友叫小唐。"),
            (drink, "姐姐喜欢喝红茶。"),
            (family, "我喜欢喝茶。"),
            (name, "请改一下"),
            (name, "她说我叫小唐"),
            (name, "不要叫我小唐"),
        ):
            with self.subTest(user=user):
                r = execute(
                    self.agent,
                    call("memory.update", memoryId=key, content="我叫小唐"),
                    "evt",
                    user,
                )
                self.assertFalse(r["ok"])
        for source in ("user_correction", "system", "agent_inferred"):
            for tool in ("memory.update", "memory.save"):
                self.assertFalse(
                    execute(
                        self.agent,
                        call(
                            tool, memoryId=name, sourceType=source, content="我叫小唐"
                        ),
                        "evt",
                        "我在读书",
                    )["ok"]
                )
        self.assertEqual({r["id"] for r in self.mem.active()}, {name, drink, family})
        r = execute(
            self.agent,
            call("memory.update", memoryId=drink, content="我喜欢喝茶。"),
            "evt",
            "我现在喜欢喝茶。",
        )
        self.assertEqual(r["output"]["memory"]["content"], "我现在喜欢喝茶。")
        self.assertEqual(self.db.get("memory", family)["status"], "active")
        self.assertFalse(
            execute(
                self.agent,
                call("memory.update", memoryId=drink, content="改回咖啡"),
                "evt2",
                "我现在喜欢喝咖啡。",
            )["ok"]
        )

    async def test_save_and_remember_cannot_replace_inferences_or_other_subjects(self):
        old = self.seed("我叫小林", "agent_inferred")
        city = self.seed("我住在上海。")
        self.script(
            call("memory.save", content="我叫小唐"),
            dict(type="remember", content="我叫小唐"),
        )
        await self.agent.chat("说点有趣的事")
        self.script(
            dict(type="remember", content="我住在杭州", sourceType="user_explicit")
        )
        await self.agent.chat("我妹妹住在杭州。")
        self.assertEqual({r["id"] for r in self.mem.active()}, {old, city})
        self.script(
            dict(type="remember", content="模型猜测", sourceType="user_explicit")
        )
        await self.agent.chat("我不叫小林了，以后叫我小唐。")
        self.assertEqual(self.db.get("memory", old)["status"], "outdated")
        self.assertEqual(
            self.mem.retrieve("我是谁")[0]["content"], "我不叫小林了，以后叫我小唐。"
        )

    async def test_examples_are_not_commands(self):
        tool = call("notes.create", content="示例")
        raw = dump(tool)
        envelope = dump({"actions": [tool]})
        malformed = [
            "例如：" + raw,
            raw + "只是示例",
            "说明 " + envelope + " 结束",
            "「" + raw + "」",
            " \x60\x60\x60json\n" + envelope + "\n\x60\x60\x60",
            dump(raw),
            dump([tool]),
            dump({"example": tool}),
            dump(call("notes.create", content="示例", inner=tool)),
            dump(
                {"actions": [tool, call("notes.create", content="示例", inner=[tool])]}
            ),
            dump({"example": True, "actions": [tool]}),
            dump({"type": "speak", "text": raw}),
            dump(dict(tool, explanation="示例")),
            raw + raw,
            raw + '<skill_call id="todo.list"/>',
            '{"actions":[],"actions":[' + raw + "]}",
            '{"actions":[{"type":"speak","text":"说明"},' + raw + "]} 后续解释",
        ]
        for text in malformed:
            with self.subTest(text=text):
                with self.assertRaises(Invalid):
                    parse(text)
                self.script(text, "这是一段示例。")
                await self.agent.chat("请解释这个工具")
                self.assertFalse(self.db.rows("note"))
        self.assertEqual(parse("  " + envelope + " \n"), [tool])
        self.assertEqual(parse(raw), [tool])

    async def test_mixed_step_cannot_write(self):
        self.script(
            {
                "actions": [
                    dict(type="speak", text="这是示例"),
                    call("notes.create", content="仅演示"),
                ]
            },
            "解释结束",
        )
        await self.agent.chat("解释写笔记的格式")
        self.assertFalse(self.db.rows("note"))
        self.assertEqual(self.db.history()[-1]["content"], "解释结束")

    async def test_correction_preserves_complete_steps(self):
        tool = call("notes.create", content="这是真的")
        provider = self.script('{"actions":[', {"actions": [tool]}, "成功")
        await self.agent.chat("写笔记")
        self.assertEqual(len(provider.requests), 3)
        self.assertTrue(last_observation(provider)["ok"])
        self.assertEqual(len(self.db.rows("note")), 1)

    async def test_cross_midnight_receipts_and_text_separation(self):
        first = self.now
        due = first + 3600000
        provider = self.script(
            {
                "actions": [
                    call("time.local"),
                    call("reminder.create", title="private-title", dueAt=due),
                ]
            },
            "现在是23:50，提醒已创建。",
            "已经过去20分钟。",
            dict(type="noop"),
        )
        await self.agent.chat("private-user-body")
        self.now += 20 * 60000
        await self.agent.chat("刚才时间错了吗")
        chat = provider.requests[-1]
        self.assertEqual(section(chat, "CURRENT LOCAL TIME"), snapshot(self.now))
        self.assertEqual(section(chat, "CURRENT LOCAL TIME")["date"], "2026-12-31")
        times = section(chat, "MESSAGE TIMES")
        self.assertEqual([m["timestamp"] for m in times], [first, first, self.now])
        self.assertEqual([m["role"] for m in times], [m["role"] for m in chat[1:]])
        self.assertEqual([m["index"] for m in times], [1, 2, 3])
        self.assertEqual(times[0]["local"], snapshot(first)["local"])
        self.assertEqual(chat[1]["content"], "private-user-body")
        self.assertNotIn("private-user-body", chat[0]["content"])
        receipts = section(chat, "RECENT TOOL RECEIPTS")
        self.assertEqual(
            [r["skillId"] for r in receipts], ["time.local", "reminder.create"]
        )
        self.assertEqual(receipts[0]["result"]["local"], snapshot(first)["local"])
        self.assertEqual(receipts[1]["result"], dict(status="pending", dueAt=due))
        self.assertNotIn("private-title", dump(chat))
        self.now += 6 * 60000
        await self.agent.check()
        heartbeat = provider.requests[-1]
        self.assertEqual(section(heartbeat, "CURRENT LOCAL TIME"), snapshot(self.now))
        self.assertEqual(section(heartbeat, "RECENT TOOL RECEIPTS"), receipts)
        self.assertEqual(len(section(heartbeat, "MESSAGE TIMES")), len(heartbeat) - 1)
        self.assertNotIn("reminder.create(", section_text(heartbeat, "SKILL REGISTRY"))
        self.assertNotIn(
            "private-", dump(self.db.rows("trace") + self.db.rows("request"))
        )
        self.assertFalse(self.db.rows("body"))
        self.db.remove("message")
        self.script("你好")
        await self.agent.chat("你好")
        self.assertNotIn(
            "[RECENT TOOL RECEIPTS]", self.agent.provider.requests[0][0]["content"]
        )

    async def test_no_receipt_for_failed_calls_and_history_limit(self):
        self.script(call("reminder.create", title="bad"), "创建失败", "好的")
        await self.agent.chat("测试")
        for n in range(12):
            self.db.add(
                "message", role="assistant", content=str(n), timestamp=self.now + n
            )
        self.now += 20
        await self.agent.chat("继续")
        req = self.agent.provider.requests[-1]
        self.assertEqual(len(section(req, "MESSAGE TIMES")), 12)
        self.assertEqual(req[1]["content"], "1")
        self.assertNotIn("[RECENT TOOL RECEIPTS]", req[0]["content"])

    async def test_observation_unicode_and_lists(self):
        large = '中文🍋"\\\n' * 2000
        # Real note retrieval, including escaped quotes and multibyte data.
        self.db.add("note", content=large, createdAt=self.now, updatedAt=self.now)
        provider = self.script(call("notes.search"), "找到了")
        await self.agent.chat("查笔记")
        result = last_observation(provider)
        self.assertTrue(result["truncated"])
        self.assertTrue(result["ok"])
        self.assertEqual(result["skillId"], "notes.search")
        self.assertEqual(result["output"][0]["id"], self.db.rows("note")[0]["id"])
        self.assertTrue(result["output"][0]["content"].endswith("…"))
        self.assertLessEqual(len(dump(result).encode()), MAX_BYTES)
        self.assertEqual(self.db.rows("note")[0]["content"], large)
        rows = [
            dict(id=f"item-{i}", dueAt=self.now, status="pending", title=large[:200])
            for i in range(400)
        ]
        for output in (rows, dict(counts={"total": 400}, returned=400, items=rows)):
            enc = observation("tasks.agenda", dict(ok=True, output=output))
            self.assertLessEqual(len(enc.encode()), MAX_BYTES)
            body = json.loads(enc)
            self.assertEqual(body["totalItems"], 400)
            self.assertTrue(0 < body["returnedItems"] < 400)
            self.assertTrue(body["truncated"])
            selected = body["output"]
            if isinstance(selected, dict):
                self.assertEqual(selected["counts"]["total"], 400)
                self.assertEqual(selected["returned"], len(selected["items"]))
                selected = selected["items"]
            self.assertEqual(len(selected), body["returnedItems"])
            self.assertEqual(selected[0]["id"], "item-0")
            self.assertEqual(selected[0]["status"], "pending")

    async def test_long_write_and_error_observations(self):
        provider = self.script(call("notes.create", content="🍋" * 15000), "好了")
        await self.agent.chat("记一条笔记")
        write = last_observation(provider)
        self.assertEqual(write["output"]["id"], self.db.rows("note")[0]["id"])
        self.assertTrue(write["truncated"])
        self.assertLessEqual(len(dump(write).encode()), MAX_BYTES)
        err = json.loads(
            observation("notes.update", dict(ok=False, error="出错" * 15000))
        )
        self.assertFalse(err["ok"])
        self.assertTrue(err["truncated"])
        self.assertIn("error", err)
        small = dict(ok=True, output={"content": "苹果"})
        self.assertEqual(
            json.loads(observation("notes.create", small)),
            dict(skillId="notes.create", **small),
        )


def section_text(messages, key):
    return messages[0]["content"].split(f"[{key}]\n", 1)[1].split("\n\n", 1)[0]
