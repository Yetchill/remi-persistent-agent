import { describe, expect, it, vi } from "vitest";
import { makeRuntime, heartbeatPolicy, scriptedProvider } from "./fixtures";

describe("AgentRuntime", () => {
  it("routes a user message through event, context, provider, validator and executor", async () => {
    const provider = {
      complete: vi.fn().mockResolvedValue({
        content: JSON.stringify({
          intent: "reply",
          actions: [
            { type: "speak", text: "Hello from runtime" },
            {
              type: "remember",
              content: "User prefers concise replies",
              sourceType: "user_explicit",
            },
          ],
        }),
      }),
    };
    const traceEvent = vi.fn().mockResolvedValue(undefined);
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const updatePetState = vi.fn().mockResolvedValue(undefined);
    const persistMessage = vi.fn().mockResolvedValue(undefined);
    const writeMemory = vi.fn().mockResolvedValue({ decision: "ADD" });
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider,
      traceEvent,
      traceAction,
      persistMessage,
      writeMemory,
      updatePetState,
      onMessage,
    });

    await runtime.handleUserMessage("I prefer concise replies");

    expect(traceEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
    expect(provider.complete).toHaveBeenCalledOnce();
    expect(provider.complete.mock.calls[0][0].messages[0].role).toBe("system");
    expect(provider.complete.mock.calls[0][0].messages[0].content).toContain(
      "Name: Remi",
    );
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: "speak" }),
    );
    expect(writeMemory).toHaveBeenCalledWith(
      "I prefer concise replies",
      expect.any(String),
      "user_explicit",
    );
    expect(persistMessage).toHaveBeenCalledTimes(2);
    expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        role: "assistant",
        content: "Hello from runtime",
      }),
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
  });

  it("records local interactions without calling the LLM", async () => {
    const provider = { complete: vi.fn() };
    const traceEvent = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider,
      traceEvent,
    });

    await runtime.recordPetClick();
    await runtime.recordAppClosing();
    await runtime.recordAppClosing();

    expect(traceEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "USER_CLICKED_PET" }),
    );
    expect(provider.complete).not.toHaveBeenCalled();
    expect(
      traceEvent.mock.calls.filter(([event]) => event.type === "APP_CLOSING"),
    ).toHaveLength(1);
  });

  it("notifies the UI bridge only after a validated action executes", async () => {
    const onActionExecuted = vi.fn();
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({
            actions: [{ type: "speak", text: "Bridge reply ✨" }],
          }),
        }),
      },
      onActionExecuted,
    });

    await runtime.handleUserMessage("hello");

    expect(onActionExecuted).toHaveBeenCalledWith(
      expect.objectContaining({ type: "USER_MESSAGE" }),
      { type: "speak", text: "Bridge reply ✨" },
    );
  });

  it("cannot promote assistant-fabricated text to a user-explicit fact", async () => {
    const writeMemory = vi.fn().mockResolvedValue({ decision: "ADD" });
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({
            actions: [
              {
                type: "remember",
                content: "User attended a concert yesterday",
                sourceType: "user_explicit",
              },
              { type: "speak", text: "Got it" },
            ],
          }),
        }),
      },
      writeMemory,
    });

    await runtime.handleUserMessage("My favorite fruit is mango");

    expect(writeMemory).toHaveBeenCalledWith(
      "My favorite fruit is mango",
      expect.any(String),
      "user_explicit",
    );
    expect(writeMemory).not.toHaveBeenCalledWith(
      "User attended a concert yesterday",
      expect.anything(),
      "user_explicit",
    );
  });

  it("rejects actions outside the whitelist without exposing parser errors", async () => {
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({
            actions: [{ type: "shell", command: "whoami" }],
          }),
        }),
      },
      traceAction,
    });

    await expect(
      runtime.handleUserMessage("run this"),
    ).resolves.toBeUndefined();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "invalid_agent_action",
        success: false,
      }),
    );
  });

  it("hydrates persisted Working Memory before building context", async () => {
    const provider = {
      complete: vi.fn().mockResolvedValue({
        content: JSON.stringify({
          actions: [{ type: "speak", text: "Still here" }],
        }),
      }),
    };
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider,
      loadRecentMessages: vi.fn().mockResolvedValue([
        {
          id: "persisted-1",
          role: "user",
          content: "Remember this prior turn",
          timestamp: 1,
        },
      ]),
      onMessage,
    });

    await runtime.handleUserMessage("New turn");

    expect(provider.complete.mock.calls[0][0].messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: "Remember this prior turn" }),
      ]),
    );
    expect(onMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "persisted-1" }),
    );
  });

  it("does not let a wander action bypass Auto Wander OFF", async () => {
    const updatePetState = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({ actions: [{ type: "wander" }] }),
        }),
      },
      canAutoWander: vi.fn().mockResolvedValue(false),
      updatePetState,
    });

    await runtime.handleUserMessage("Stay here");

    expect(updatePetState).not.toHaveBeenCalledWith({ activity: "wandering" });
  });

  it("turns plain text into safe speak and traces the parser fallback", async () => {
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({ content: "我是 Remi。" }),
      },
      traceAction,
      onMessage,
    });

    await runtime.handleUserMessage("你是谁？");

    expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ role: "assistant", content: "我是 Remi。" }),
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "response_parse_fallback",
        success: false,
      }),
    );
  });

  it("never silently ends a user turn after action validation fails", async () => {
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({ type: "not_allowed" }),
        }),
      },
      onMessage,
    });

    await expect(runtime.handleUserMessage("hello")).resolves.toBeUndefined();

    expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        role: "assistant",
        content: expect.stringContaining("没有组织好回复"),
      }),
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
  });

  it("guarantees a visible reply when a user turn returns only noop", async () => {
    const onMessage = vi.fn();
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({ actions: [{ type: "noop" }] }),
        }),
      },
      onMessage,
    });

    await runtime.handleUserMessage("hello");

    expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ role: "assistant" }),
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
  });

  it("serializes user and heartbeat Agent turns so Provider calls never overlap", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let active = 0;
    let maximumActive = 0;
    let calls = 0;
    const provider = {
      complete: vi.fn().mockImplementation(async () => {
        calls += 1;
        const call = calls;
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        if (call === 1) await firstBlocked;
        active -= 1;
        return {
          content: JSON.stringify({
            actions:
              call === 1
                ? [{ type: "speak", text: "先回答用户。" }]
                : [{ type: "noop" }],
          }),
        };
      }),
    };
    const runtime = makeRuntime({
      provider,
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
    });

    const userTurn = runtime.handleUserMessage("先回答我");
    await vi.waitFor(() => expect(provider.complete).toHaveBeenCalledTimes(1));
    const heartbeatTurn = runtime.recordAgentHeartbeat();
    await Promise.resolve();
    expect(provider.complete).toHaveBeenCalledTimes(1);
    releaseFirst?.();
    await Promise.all([userTurn, heartbeatTurn]);

    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(maximumActive).toBe(1);
  });
  it("keeps queued user messages outside the active turn's prompt", async () => {
    const provider = scriptedProvider("第一句的回复", "第二句的回复");
    const runtime = makeRuntime({ provider });
    await Promise.all([
      runtime.handleUserMessage("第一句"),
      runtime.handleUserMessage("第二句"),
    ]);
    const histories = provider.complete.mock.calls.map(([request]) =>
      request.messages.slice(1).map((m) => m.content),
    );
    expect(histories).toEqual([
      ["第一句"],
      ["第一句", "第一句的回复", "第二句"],
    ]);
  });

  it("clears persisted and in-memory history between queued turns", async () => {
    const provider = scriptedProvider("旧回复", "新回复");
    const sequence: string[] = [];
    const runtime = makeRuntime({
      provider,
      persistMessage: async (m) => sequence.push(m.content),
      clearConversation: async () => sequence.push("clear"),
    });
    await Promise.all([
      runtime.handleUserMessage("旧问题"),
      runtime.clearRecentConversation(),
      runtime.handleUserMessage("新问题"),
    ]);
    expect(sequence).toEqual(["旧问题", "旧回复", "clear", "新问题", "新回复"]);
    expect(provider.complete.mock.calls[1][0].messages.slice(1)).toEqual([
      { role: "user", content: "新问题" },
    ]);
  });

  it("continues the queue after transient storage and provider failures", async () => {
    const provider = scriptedProvider("可以了");
    provider.complete.mockRejectedValueOnce(
      new Error("temporary provider error"),
    );
    const loadRecentMessages = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary storage error"))
      .mockResolvedValue([]);
    const onMessage = vi.fn();
    const runtime = makeRuntime({ provider, loadRecentMessages, onMessage });
    await expect(runtime.handleUserMessage("第一句")).rejects.toThrow(
      "temporary storage",
    );
    await expect(runtime.handleUserMessage("第二句")).rejects.toThrow(
      "temporary provider",
    );
    await runtime.handleUserMessage("第三句");
    expect(loadRecentMessages).toHaveBeenCalledTimes(2);
    expect(onMessage.mock.calls.at(-1)?.[0].content).toBe("可以了");
  });

  it("enforces the wander preference for set_activity too", async () => {
    const provider = scriptedProvider(
      '{"actions":[{"type":"set_activity","activity":"wandering"},{"type":"speak","text":"好。"}]}',
    );
    const updatePetState = vi.fn().mockResolvedValue(undefined);
    await makeRuntime({
      provider,
      canAutoWander: async () => false,
      updatePetState,
    }).handleUserMessage("聊天");
    expect(updatePetState).not.toHaveBeenCalledWith({ activity: "wandering" });
  });
});
