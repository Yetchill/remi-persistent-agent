import asyncio
from pathlib import Path
from unittest import IsolatedAsyncioTestCase

from evaluation.offline import replay
from remi.agent.actions import Invalid, parse
from remi.agent.runtime import FALLBACK, Runtime
from remi.clock import DAY
from remi.codex import run
from remi.database import Database, dump
from remi.provider import ProviderError, Scripted
from remi.tools.builtin import items


def call(name, **args):
    return dict(type="skill_call", skillId=name, input=args)


class AgentTests(IsolatedAsyncioTestCase):
    def setUp(self):
        self.now = 1720000000000
        self.db = Database(clock=lambda: self.now)
        self.addCleanup(self.db.sql.close)

    def agent(self, *script):
        self.provider = Scripted(script)
        return Runtime(self.db, self.provider)

    async def test_tracked_experiment(self):
        rows = await replay()
        self.assertEqual(len(rows), 16)
        self.assertEqual([x for x in rows if not x[2]], [])

    async def test_context_grounding(self):
        a = self.agent(
            call("memory.save", content="我叫虚构", sourceType="user_explicit"),
            "记住了",
            "你叫小林",
        )
        await a.chat("我叫小林")
        self.db.remove("message")
        await a.chat("我是谁？")
        messages = self.provider.requests[-1]
        self.assertEqual(len(messages), 2)
        self.assertIn("我叫小林", messages[0]["content"])
        self.assertNotIn("虚构", dump(messages))
        self.assertIn("SKILL OBSERVATION", self.provider.requests[1][-1]["content"])
        self.assertNotIn("小林", dump(self.db.rows("trace")))
        self.assertFalse(self.db.rows("body"))
        self.assertEqual(
            a.memory.write("我叫猜测", "agent_inferred", "test")["decision"], "IGNORE"
        )

    async def test_scope(self):
        mem = self.agent().memory
        mem.write("我喜欢喝咖啡。", "user_explicit", "test")
        for v in (
            "她不喜欢喝咖啡了，现在喜欢喝茶。",
            "我不喜欢喝咖啡了。现在喜欢喝茶。",
            "我喜欢喝茶，姐姐最爱咖啡。",
        ):
            self.assertEqual(mem.write(v, "user_explicit", "test")["decision"], "ADD")
        self.assertEqual(len(mem.active()), 4)
        mem.write("今天准备复习数学", "user_explicit", "test")
        self.now += DAY
        self.assertEqual(mem.retrieve("复习数学"), [])
        self.assertEqual(mem.viewer()["counts"]["outdated"], 1)

    async def test_whole_batch(self):
        a = self.agent(
            dict(actions=[call("notes.create", content="bad"), dict(type="shell")])
        )
        self.assertEqual((await a.chat("run"))[0]["message"]["content"], FALLBACK)
        self.assertEqual(self.db.rows("note"), [])
        self.assertEqual(len(self.provider.requests), 1)

    async def test_xml(self):
        xml = '<skill_call id="notes.create"><parameter name="content">007 &amp; 008</parameter></skill_call>'
        self.assertEqual(parse(xml)[0]["input"]["content"], "007 & 008")
        for bad in (
            xml[:-1],
            xml + xml,
            "example" + xml,
            xml.replace("content", "constructor"),
            dump({"type": "speak", "text": xml}),
            "<tool_call>" + dump(call("notes.create", content="bad")) + "</tool_call>",
        ):
            with self.assertRaises(Invalid):
                parse(bad)

    async def test_dsml(self):
        create = '<｜｜DSML｜｜ invoke name="todo.create"><｜｜DSML｜｜ parameter name="title" string="true">007</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke>'

        def group(inner):
            return "<｜｜DSML｜｜ calls>" + inner + "</｜｜DSML｜｜ calls>"

        for raw in (
            group(create)[:-1],
            group(create + "<invoke/>"),
            group(create + create.replace('string="true"', 'string="broken"')),
            group(create + create.replace("title", "__proto__")),
        ):
            with self.assertRaises(Invalid):
                parse(raw)
        a = self.agent(group(create), "完成")
        await a.chat("添加任务")
        self.assertEqual(self.db.rows("task")[0]["title"], "007")
        self.assertNotIn("DSML", dump(self.db.history()))
        self.now += DAY
        self.provider = Scripted([group(create), {"type": "noop"}])
        a.provider = self.provider
        await a.check()
        self.assertIn(
            "Heartbeat cannot invoke", self.provider.requests[1][-1]["content"]
        )
        self.assertEqual(len(self.db.rows("task")), 1)

    async def test_retry_and_step_cap(self):
        tool = call("notes.create", content="only once")
        a = self.agent(
            "{bad",
            dict(actions=[tool, dict(type="speak", text="premature")]),
            tool,
            tool,
            tool,
            "unused",
        )
        result = await a.chat("添加笔记")
        self.assertIn("试了几次", result[0]["message"]["content"])
        self.assertEqual(len(self.provider.requests), 5)
        self.assertIn("Repeated identical", self.provider.requests[-1][-1]["content"])
        self.assertEqual(len(self.db.rows("note")), 1)
        self.assertNotIn("premature", dump(self.db.history()))

    async def test_queue_failure_timeout(self):
        class Slow(Scripted):
            async def complete(self, messages):
                if messages[-1]["content"] == "slow":
                    await asyncio.sleep(2)
                return await super().complete(messages)

        a = Runtime(self.db, Slow(["ok"]), timeout=0.03)
        outcomes = await asyncio.gather(
            a.chat("slow"), a.chat("second"), return_exceptions=True
        )
        self.assertIsInstance(outcomes[0], TimeoutError)
        self.assertEqual(
            [r["content"] for r in self.db.history()], ["slow", "second", "ok"]
        )
        with self.assertRaises(ProviderError):
            await a.chat("error")
        self.assertEqual(self.db.setting("state")["activity"], "idle")

    async def test_delivery_recheck(self):
        a = self.agent("should not speak")

        async def change(messages):
            self.db.patch("settings", doNotDisturb=True)
            return dict(content="hello")

        a.provider.complete = change
        self.assertEqual(await a.check(), [])
        self.assertEqual(a.scheduler.status["lastBlockReason"], "do_not_disturb")
        self.assertEqual(self.db.history(), [])
        self.db.patch("settings", doNotDisturb=False)
        a.scheduler.visible = True
        self.assertEqual(await a.check(), [])
        self.assertEqual(a.scheduler.status["lastBlockReason"], "visible_bubble")

    async def test_rate_limits_and_repetition(self):
        a = self.agent("早安", "早安", dict(type="remember", content="不允许长期写入"))
        await a.check()
        await a.check()
        self.assertEqual(a.scheduler.status["lastBlockReason"], "cooldown")
        self.now += DAY
        await a.check()
        await a.check()
        self.assertEqual(len(self.db.history()), 1)
        self.assertFalse(a.memory.active())

    async def test_delivery_lease(self):
        a = self.agent()
        s = a.scheduler
        key = items(self.db, "reminder", "create", dict(title="测试", dueAt=self.now))[
            "id"
        ]
        self.assertFalse(s.tick(False, False))
        self.assertFalse(s.tick(True, True))
        self.assertIn("reminder", s.tick(False, True))
        self.assertFalse(s.tick(False, True))
        token = self.now
        self.now += 31000
        self.assertIn("reminder", s.tick(False, True))
        self.assertFalse(s.acknowledge(key, token, True))
        self.assertTrue(s.acknowledge(key, self.now, False))
        self.now += 1
        self.assertIn("reminder", s.tick(False, True))
        self.assertTrue(s.acknowledge(key, self.now, True))
        self.assertFalse(s.tick(False, True))
        self.assertFalse(s.acknowledge(key, self.now, True))

    async def test_codex_fixture(self):
        exe = Path("src-tauri/tests/fixtures/codex-server.cjs").resolve()
        self.assertEqual(len((await run(binary=exe))["models"]), 2)
        result = await run(
            binary=exe,
            model="local-model",
            messages=[
                dict(role="system", content="Local persona"),
                dict(role="user", content="测试消息"),
            ],
        )
        self.assertIn("测试成功", result["content"])
        self.assertEqual(result["inputTokens"], 42)

    async def test_dsml_generic_typed_input_and_provenance(self):
        raw = """<||DSML|| calls><||DSML|| invoke name="skill_call">
        <||DSML|| parameter name="skillId" string="true">memory.save</||DSML|| parameter>
        <||DSML|| parameter name="input" string="false">{"content":"guess","sourceType":"user_explicit"}</||DSML|| parameter>
        </||DSML|| invoke></||DSML|| calls>"""
        a = self.agent(raw, "好的")
        await a.chat("我的名字是小林")
        self.assertEqual(a.memory.active()[0]["content"], "我的名字是小林")
        with self.assertRaises(Invalid):
            parse(raw.replace('"content"', '"__proto__"'))

    async def test_heartbeat_during_user_arrival(self):
        a = self.agent()
        pending = asyncio.Event()
        resume = asyncio.Event()

        class Slow(Scripted):
            async def complete(self, messages):
                pending.set()
                await resume.wait()
                return await super().complete(messages)

        a.provider = Slow(["proactive", "answer"])
        check = asyncio.create_task(a.check())
        await pending.wait()
        user = asyncio.create_task(a.chat("question"))
        await asyncio.sleep(0)
        resume.set()
        self.assertEqual(await check, [])
        await user
        self.assertEqual(
            [r["content"] for r in self.db.history()], ["question", "answer"]
        )
        self.assertFalse(self.db.rows("proactive"))

    async def test_memory_and_cooldown_survive_new_connection(self):
        import tempfile

        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "test.db"
            first = Database(path, lambda: self.now)
            try:
                a = Runtime(first, Scripted(["晚安"]))
                with first.sql:
                    a.memory.write("请记住，我叫小林", "user_explicit", "first")
                await a.check()
            finally:
                first.sql.close()
            second = Database(path, lambda: self.now)
            try:
                b = Runtime(second, Scripted([]))
                await b.check()
                self.assertEqual(b.scheduler.status["lastBlockReason"], "cooldown")
                with second.sql:
                    result = b.memory.write("以后叫我阿青", "user_explicit", "second")
                    self.assertEqual(result["decision"], "SUPERSEDE")
                    self.assertEqual(
                        [r["content"] for r in b.memory.retrieve("我是谁")],
                        ["以后叫我阿青"],
                    )
            finally:
                second.sql.close()

    async def test_tools_time_agenda_and_kind(self):
        from remi.tools.registry import READ, WRITE, execute

        self.assertEqual((len(READ), len(WRITE)), (12, 13))
        a = self.agent()

        def invoke(name, **args):
            return execute(a, call(name, **args), "e", "test")

        due = invoke("time.calculate", amount=90, unit="minutes")["output"]["result"][
            "timestamp"
        ]
        self.assertEqual(due, self.now + 90 * 60000)
        self.assertFalse(invoke("time.at_local", dayOffset=1, hour=27)["ok"])
        key = invoke("reminder.create", title="测验", dueAt=due)["output"]["id"]
        self.assertFalse(invoke("todo.complete", id=key)["ok"])
        self.assertEqual(invoke("tasks.agenda")["output"]["counts"]["total"], 1)
        self.now = due
        lease = a.scheduler.tick(False, True)["reminder"]
        self.assertTrue(invoke("reminder.cancel", id=key)["ok"])
        self.assertFalse(a.scheduler.acknowledge(key, lease["deliveryClaimedAt"], True))
        self.assertEqual(invoke("tasks.agenda")["output"]["counts"]["total"], 0)
