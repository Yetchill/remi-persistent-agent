import { walkStepMs } from "./motion";
import { describe, expect, it } from "vitest";
import {
  stripAnimation,
  stripFor,
  builtinPack,
  type PetVisualState,
} from "./assets";
import { POSE_LABELS } from "./animation";

describe("Remi action strips", () => {
  it("has one playable high-density strip for every selectable action", () => {
    const states = Object.keys(POSE_LABELS) as PetVisualState[];
    expect(states).toHaveLength(11);
    expect(Object.keys(builtinPack.states).sort()).toEqual([...states].sort());
    let count = 0;
    for (const state of states) {
      const { source, timeline } = stripFor(state);
      expect(source).toContain("/" + state + ".webp");
      const frames = new Set(timeline.map(([index]) => index));
      expect(Math.max(...frames)).toBe(frames.size - 1);
      expect(timeline.every(([, ms]) => ms > 0)).toBe(true);
      count += frames.size;
    }
    expect(count).toBe(65);
  });
  it("uses the resting pose if an unknown action reaches the renderer", () => {
    expect(stripFor("absent" as PetVisualState)).toEqual(stripFor("idle"));
  });
  it("holds each pose without interpolating or sliding into the next one", () => {
    const { duration, keyframes } = stripAnimation([
      [0, 500],
      [1, 125],
      [2, 125],
      [1, 250],
    ]);
    expect(duration).toBe(1000);
    expect(keyframes.map((k) => k.offset)).toEqual([0, 0.5, 0.625, 0.75, 1]);
    expect(keyframes.map((k) => k.objectPosition)).toEqual([
      "0% 50%",
      "50% 50%",
      "100% 50%",
      "50% 50%",
      "50% 50%",
    ]);
    expect(keyframes.every((k) => k.easing === "step-end")).toBe(true);
  });
  it("lands on alternate feet at whole step boundaries", () => {
    const { duration, keyframes } = stripAnimation(stripFor("walk").timeline);
    expect(duration).toBe(2 * walkStepMs());
    expect(keyframes[4].offset).toBe(0.5);
    expect(keyframes.map((k) => k.offset)).toEqual([
      0, 0.15, 0.24, 0.35, 0.5, 0.65, 0.74, 0.85, 1,
    ]);
  });
  it("makes the blink much shorter than the neutral expression", () => {
    const { timeline } = stripFor("idle");
    expect(timeline.find(([i]) => i === 3)![1]).toBeLessThan(170);
    expect(timeline[0][1]).toBeGreaterThan(1000);
  });
});
