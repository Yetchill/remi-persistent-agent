import { describe, expect, it } from "vitest";
import {
  advanceIdleBehavior,
  applyPoseIntent,
  createPoseDirectorState,
  detectPoseIntent,
  nextIdleDelayMs,
  resolveDirectedPose,
  resumePendingInteractionEmote,
  selectIdleMicro,
} from "./poseDirector";

describe("pose director", () => {
  it.each([
    ["你好呀", "greet", "wave"],
    ["早安，Remi", "greet", "wave"],
    ["陪我读书吧", "study", "reading"],
    ["一起学习", "study", "reading"],
    ["我去写作业", "study", "reading"],
    ["休息一下吧", "rest", "stretch"],
    ["我有点困了", "rest", "doze"],
    ["晚安", "sleep", "sleep"],
    ["谢谢你", "happy", "happy"],
    ["给我加油", "encourage", "happy"],
  ] as const)("maps %s to %s / %s", (text, intent, pose) => {
    const applied = applyPoseIntent(
      createPoseDirectorState(0, () => 0),
      text,
      1,
    );
    expect(detectPoseIntent(text)).toBe(intent);
    expect(applied.preferredPose).toBe(pose);
  });

  it("honors priority while allowing interaction talk to suspend and resume a scene", () => {
    const reading = applyPoseIntent(
      createPoseDirectorState(0, () => 0),
      "陪我读书",
      1,
    ).state;
    expect(
      resolveDirectedPose(reading, { talking: true, walking: true }, 2),
    ).toBe("reading");
    expect(
      resolveDirectedPose(
        reading,
        { talking: true, walking: true, interactionOverrideScene: true },
        2,
      ),
    ).toBe("talk");
    expect(resolveDirectedPose(reading, {}, 3)).toBe("reading");
    expect(resolveDirectedPose(reading, { sleeping: true }, 3)).toBe("sleep");
  });

  it("keeps repeated scene/emote requests bounded by cooldown", () => {
    const initial = createPoseDirectorState(0, () => 0);
    const firstWave = applyPoseIntent(initial, "你好", 1).state;
    const repeatedWave = applyPoseIntent(firstWave, "你好", 2_000).state;
    expect(repeatedWave.emoteUntil).toBe(firstWave.emoteUntil);

    const firstReading = applyPoseIntent(initial, "一起学习", 1).state;
    const repeatedReading = applyPoseIntent(
      firstReading,
      "陪我读书",
      2_000,
    ).state;
    expect(repeatedReading.sceneUntil).toBe(firstReading.sceneUntil);
    expect(firstWave.emoteUntil).toBe(4_001);
    expect(firstReading.sceneUntil).toBe(45_001);
  });

  it("plays a short explicit emote over a scene and then resumes the scene", () => {
    const reading = applyPoseIntent(
      createPoseDirectorState(0, () => 0),
      "一起学习",
      1,
    ).state;
    const encouraged = applyPoseIntent(reading, "加油", 2).state;
    expect(resolveDirectedPose(encouraged, {}, 3)).toBe("happy");
    expect(resolveDirectedPose(encouraged, {}, 4_003)).toBe("reading");
    expect(encouraged.sceneUntil).toBe(reading.sceneUntil);
  });

  it("gives wave a full visible dwell after a slow interaction, then resumes scene", () => {
    const reading = applyPoseIntent(
      createPoseDirectorState(0, () => 0),
      "一起学习",
      1,
    ).state;
    const greeting = applyPoseIntent(reading, "你好", 2).state;
    const resumed = resumePendingInteractionEmote(greeting, 10_000);
    expect(resumed.sceneUntil).toBe(reading.sceneUntil);
    expect(resolveDirectedPose(resumed, {}, 13_999)).toBe("wave");
    expect(resolveDirectedPose(resumed, {}, 14_000)).toBe("reading");

    const idleGreeting = applyPoseIntent(
      createPoseDirectorState(0, () => 0),
      "早安",
      1,
    ).state;
    const idleResumed = resumePendingInteractionEmote(idleGreeting, 10_000);
    expect(resolveDirectedPose(idleResumed, {}, 13_999)).toBe("wave");
    expect(resolveDirectedPose(idleResumed, {}, 14_000)).toBe("idle");
  });

  it("uses injectable random for a low-frequency weighted idle schedule", () => {
    expect(nextIdleDelayMs(() => 0)).toBe(45_000);
    expect(nextIdleDelayMs(() => 1)).toBe(120_000);
    expect(selectIdleMicro(() => 0.2)).toBe("curious");
    expect(selectIdleMicro(() => 0.7)).toBe("stretch");
    expect(selectIdleMicro(() => 0.9)).toBe("happy");
    expect(selectIdleMicro(() => 0.99)).toBe("wave");
  });

  it("never starts idle behavior while busy and reschedules instead", () => {
    const due = { ...createPoseDirectorState(0, () => 0), nextIdleAt: 100 };
    const busy = advanceIdleBehavior(due, { talking: true }, 100, () => 0);
    expect(busy.idleMicro).toBeUndefined();
    expect(busy.nextIdleAt).toBe(45_100);

    const idle = advanceIdleBehavior(due, {}, 100, () => 0.2);
    expect(idle.idleMicro).toBe("curious");
    expect(resolveDirectedPose(idle, {}, 101)).toBe("curious");

    const dragging = advanceIdleBehavior(due, { dragging: true }, 100, () => 0);
    expect(dragging.idleMicro).toBeUndefined();
  });

  it.each([
    ["sleep", { sleeping: true }],
    ["talk", { talking: true }],
    ["think", { thinking: true }],
    ["walk", { walking: true }],
    ["drag", { dragging: true }],
  ] as const)("blocks idle micro during %s", (_label, signals) => {
    const due = { ...createPoseDirectorState(0, () => 0), nextIdleAt: 100 };
    expect(
      advanceIdleBehavior(due, signals, 100, () => 0).idleMicro,
    ).toBeUndefined();
  });

  it("blocks idle micro while an explicit scene is active", () => {
    const reading = applyPoseIntent(
      createPoseDirectorState(0, () => 0),
      "陪我读书",
      1,
    ).state;
    const due = { ...reading, nextIdleAt: 100 };
    expect(
      advanceIdleBehavior(due, {}, 100, () => 0).idleMicro,
    ).toBeUndefined();
  });
});
