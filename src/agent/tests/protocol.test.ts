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

describe("Provider protocol compatibility", () => {
  beforeEach(() => invoke.mockReset());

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
