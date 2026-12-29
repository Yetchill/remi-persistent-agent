import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../settings/settings";
import type { PetState } from "../../pet/petState";
import {
  assessProactiveMessage,
  buildHeartbeatContextSignals,
  canSpeakProactively,
} from "../heartbeat";

const state: PetState = {
  mood: "neutral",
  activity: "idle",
  x: 0,
  y: 0,
  opacity: 1,
};

describe("Agent Heartbeat proactive policy", () => {
  it("absolutely blocks speech while proactive interaction is off", () => {
    expect(
      canSpeakProactively(
        { ...DEFAULT_SETTINGS, proactiveInteraction: false },
        state,
        [],
        10_000,
      ),
    ).toEqual({
      allowed: false,
      reason: "proactive_interaction_off",
    });
  });

  it("blocks a disabled heartbeat before any proactive decision", () => {
    expect(
      canSpeakProactively(
        { ...DEFAULT_SETTINGS, agentHeartbeat: false },
        state,
        [],
        10_000,
      ),
    ).toEqual({ allowed: false, reason: "heartbeat_disabled" });
  });

  it("enforces cooldown and hourly limits", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      proactiveInteraction: true,
      maxProactiveMessagesPerHour: 2,
      proactiveCooldownMinutes: 30,
    };
    expect(canSpeakProactively(settings, state, [9_000], 10_000).reason).toBe(
      "cooldown",
    );
    expect(
      canSpeakProactively(settings, state, [1_000, 2_000], 10_000).reason,
    ).toBe("hourly_limit");
  });

  it("blocks DND and overnight quiet hours without affecting user chat", () => {
    const atMidnight = new Date(2026, 0, 1, 0, 30).getTime();
    expect(
      canSpeakProactively(
        { ...DEFAULT_SETTINGS, proactiveInteraction: true, doNotDisturb: true },
        state,
        [],
        atMidnight,
      ).reason,
    ).toBe("do_not_disturb");
    expect(
      canSpeakProactively(
        {
          ...DEFAULT_SETTINGS,
          proactiveInteraction: true,
          quietHoursEnabled: true,
          quietHoursStart: "23:00",
          quietHoursEnd: "08:00",
        },
        state,
        [],
        atMidnight,
      ).reason,
    ).toBe("quiet_hours");
  });

  it("blocks proactive speech while the pet is sleeping", () => {
    expect(
      canSpeakProactively(
        { ...DEFAULT_SETTINGS, proactiveInteraction: true },
        { ...state, activity: "sleeping" },
        [],
        10_000,
      ),
    ).toEqual({ allowed: false, reason: "agent_sleeping" });
  });

  it("debug gates bypass only production pacing gates", () => {
    const now = 20 * 60_000;
    const settings = {
      ...DEFAULT_SETTINGS,
      proactiveInteraction: true,
      proactiveCooldownMinutes: 30,
      maxProactiveMessagesPerHour: 1,
    };
    const recentlyUsedState = {
      ...state,
      lastUserInteractionAt: now - 1_000,
    };
    expect(
      canSpeakProactively(settings, recentlyUsedState, [now - 2_000], now),
    ).toEqual({ allowed: false, reason: "recent_user_interaction" });
    expect(
      canSpeakProactively(
        settings,
        recentlyUsedState,
        [now - 2_000],
        now,
        "force_speak",
      ),
    ).toEqual({ allowed: true, reason: "policy_allows" });

    expect(
      canSpeakProactively(
        { ...settings, doNotDisturb: true },
        recentlyUsedState,
        [now - 2_000],
        now,
        "force_speak",
      ),
    ).toEqual({ allowed: false, reason: "do_not_disturb" });
  });

  it("builds grounded heartbeat signals without guessing user activity", () => {
    const now = new Date(2026, 0, 2, 14, 30).getTime();
    const signals = buildHeartbeatContextSignals(
      {
        ...state,
        mood: "curious",
        currentGoal: "keep company quietly",
        lastUserInteractionAt: now - 42 * 60_000,
        lastAgentInteractionAt: now - 18 * 60_000,
      },
      [now - 10 * 60_000, now - 2 * 60 * 60_000],
      ["早呀。", "窗边待一会儿也很好。"],
      [{ dueAt: now + 25 * 60_000 }, {}],
      now,
    );

    expect(signals.localTime.timeOfDay).toBe("afternoon");
    expect(signals.interaction).toEqual({
      minutesSinceUserInteraction: 42,
      minutesSinceAgentInteraction: 18,
    });
    expect(signals.companion).toEqual(
      expect.objectContaining({
        mood: "curious",
        currentGoal: "keep company quietly",
      }),
    );
    expect(signals.proactiveHistory).toEqual({
      messagesThisHour: 1,
      recentMessages: ["早呀。", "窗边待一会儿也很好。"],
    });
    expect(signals.pendingReminders).toEqual({
      count: 2,
      overdueCount: 0,
      dueSoonCount: 1,
    });
    expect(JSON.stringify(signals)).not.toContain("稍后喝水");
    expect(JSON.stringify(signals)).not.toContain("screen");
    expect(JSON.stringify(signals)).not.toContain("userActivity");
  });

  it("suppresses long or near-duplicate proactive copy", () => {
    expect(assessProactiveMessage("要不要休息一下？", [])).toEqual({
      allowed: true,
      reason: "content_ok",
    });
    expect(
      assessProactiveMessage("要不要，休息一下呀？", ["要不要休息一下呀？"]),
    ).toEqual({ allowed: false, reason: "near_duplicate" });
    expect(assessProactiveMessage("好".repeat(81), [])).toEqual({
      allowed: false,
      reason: "message_too_long",
    });
  });
});

it("remembers long cooldowns across an hour boundary without counting them in this hour's quota", () => {
  const now = 8 * 60 * 60_000;
  const previous = now - 90 * 60_000;
  const settings = {
    ...DEFAULT_SETTINGS,
    maxProactiveMessagesPerHour: 1,
    proactiveCooldownMinutes: 120,
  };
  expect(canSpeakProactively(settings, state, [previous], now).reason).toBe(
    "cooldown",
  );
  expect(
    canSpeakProactively(settings, state, [previous], now + 30 * 60_000).allowed,
  ).toBe(true);
  expect(
    canSpeakProactively(
      { ...settings, proactiveFrequency: "low" },
      state,
      [previous],
      now + 80 * 60_000,
    ).reason,
  ).toBe("cooldown");
});
