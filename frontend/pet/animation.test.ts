import { describe, expect, it } from "vitest";
import { estimateTalkDuration, visualStateForActivity } from "./animation";

describe("Remi Hanfu visual animation", () => {
  it("maps persisted Agent activity without creating another Agent state", () => {
    expect(visualStateForActivity("idle")).toBe("idle");
    expect(visualStateForActivity("wandering")).toBe("walk");
    expect(visualStateForActivity("thinking")).toBe("think");
    expect(visualStateForActivity("talking")).toBe("talk");
    expect(visualStateForActivity("sleeping")).toBe("sleep");
  });

  it("uses deterministic bounded talk timing", () => {
    expect(estimateTalkDuration("好")).toBe(1_200);
    expect(estimateTalkDuration("a".repeat(1_000))).toBe(5_000);
    expect(estimateTalkDuration("这是一条稍长的回复")).toBeGreaterThan(1_200);
  });
});
