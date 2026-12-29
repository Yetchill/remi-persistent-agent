import { describe, expect, it, vi } from "vitest";
import { makeRuntime, heartbeatPolicy, scriptedProvider } from "./fixtures";
import { SkillRegistry, type Skill } from "../../skills/registry";

describe("Agent model and tool loop", () => {
  it("runs Skill → Observation → final response with trace metadata", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ local: "10:30", timezone: "Asia/Shanghai" });
    const skill: Skill = {
      id: "time.local",
      name: "Time",
      description: "Get time",
      permission: "SAFE_READ",
      enabled: true,
      execute,
    };
    const provider = {
      complete: vi
        .fn()
        .mockResolvedValueOnce({
          content: JSON.stringify({
            actions: [{ type: "skill_call", skillId: "time.local", input: {} }],
          }),
        })
        .mockResolvedValueOnce({
          content: JSON.stringify({
            actions: [{ type: "speak", text: "现在是 10:30。" }],
          }),
        }),
    };
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider,
      traceAction,
      onMessage,
      skillRegistry: new SkillRegistry([skill]),
    });

    await runtime.handleUserMessage("现在几点？");

    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledOnce();
    expect(
      provider.complete.mock.calls[1][0].messages.at(-1)?.content,
    ).toContain("SKILL OBSERVATION");
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "skill:time.local",
        success: true,
      }),
    );
    expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: "现在是 10:30。" }),
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
  });

  it("defers a reply mixed with a Skill call and answers after observation", async () => {
    const execute = vi.fn().mockResolvedValue({ summary: "close friends" });
    const skill: Skill = {
      id: "relationship.summary",
      name: "Relationship",
      description: "Read relationship summary",
      permission: "SAFE_READ",
      enabled: true,
      execute,
    };
    const provider = {
      complete: vi
        .fn()
        .mockResolvedValueOnce({
          content: JSON.stringify({
            actions: [
              {
                type: "skill_call",
                skillId: "relationship.summary",
                input: {},
              },
              { type: "speak", text: "这条回复还没有使用观察结果。" },
            ],
          }),
        })
        .mockResolvedValueOnce({
          content: JSON.stringify({
            actions: [{ type: "speak", text: "我们是很亲近的朋友。" }],
          }),
        }),
    };
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider,
      traceAction,
      onMessage,
      skillRegistry: new SkillRegistry([skill]),
    });

    await runtime.handleUserMessage("你觉得我们是什么关系？");

    expect(execute).toHaveBeenCalledOnce();
    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: "skill_step_normalized" }),
    );
    expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        role: "assistant",
        content: "我们是很亲近的朋友。",
      }),
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
  });

  it("completes the observed multi-Skill then direct-action provider sequence", async () => {
    const executions = new Map(
      ["time.local", "time.calculate", "reminder.create"].map((id) => [
        id,
        vi.fn().mockResolvedValue({ id, ok: true }),
      ]),
    );
    const skills: Skill[] = [...executions].map(([id, execute]) => ({
      id,
      name: id,
      description: id,
      permission: id === "reminder.create" ? "LOCAL_WRITE" : "SAFE_READ",
      enabled: true,
      execute,
    }));
    const provider = {
      complete: vi
        .fn()
        .mockResolvedValueOnce({
          content: JSON.stringify({
            intent: "setup_reminder",
            actions: [
              { type: "skill_call", skillId: "time.local", input: {} },
              {
                type: "skill_call",
                skillId: "time.calculate",
                input: { amount: 1, unit: "minutes" },
              },
            ],
          }),
        })
        .mockResolvedValueOnce({
          content: JSON.stringify({
            type: "skill_call",
            skillId: "reminder.create",
            input: { title: "该喝水啦", dueAt: 123 },
          }),
        })
        .mockResolvedValueOnce({
          content: JSON.stringify({
            type: "speak",
            text: "好，一分钟后提醒你喝水。",
          }),
        }),
    };
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider,
      onMessage,
      skillRegistry: new SkillRegistry(skills),
    });

    await runtime.handleUserMessage("一分钟后提醒我喝水");

    expect(provider.complete).toHaveBeenCalledTimes(3);
    for (const execute of executions.values()) {
      expect(execute).toHaveBeenCalledOnce();
    }
    expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        role: "assistant",
        content: "好，一分钟后提醒你喝水。",
      }),
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
  });

  it("blocks consecutive identical Skill calls without executing twice", async () => {
    const execute = vi.fn().mockResolvedValue({ value: 1 });
    const skill: Skill = {
      id: "test.read",
      name: "read",
      description: "read",
      permission: "SAFE_READ",
      enabled: true,
      execute,
    };
    const repeated = {
      content: JSON.stringify({
        actions: [
          { type: "skill_call", skillId: "test.read", input: { id: 1 } },
        ],
      }),
    };
    const provider = {
      complete: vi
        .fn()
        .mockResolvedValueOnce(repeated)
        .mockResolvedValueOnce(repeated)
        .mockResolvedValueOnce({
          content: JSON.stringify({
            actions: [{ type: "speak", text: "已停止重复调用。" }],
          }),
        }),
    };
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider,
      traceAction,
      skillRegistry: new SkillRegistry([skill]),
    });

    await runtime.handleUserMessage("read");

    expect(execute).toHaveBeenCalledOnce();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "skill:test.read",
        success: false,
        error: "Repeated identical Skill call blocked",
      }),
    );
    expect(provider.complete).toHaveBeenCalledTimes(3);
  });

  it("allows heartbeat SAFE_READ Skills but blocks write Skills", async () => {
    const execute = vi.fn();
    const writeSkill: Skill = {
      id: "notes.create",
      name: "write",
      description: "write",
      permission: "LOCAL_WRITE",
      enabled: true,
      execute,
    };
    const provider = {
      complete: vi
        .fn()
        .mockResolvedValueOnce({
          content: JSON.stringify({
            actions: [
              {
                type: "skill_call",
                skillId: "notes.create",
                input: { content: "x" },
              },
            ],
          }),
        })
        .mockResolvedValueOnce({
          content: JSON.stringify({ actions: [{ type: "noop" }] }),
        }),
    };
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider,
      traceAction,
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
      skillRegistry: new SkillRegistry([writeSkill]),
    });

    await runtime.recordAgentHeartbeat();

    expect(execute).not.toHaveBeenCalled();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "skill:notes.create",
        success: false,
      }),
    );
    expect(provider.complete).toHaveBeenCalledTimes(2);
  });
  it("counts format correction and repeated tools against one five-step budget", async () => {
    const execute = vi.fn().mockResolvedValue("ok");
    const skillRegistry = new SkillRegistry([
      {
        id: "notes.create",
        name: "note",
        description: "write test",
        permission: "LOCAL_WRITE",
        execute,
      },
    ]);
    const call = (input: Record<string, unknown>) =>
      JSON.stringify({ type: "skill_call", skillId: "notes.create", input });
    const first = call({ content: "one", metadata: { a: 1, b: 2 } });
    const reordered = call({ metadata: { b: 2, a: 1 }, content: "one" });
    const provider = scriptedProvider(
      first,
      '{"query":"unfinished"}',
      reordered,
      first,
      reordered,
    );
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider,
      skillRegistry,
      traceAction,
      onMessage,
    });
    await runtime.handleUserMessage("做一次笔记");
    expect(provider.complete).toHaveBeenCalledTimes(5);
    expect(execute).toHaveBeenCalledOnce();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: "agent_step_limit" }),
    );
    expect(onMessage.mock.calls.at(-1)?.[0].content).toContain("没能可靠完成");
  });

  it("validates every action before running even the first tool", async () => {
    const execute = vi.fn();
    const skillRegistry = new SkillRegistry([
      {
        id: "notes.create",
        name: "note",
        description: "write test",
        permission: "LOCAL_WRITE",
        execute,
      },
    ]);
    const provider = scriptedProvider(
      JSON.stringify({
        actions: [
          {
            type: "skill_call",
            skillId: "notes.create",
            input: { content: "never" },
          },
          { type: "unknown" },
        ],
      }),
    );
    await makeRuntime({ provider, skillRegistry }).handleUserMessage("测试");
    expect(execute).not.toHaveBeenCalled();
    expect(provider.complete).toHaveBeenCalledOnce();
  });
});
