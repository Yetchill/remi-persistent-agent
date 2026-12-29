import { describe, expect, it, vi } from "vitest";
import {
  context,
  makeRuntime,
  heartbeatPolicy,
  scriptedProvider,
} from "./fixtures";

describe("Proactive turns", () => {
  it("blocks Agent Heartbeat speech when proactive interaction is off", async () => {
    const onMessage = vi.fn();
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const provider = {
      complete: vi.fn().mockResolvedValue({
        content: JSON.stringify({
          actions: [{ type: "speak", text: "Unrequested message" }],
        }),
      }),
    };
    const runtime = makeRuntime({
      provider,
      traceAction,
      loadHeartbeatPolicy: async () =>
        heartbeatPolicy({ proactiveInteraction: false }),
      onMessage,
    });

    await runtime.recordAgentHeartbeat();

    expect(onMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ content: "Unrequested message" }),
    );
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: "heartbeat_blocked" }),
    );
    expect(provider.complete).not.toHaveBeenCalled();
  });

  it("records the heartbeat pipeline and forwards retrieved memory ids", async () => {
    const provider = {
      complete: vi.fn().mockResolvedValue({
        content: JSON.stringify({ actions: [{ type: "noop" }] }),
      }),
    };
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider,
      traceAction,
      loadContextSources: vi.fn().mockResolvedValue({
        ...context(),
        relevantMemories: [
          "[semantic id=memory-latte source=user_explicit observedAt=2026-01-01T00:00:00.000Z] My favorite drink is iced latte",
        ],
        relevantMemoryIds: ["memory-latte"],
      }),
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
    });

    await runtime.recordAgentHeartbeat();

    expect(provider.complete.mock.calls[0][0].traceMetadata).toEqual(
      expect.objectContaining({
        retrievedMemoryIds: ["memory-latte"],
        injectedMemoryCount: 1,
      }),
    );
    const heartbeatStages = traceAction.mock.calls.map(
      ([trace]) => trace.actionType,
    );
    expect(heartbeatStages).toEqual(
      expect.arrayContaining([
        "heartbeat_gate",
        "heartbeat_context",
        "heartbeat_llm",
        "heartbeat_decision",
        "heartbeat_validation",
        "heartbeat_model_noop",
        "noop",
      ]),
    );
  });

  it("delivers a successful heartbeat SPEAK through the normal UI action bridge", async () => {
    const onActionExecuted = vi.fn().mockResolvedValue(undefined);
    const reportHeartbeat = vi.fn().mockResolvedValue(undefined);
    const persistMessage = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({
            actions: [{ type: "speak", text: "要不要歇一小会儿？" }],
          }),
        }),
      },
      persistMessage,
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
      onActionExecuted,
      reportHeartbeat,
    });

    await runtime.recordAgentHeartbeat();

    expect(persistMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "assistant",
        content: "要不要歇一小会儿？",
      }),
    );
    expect(onActionExecuted).toHaveBeenCalledWith(
      expect.objectContaining({ type: "AGENT_HEARTBEAT" }),
      { type: "speak", text: "要不要歇一小会儿？" },
    );
    expect(reportHeartbeat).toHaveBeenCalledWith({
      stage: "proactive_speak",
      message: "要不要歇一小会儿？",
    });
  });

  it("injects grounded heartbeat signals and suppresses repeated proactive copy", async () => {
    const now = new Date(2026, 0, 2, 14, 30).getTime();
    vi.setSystemTime(now);
    const provider = {
      complete: vi.fn().mockResolvedValue({
        content: JSON.stringify({
          actions: [{ type: "speak", text: "要不要歇一小会儿？" }],
        }),
      }),
    };
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const onActionExecuted = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider,
      traceAction,
      loadContextSources: vi.fn().mockResolvedValue({
        ...context(),
        petState: {
          ...context().petState,
          mood: "curious",
          currentGoal: "quiet company",
          lastUserInteractionAt: now - 45 * 60_000,
        },
      }),
      loadHeartbeatPolicy: async () =>
        heartbeatPolicy({
          proactiveCooldownMinutes: 0,
          maxProactiveMessagesPerHour: 10,
        }),
      loadPendingReminders: vi
        .fn()
        .mockResolvedValue([{ dueAt: now + 25 * 60_000 }]),
      onActionExecuted,
    });

    await runtime.recordAgentHeartbeat();
    await runtime.recordAgentHeartbeat();
    vi.useRealTimers();

    const systemPrompt = provider.complete.mock.calls[0][0].messages[0].content;
    expect(systemPrompt).toContain("[HEARTBEAT SIGNALS]");
    expect(systemPrompt).toContain('"timeOfDay":"afternoon"');
    expect(systemPrompt).toContain('"dueSoonCount":1');
    expect(systemPrompt).not.toContain("喝水");
    expect(onActionExecuted).toHaveBeenCalledTimes(2);
    expect(onActionExecuted).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ type: "AGENT_HEARTBEAT" }),
      { type: "speak", text: "要不要歇一小会儿？" },
    );
    expect(onActionExecuted).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ type: "AGENT_HEARTBEAT" }),
      { type: "noop" },
    );
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "heartbeat_content_suppressed",
        payloadJson: expect.stringContaining("near_duplicate"),
      }),
    );
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "heartbeat_noop_outcome",
        payloadJson: expect.stringContaining("near_duplicate"),
      }),
    );
  });

  it("does not consume proactive history or cooldown while another bubble is visible", async () => {
    const provider = { complete: vi.fn() };
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const persistMessage = vi.fn().mockResolvedValue(undefined);
    const onActionExecuted = vi.fn();
    const runtime = makeRuntime({
      provider,
      traceAction,
      persistMessage,
      loadHeartbeatPolicy: async () => ({
        ...heartbeatPolicy(),
        bubbleVisible: true,
      }),
      onActionExecuted,
    });

    await runtime.recordAgentHeartbeat();

    expect(provider.complete).not.toHaveBeenCalled();
    expect(persistMessage).not.toHaveBeenCalled();
    expect(onActionExecuted).not.toHaveBeenCalled();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "heartbeat_blocked",
        payloadJson: expect.stringContaining("visible_bubble"),
      }),
    );
  });

  it("blocks quiet-hours heartbeat before calling the Provider", async () => {
    const provider = { complete: vi.fn() };
    const atMidnight = new Date(2026, 0, 1, 0, 30).getTime();
    vi.setSystemTime(atMidnight);
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider,
      traceAction,
      loadHeartbeatPolicy: async () =>
        heartbeatPolicy({
          quietHoursEnabled: true,
          quietHoursStart: "23:00",
          quietHoursEnd: "08:00",
        }),
    });

    await runtime.recordAgentHeartbeat();
    vi.useRealTimers();

    expect(provider.complete).not.toHaveBeenCalled();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "heartbeat_blocked",
        error: "quiet_hours",
      }),
    );
  });

  it("restores proactive cooldown from persisted heartbeat traces", async () => {
    const now = Date.now();
    const provider = { complete: vi.fn() };
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider,
      traceAction,
      loadHeartbeatPolicy: async () => ({
        ...heartbeatPolicy({ proactiveCooldownMinutes: 30 }),
        proactiveSpeechTimestamps: [now - 60_000],
      }),
    });

    await runtime.recordAgentHeartbeat();

    expect(provider.complete).not.toHaveBeenCalled();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "heartbeat_blocked",
        error: "cooldown",
      }),
    );
  });

  it("uses force-speak gates for both heartbeat policy checks", async () => {
    const now = Date.now();
    const onActionExecuted = vi.fn().mockResolvedValue(undefined);
    const provider = {
      complete: vi
        .fn()
        .mockResolvedValueOnce({
          content: JSON.stringify({ actions: [{ type: "noop" }] }),
        })
        .mockResolvedValue({
          content: JSON.stringify({
            actions: [{ type: "speak", text: "Forced delivery hello" }],
          }),
        }),
    };
    const runtime = makeRuntime({
      provider,
      loadHeartbeatPolicy: async () => ({
        ...heartbeatPolicy({
          proactiveCooldownMinutes: 30,
          maxProactiveMessagesPerHour: 1,
        }),
        petState: {
          ...context().petState,
          lastUserInteractionAt: now - 1_000,
        },
        proactiveSpeechTimestamps: [now - 2_000],
      }),
      onActionExecuted,
    });

    await runtime.recordAgentHeartbeat({
      source: "scheduler",
      gateMode: "force_speak",
      scheduledAt: now,
    });

    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(
      provider.complete.mock.calls[1][0].messages.at(-1)?.content,
    ).toContain("FORCE SPEAK CONTRACT VIOLATION");
    expect(onActionExecuted).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "AGENT_HEARTBEAT",
        payload: expect.objectContaining({ gateMode: "force_speak" }),
      }),
      { type: "speak", text: "Forced delivery hello" },
    );
  });

  it("degrades malformed heartbeat output to NOOP without a bubble", async () => {
    const onActionExecuted = vi.fn();
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({ content: "```broken" }),
      },
      traceAction,
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
      onActionExecuted,
    });

    await runtime.recordAgentHeartbeat();

    expect(onActionExecuted).toHaveBeenCalledWith(
      expect.objectContaining({ type: "AGENT_HEARTBEAT" }),
      { type: "noop" },
    );
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: "response_parse_fallback" }),
    );
  });

  it("delivers a natural plain-text heartbeat response as proactive speech", async () => {
    const onActionExecuted = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider: {
        complete: vi
          .fn()
          .mockResolvedValue({ content: "今天也要记得休息一下呀。" }),
      },
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
      onActionExecuted,
    });

    await runtime.recordAgentHeartbeat();

    expect(onActionExecuted).toHaveBeenCalledWith(
      expect.objectContaining({ type: "AGENT_HEARTBEAT" }),
      { type: "speak", text: "今天也要记得休息一下呀。" },
    );
  });

  it("contains heartbeat Provider failures and leaves the scheduler able to continue", async () => {
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const reportHeartbeat = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockRejectedValue(new Error("429 rate limited")),
      },
      traceAction,
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
      reportHeartbeat,
    });

    await expect(runtime.recordAgentHeartbeat()).resolves.toBeUndefined();

    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "invalid_or_failed_response",
        success: false,
        error: "429 rate limited",
      }),
    );
    expect(reportHeartbeat).toHaveBeenCalledWith({
      stage: "provider_error",
      error: "429 rate limited",
    });
    expect(reportHeartbeat).toHaveBeenLastCalledWith({ stage: "completed" });
  });

  it("rejects heartbeat memory writes before execution", async () => {
    const writeMemory = vi.fn().mockResolvedValue({ decision: "ADD" });
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({
            actions: [
              {
                type: "remember",
                content: "The user did something yesterday",
                sourceType: "user_explicit",
              },
            ],
          }),
        }),
      },
      traceAction,
      writeMemory,
      loadHeartbeatPolicy: async () => heartbeatPolicy(),
    });

    await runtime.recordAgentHeartbeat();

    expect(writeMemory).not.toHaveBeenCalled();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "invalid_agent_action",
        success: false,
      }),
    );
  });
  it("checks for a newly visible bubble again before delivering speech", async () => {
    const provider = scriptedProvider("要不要休息一下？");
    const onMessage = vi.fn();
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const loadHeartbeatPolicy = vi
      .fn()
      .mockResolvedValueOnce(heartbeatPolicy())
      .mockResolvedValue({ ...heartbeatPolicy(), bubbleVisible: true });
    await makeRuntime({
      provider,
      loadHeartbeatPolicy,
      onMessage,
      traceAction,
    }).recordAgentHeartbeat();
    expect(loadHeartbeatPolicy).toHaveBeenCalledTimes(2);
    expect(onMessage).not.toHaveBeenCalled();
    expect(traceAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "speak_blocked",
        error: "visible_bubble",
      }),
    );
  });
});
