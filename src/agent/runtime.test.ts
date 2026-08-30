import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../settings/settings";
import { SkillRegistry, type Skill } from "../skills/registry";
import { AgentRuntime } from "./runtime";

const loadContextSources = vi.fn().mockResolvedValue({
  soul: "Name: Remi",
  runtimeMetadata: {
    activeProviderName: "DeepSeek",
    activeModelDisplayName: "DeepSeek Reasoner",
    activeModelId: "deepseek-reasoner",
  },
  petState: {
    energy: 100,
    boredom: 0,
    mood: "neutral",
    activity: "idle",
    x: 0,
    y: 0,
    opacity: 1,
  },
});

describe("AgentRuntime chat route", () => {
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent,
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage,
      writeMemory,
      canAutoWander: vi.fn().mockResolvedValue(true),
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

  it("traces Body Heartbeat without calling the LLM", async () => {
    const provider = { complete: vi.fn() };
    const traceEvent = vi.fn().mockResolvedValue(undefined);
    const runtime = new AgentRuntime({
      provider,
      traceEvent,
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
    });

    await runtime.recordBodyHeartbeat();
    await runtime.recordAppClosing();
    await runtime.recordAppClosing();

    expect(traceEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "BODY_HEARTBEAT" }),
    );
    expect(provider.complete).not.toHaveBeenCalled();
    expect(
      traceEvent.mock.calls.filter(([event]) => event.type === "APP_CLOSING"),
    ).toHaveLength(1);
  });

  it("notifies the UI bridge only after a validated action executes", async () => {
    const onActionExecuted = vi.fn();
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({
            actions: [{ type: "speak", text: "Bridge reply ✨" }],
          }),
        }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
      onActionExecuted,
    });

    await runtime.handleUserMessage("hello");

    expect(onActionExecuted).toHaveBeenCalledWith(
      expect.objectContaining({ type: "USER_MESSAGE" }),
      { type: "speak", text: "Bridge reply ✨" },
    );
  });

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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: false,
        },
        petState: {
          energy: 100,
          boredom: 0,
          mood: "neutral",
          activity: "idle",
          x: 0,
          y: 0,
          opacity: 1,
        },
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources: vi.fn().mockResolvedValue({
        ...(await loadContextSources()),
        relevantMemories: [
          "[semantic id=memory-latte source=user_explicit observedAt=2026-01-01T00:00:00.000Z] My favorite drink is iced latte",
        ],
        relevantMemoryIds: ["memory-latte"],
      }),
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: {
          energy: 100,
          boredom: 0,
          mood: "neutral",
          activity: "idle",
          x: 0,
          y: 0,
          opacity: 1,
        },
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({
            actions: [{ type: "speak", text: "要不要歇一小会儿？" }],
          }),
        }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage,
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: (await loadContextSources()).petState,
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources: vi.fn().mockResolvedValue({
        ...(await loadContextSources()),
        petState: {
          ...(await loadContextSources()).petState,
          mood: "curious",
          energy: 68,
          currentGoal: "quiet company",
          lastUserInteractionAt: now - 45 * 60_000,
        },
      }),
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
          proactiveCooldownMinutes: 0,
          maxProactiveMessagesPerHour: 10,
        },
        petState: (await loadContextSources()).petState,
      }),
      loadPendingReminders: vi
        .fn()
        .mockResolvedValue([{ dueAt: now + 25 * 60_000 }]),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage,
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: (await loadContextSources()).petState,
        bubbleVisible: true,
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
          quietHoursEnabled: true,
          quietHoursStart: "23:00",
          quietHoursEnd: "08:00",
        },
        petState: (await loadContextSources()).petState,
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
          proactiveCooldownMinutes: 30,
        },
        petState: (await loadContextSources()).petState,
        proactiveSpeechTimestamps: [now - 60_000],
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          proactiveInteraction: true,
          proactiveCooldownMinutes: 30,
          maxProactiveMessagesPerHour: 1,
        },
        petState: {
          ...(await loadContextSources()).petState,
          lastUserInteractionAt: now - 1_000,
        },
        proactiveSpeechTimestamps: [now - 2_000],
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({ content: "```broken" }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: (await loadContextSources()).petState,
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider: {
        complete: vi
          .fn()
          .mockResolvedValue({ content: "今天也要记得休息一下呀。" }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: (await loadContextSources()).petState,
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockRejectedValue(new Error("429 rate limited")),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: (await loadContextSources()).petState,
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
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
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory,
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: {
          energy: 100,
          boredom: 0,
          mood: "neutral",
          activity: "idle",
          x: 0,
          y: 0,
          opacity: 1,
        },
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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

  it("cannot promote assistant-fabricated text to a user-explicit fact", async () => {
    const writeMemory = vi.fn().mockResolvedValue({ decision: "ADD" });
    const runtime = new AgentRuntime({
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
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory,
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({
            actions: [{ type: "shell", command: "whoami" }],
          }),
        }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([
        {
          id: "persisted-1",
          role: "user",
          content: "Remember this prior turn",
          timestamp: 1,
        },
      ]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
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
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({ actions: [{ type: "wander" }] }),
        }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(false),
      updatePetState,
      onMessage: vi.fn(),
    });

    await runtime.handleUserMessage("Stay here");

    expect(updatePetState).not.toHaveBeenCalledWith({ activity: "wandering" });
  });

  it("turns plain text into safe speak and traces the parser fallback", async () => {
    const traceAction = vi.fn().mockResolvedValue(undefined);
    const onMessage = vi.fn();
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({ content: "我是 Remi。" }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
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

  it("runs Skill → Observation → final response with trace metadata", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ local: "10:30", timezone: "Asia/Shanghai" });
    const skill: Skill = {
      id: "time.local",
      name: "Time",
      description: "Get time",
      inputSchema: { type: "object" },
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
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
      inputSchema: { type: "object" },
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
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
      inputSchema: { type: "object" },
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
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

  it("never silently ends a user turn after action validation fails", async () => {
    const onMessage = vi.fn();
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({ type: "not_allowed" }),
        }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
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
    const runtime = new AgentRuntime({
      provider: {
        complete: vi.fn().mockResolvedValue({
          content: JSON.stringify({ actions: [{ type: "noop" }] }),
        }),
      },
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage,
    });

    await runtime.handleUserMessage("hello");

    expect(onMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ role: "assistant" }),
      expect.objectContaining({ type: "USER_MESSAGE" }),
    );
  });

  it("blocks consecutive identical Skill calls without executing twice", async () => {
    const execute = vi.fn().mockResolvedValue({ value: 1 });
    const skill: Skill = {
      id: "test.read",
      name: "read",
      description: "read",
      inputSchema: {},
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
      inputSchema: {},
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction,
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: (await loadContextSources()).petState,
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
    const runtime = new AgentRuntime({
      provider,
      traceEvent: vi.fn().mockResolvedValue(undefined),
      traceAction: vi.fn().mockResolvedValue(undefined),
      loadContextSources,
      loadRecentMessages: vi.fn().mockResolvedValue([]),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      writeMemory: vi.fn().mockResolvedValue(undefined),
      canAutoWander: vi.fn().mockResolvedValue(true),
      loadHeartbeatPolicy: vi.fn().mockResolvedValue({
        settings: {
          ...DEFAULT_SETTINGS,
          agentHeartbeat: true,
          proactiveInteraction: true,
        },
        petState: (await loadContextSources()).petState,
      }),
      updatePetState: vi.fn().mockResolvedValue(undefined),
      onMessage: vi.fn(),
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
});
