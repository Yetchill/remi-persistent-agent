// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDesktopSkillRegistry } from "../../skills/builtins";
import { getRecentWorkingMessages } from "../../memory/working";
import { parseAgentResponse } from "../actions";
import { makeRuntime, heartbeatPolicy, scriptedProvider } from "./fixtures";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const search = `<skill_call id="memory.search">
<parameter name="query">用户 姓名</parameter>
<parameter name="limit">5</parameter>
</skill_call>`;
const save = `<skill_call id="memory.save">
<parameter name="content">用户叫虚构名字</parameter>
<parameter name="sourceType">user_explicit</parameter>
</skill_call>`;

beforeEach(() => {
  invoke.mockReset();
});

describe("Provider protocol compatibility", () => {
  it("routes a complete XML lookup through the registry and displays only the final answer", async () => {
    invoke.mockResolvedValue([
      { content: "我叫小林", sourceType: "user_explicit" },
    ]);
    const provider = scriptedProvider(search, "你叫小林。");
    const persistMessage = vi.fn().mockResolvedValue(undefined);
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider,
      persistMessage,
      onMessage,
      skillRegistry: createDesktopSkillRegistry(),
    });
    await runtime.handleUserMessage("我是谁？");
    expect(invoke).toHaveBeenCalledWith("retrieve_memories", {
      query: "用户 姓名",
      limit: 5,
    });
    expect(
      provider.complete.mock.calls[1][0].messages.at(-1)?.content,
    ).toContain("我叫小林");
    expect(onMessage.mock.calls.map(([message]) => message.content)).toEqual([
      "我是谁？",
      "你叫小林。",
    ]);
    expect(
      persistMessage.mock.calls.map(([message]) => message.content),
    ).toEqual(["我是谁？", "你叫小林。"]);
  });

  it("uses the original user text when a save claims an explicit source", async () => {
    invoke.mockResolvedValue({ decision: "ADD" });
    const provider = scriptedProvider(save, "记住了，小林。");
    await makeRuntime({
      provider,
      skillRegistry: createDesktopSkillRegistry(),
    }).handleUserMessage("请记住，我叫小林");
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith("write_memory", {
      candidate: {
        content: "请记住，我叫小林",
        sourceType: "user_explicit",
        sourceRef: expect.any(String),
      },
    });
  });

  it("applies heartbeat permissions to alternate formats", async () => {
    const provider = scriptedProvider(save, '{"actions":[{"type":"noop"}]}');
    const runtime = makeRuntime({
      provider,
      skillRegistry: createDesktopSkillRegistry(),
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
    });
    await runtime.recordAgentHeartbeat();
    expect(invoke).not.toHaveBeenCalled();
    expect(
      provider.complete.mock.calls[1][0].messages.at(-1)?.content,
    ).toContain("Heartbeat cannot invoke LOCAL_WRITE");
  });

  it.each([
    search.slice(0, -2),
    "先看看" + search,
    search + save,
    '<skill_call id="memory.search"><parameter name="query">a</parameter><parameter name="query">b</parameter></skill_call>',
    '<skill_call id="memory.search"><parameter name="__proto__">bad</parameter></skill_call>',
    '<skill_call id="memory.save"><parameter name="content"><unexpected/></parameter></skill_call>',
    '<tool_call>{"type":"skill_call","skillId":"notes.create","input":{"content":"x"}}</tool_call>',
    JSON.stringify({ actions: [{ type: "speak", text: search }] }),
    JSON.stringify({ query: "用户 身份" }),
  ])("never speaks or executes an unrecognized wrapper (%#)", async (raw) => {
    const provider = scriptedProvider(raw, "你希望我怎么称呼你？");
    const onMessage = vi.fn();
    await makeRuntime({
      provider,
      onMessage,
      skillRegistry: createDesktopSkillRegistry(),
    }).handleUserMessage("我是谁");
    expect(invoke).not.toHaveBeenCalled();
    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(onMessage.mock.calls.map(([message]) => message.content)).toEqual([
      "我是谁",
      "你希望我怎么称呼你？",
    ]);
  });

  it("stops after one correction and keeps invalid replies out of the conversation", async () => {
    const provider = scriptedProvider(
      '{"query":"name"}',
      '<skill_call id="memory.search">',
    );
    const onMessage = vi.fn();
    await makeRuntime({ provider, onMessage }).handleUserMessage("我叫什么？");
    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(onMessage.mock.calls[1][0].content).toContain("没有组织好回复");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("discards legacy assistant markup on load without replaying it or dropping user quotes", async () => {
    invoke.mockResolvedValue([
      { role: "user", content: save },
      { role: "assistant", content: save },
      { role: "assistant", content: "你好" },
    ]);
    expect(await getRecentWorkingMessages()).toEqual([
      { role: "user", content: save },
      { role: "assistant", content: "你好" },
    ]);
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith("get_recent_messages", { limit: 12 });
  });

  it("preserves text and XML entities inside string parameters", () => {
    const { envelope } = parseAgentResponse(
      '<skill_call id="notes.create"><parameter name="content">007 &amp; 008</parameter></skill_call>',
    );
    expect(envelope.actions[0]).toEqual({
      type: "skill_call",
      skillId: "notes.create",
      input: { content: "007 & 008" },
    });
  });
});

