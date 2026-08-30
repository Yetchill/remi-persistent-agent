import { describe, expect, it } from "vitest";
import type { PetState } from "../pet/petState";
import { buildContext, type ConversationMessage } from "./context";
import { createEvent } from "./events";

const state: PetState = {
  energy: 80,
  boredom: 20,
  mood: "curious",
  activity: "thinking",
  x: 10,
  y: 20,
  opacity: 1,
};

describe("Context Builder", () => {
  it("includes Soul, state, event and only the latest twelve messages", () => {
    const history: ConversationMessage[] = Array.from(
      { length: 15 },
      (_, index) => ({
        id: String(index),
        role: index % 2 ? "assistant" : "user",
        content: `message-${index}`,
        timestamp: index,
      }),
    );
    const context = buildContext(
      createEvent("USER_MESSAGE", "user", { text: "hi" }),
      history,
      {
        soul: "Name: Remi",
        petState: state,
        runtimeMetadata: {
          activeProviderName: "DeepSeek",
          activeModelDisplayName: "DeepSeek Reasoner",
          activeModelId: "deepseek-reasoner",
        },
      },
    );

    expect(context[0].content).toContain("[SOUL]\nName: Remi");
    expect(context[0].content).toContain('"mood":"curious"');
    expect(context[0].content).toContain("USER_MESSAGE");
    expect(context[0].content).toContain("[AGENT IDENTITY]");
    expect(context[0].content).toContain("Provider = DeepSeek");
    expect(context[0].content).toContain("Model = DeepSeek Reasoner");
    expect(context[0].content).toContain("Model ID = deepseek-reasoner");
    expect(context).toHaveLength(13);
    expect(context[1].content).toBe("message-3");
  });

  it("places retrieved and relationship memories in labeled sections", () => {
    const context = buildContext(createEvent("USER_MESSAGE", "user"), [], {
      soul: "Name: Remi",
      petState: state,
      relevantMemories: ["[semantic] User's cat is named Cream"],
      relevantMemoryIds: ["memory-cat"],
      relationshipSummary: "The user named the pet Remi",
    });
    expect(context[0].content).toContain("[RELEVANT MEMORIES]");
    expect(context[0].content).toContain("User's cat is named Cream");
    expect(context[0].content).toContain("[RELATIONSHIP SUMMARY]");
    expect(context[0].content).toContain(
      "Interpret relative dates in a memory against its observedAt timestamp",
    );
  });

  it("requires SPEAK only for the explicit force-speak heartbeat", () => {
    const sources = { soul: "Name: Remi", petState: state };
    const debugContext = buildContext(
      createEvent("AGENT_HEARTBEAT", "agent", {
        source: "scheduler",
        gateMode: "force_speak",
      }),
      [],
      sources,
    );
    const productionContext = buildContext(
      createEvent("AGENT_HEARTBEAT", "agent", {
        source: "scheduler",
        gateMode: "production",
      }),
      [],
      sources,
    );

    expect(debugContext[0].content).toContain("FORCE HEARTBEAT SPEAK E2E");
    expect(debugContext[0].content).toContain(
      "choose exactly one brief, harmless",
    );
    expect(productionContext[0].content).not.toContain(
      "FORCE HEARTBEAT SPEAK E2E",
    );
  });

  it("treats proactive speech as optional and forbids screen assumptions", () => {
    const context = buildContext(
      createEvent("AGENT_HEARTBEAT", "agent", {
        source: "scheduler",
        gateMode: "production",
      }),
      [],
      {
        soul: "Name: Remi",
        petState: state,
        heartbeatSignals: {
          localTime: {
            timestamp: 1,
            formatted: "Friday, 2:30 PM",
            timezone: "Asia/Shanghai",
            timeOfDay: "afternoon",
          },
          companion: {
            mood: "neutral",
            energy: 80,
            boredom: 20,
            activity: "idle",
          },
          interaction: { minutesSinceUserInteraction: 42 },
          proactiveHistory: {
            messagesThisHour: 1,
            recentMessages: ["刚才已经轻声问候过。"],
          },
          pendingReminders: {
            count: 1,
            overdueCount: 0,
            dueSoonCount: 1,
          },
        },
      },
    );

    expect(context[0].content).toContain("[HEARTBEAT SIGNALS]");
    expect(context[0].content).toContain("NOOP is a healthy default");
    expect(context[0].content).toContain("never claim to see the screen");
    expect(context[0].content).toContain(
      "never impersonate the deterministic reminder scheduler",
    );
  });
});
