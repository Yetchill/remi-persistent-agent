import { describe, expect, it } from "vitest";
import {
  estimateTalkDuration,
  frameIndexAtElapsed,
  framesForVisualState,
  PET_ANIMATION_CLIPS,
  resolveVisualState,
  visualStateForActivity,
} from "./animation";

describe("Remi Hanfu visual animation", () => {
  it("uses manifest loops for the animated visual states", () => {
    expect(framesForVisualState("idle")).toHaveLength(5);
    expect(framesForVisualState("walk")).toHaveLength(6);
    expect(framesForVisualState("talk")).toHaveLength(5);
    expect(framesForVisualState("think")).toHaveLength(4);
    expect(framesForVisualState("sleep")).toHaveLength(4);
    expect(framesForVisualState("curious")).toHaveLength(4);
    expect(framesForVisualState("wave")).toHaveLength(5);
    expect(framesForVisualState("stretch")).toHaveLength(5);
    expect(framesForVisualState("happy")).toHaveLength(4);
    expect(framesForVisualState("reading")).toHaveLength(4);
    expect(framesForVisualState("doze")).toHaveLength(3);
  });

  it("maps persisted Agent activity without creating another Agent state", () => {
    expect(visualStateForActivity("idle")).toBe("idle");
    expect(visualStateForActivity("wandering")).toBe("walk");
    expect(visualStateForActivity("thinking")).toBe("think");
    expect(visualStateForActivity("talking")).toBe("talk");
    expect(visualStateForActivity("sleeping")).toBe("sleep");
  });

  it("falls back to a non-empty state when an imported loop is empty", () => {
    expect(
      framesForVisualState("walk", {
        states: { idle: ["idle.png"], walk: ["walk.png"] },
        suggestedLoops: { walk: [] },
      }),
    ).toEqual(["walk.png"]);
    expect(
      framesForVisualState("think", {
        states: { idle: ["idle.png"] },
        suggestedLoops: { think: [] },
      }),
    ).toEqual(["idle.png"]);
  });

  it("resolves simultaneous visual signals with the documented priority", () => {
    expect(resolveVisualState(["idle", "talk"])).toBe("talk");
    expect(resolveVisualState(["idle", "walk"])).toBe("walk");
    expect(resolveVisualState(["talk", "think"])).toBe("talk");
    expect(resolveVisualState(["think", "sleep"])).toBe("sleep");
    expect(resolveVisualState(["talk", "reading"])).toBe("reading");
    expect(resolveVisualState(["walk", "wave"])).toBe("wave");
  });

  it("derives loop frames from elapsed time without timer drift", () => {
    const clip = PET_ANIMATION_CLIPS.walk;
    expect(frameIndexAtElapsed(0, 6, clip)).toBe(0);
    expect(frameIndexAtElapsed(clip.frameDurationMs * 2 + 1, 6, clip)).toBe(2);
    expect(frameIndexAtElapsed(clip.frameDurationMs * 7, 6, clip)).toBe(1);
    expect(frameIndexAtElapsed(clip.frameDurationMs, 6, clip, 4)).toBe(5);
  });

  it("uses deterministic bounded talk timing", () => {
    expect(estimateTalkDuration("好")).toBe(1_200);
    expect(estimateTalkDuration("a".repeat(1_000))).toBe(5_000);
    expect(estimateTalkDuration("这是一条稍长的回复")).toBeGreaterThan(1_200);
  });
});