// A short, independent reproducer for the alternate syntax seen in evaluation.
// Only the registry can execute the decoded calls.
describe("DSML tool messages", () => {
  const group = (...calls: string[]) =>
    `<｜｜DSML｜｜ calls>\n${calls.join("\n")}\n</｜｜DSML｜｜ calls>`;
  const call = (name: string, body = "") =>
    `<｜｜DSML｜｜ invoke name="${name}">${body}</｜｜DSML｜｜ invoke>`;
  const field = (name: string, value: string, typed = false) =>
    `<｜｜DSML｜｜ parameter name="${name}" string="${!typed}">${value}</｜｜DSML｜｜ parameter>`;
  const create = call("todo.create", field("title", "007"));
  const query = group(call("todo.list"));
  const save = group(
    call(
      "skill_call",
      field("skillId", "memory.save") +
        field(
          "input",
          '{"content":"model guess","sourceType":"user_explicit"}',
          true,
        ),
    ),
  );

  it("routes list and complete through real tools, preserving IDs and displaying only the answer", async () => {
    const todos = [
      { id: "x", title: "修订目录", status: "pending" },
      { id: "y", title: "核对页码", status: "pending" },
    ];
    invoke.mockImplementation(async (cmd, args) => {
      if (cmd === "list_task_items") return structuredClone(todos);
      if (cmd === "set_task_item_status") {
        const item = todos.find((t) => t.id === args.id)!;
        item.status = args.status;
        return item;
      }
      throw Error("unexpected command");
    });
    const done = group(call("todo.complete", field("id", "y")));
    const provider = scriptedProvider(query, done, "页码已核对。");
    const onMessage = vi.fn();
    await makeRuntime({
      provider,
      onMessage,
      skillRegistry: createDesktopSkillRegistry(),
    }).handleUserMessage("完成核对页码");
    expect(todos.map((t) => t.status)).toEqual(["pending", "done"]);
    expect(
      provider.complete.mock.calls[1][0].messages.at(-1)?.content,
    ).toContain("核对页码");
    expect(onMessage.mock.calls.map(([m]) => m.content)).toEqual([
      "完成核对页码",
      "页码已核对。",
    ]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it("retains string, number and boolean types and the order of multiple calls", () => {
    const raw = group(
      create,
      call(
        "time.calculate",
        field("amount", "12", true) + field("unit", "minutes"),
      ),
      call("todo.list", field("input", '{"includeCompleted":false}', true)),
    );
    expect(parseAgentResponse(raw).envelope.actions).toEqual([
      { type: "skill_call", skillId: "todo.create", input: { title: "007" } },
      {
        type: "skill_call",
        skillId: "time.calculate",
        input: { amount: 12, unit: "minutes" },
      },
      {
        type: "skill_call",
        skillId: "todo.list",
        input: { includeCompleted: false },
      },
    ]);
  });
  it("grounds wrapped writes in user input while keeping proactive writes disabled", async () => {
    invoke.mockResolvedValue({ decision: "ADD" });
    const provider = scriptedProvider(
      save,
      "记住了。",
      save,
      '{"type":"noop"}',
    );
    const runtime = makeRuntime({
      provider,
      skillRegistry: createDesktopSkillRegistry(),
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
    });
    await runtime.handleUserMessage("我喜欢散步");
    await runtime.recordAgentHeartbeat();
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith("write_memory", {
      candidate: {
        content: "我喜欢散步",
        sourceRef: expect.any(String),
        sourceType: "user_explicit",
      },
    });
    expect(
      provider.complete.mock.calls[3][0].messages.at(-1)?.content,
    ).toContain("Heartbeat cannot invoke LOCAL_WRITE");
  });
  it.each([
    group(create).slice(0, -1),
    "举例：" + group(create),
    "```\n" + group(create) + "\n```",
    group(
      create,
      call("todo.create", field("title", "a") + field("title", "b")),
    ),
    group(create, call("notes.create", field("content", "broken", true))),
    group(create, call("skill_call", field("skillId", "todo.list"))),
    group(
      create,
      call("notes.create", field("input", "{}", true) + field("content", "a")),
    ),
    group(create, call("todo.list", field("input", '{"__proto__":{}}', true))),
    group(create, call("memory.search", field("input", "[]", true))),
    group(create, '<invoke name="todo.list"/>'),
    group(
      create,
      call(
        "todo.list",
        field("query", "x").replace('string="true"', 'string="x"'),
      ),
    ),
    group(create, call("todo.list", field("content", "x".repeat(24000)))),
    JSON.stringify({ type: "speak", text: group(create) }),
  ])(
    "rejects the entire malformed or quoted message before any side effect (%#)",
    async (raw) => {
      const provider = scriptedProvider(raw, raw);
      const onMessage = vi.fn();
      await makeRuntime({
        provider,
        onMessage,
        skillRegistry: createDesktopSkillRegistry(),
      }).handleUserMessage("测试");
      expect(invoke).not.toHaveBeenCalled();
      expect(provider.complete).toHaveBeenCalledTimes(2);
      expect(onMessage.mock.calls.at(-1)?.[0].content).toContain(
        "没有组织好回复",
      );
    },
  );

  it("drops leaked assistant markup before loading history while retaining user quotes", async () => {
    invoke.mockResolvedValue([
      { role: "assistant", content: query },
      { role: "user", content: query },
    ]);
    expect(await getRecentWorkingMessages()).toEqual([
      { role: "user", content: query },
    ]);
    expect(invoke).toHaveBeenCalledOnce();
  });
});
