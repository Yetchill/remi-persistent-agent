import { describe, expect, it } from "vitest";
import {
  estimateSpeechBubbleDuration,
  speechBubbleState,
  truncateSpeechText,
} from "./bubbleState";

describe("proactive bubble timing", () => {
  it("keeps short and long Unicode messages inside the display bounds", () => {
    expect(
      estimateSpeechBubbleDuration("辛苦啦 (｡･ω･｡) ✨"),
    ).toBeGreaterThanOrEqual(3_200);
    expect(estimateSpeechBubbleDuration("猫".repeat(60))).toBeGreaterThan(
      estimateSpeechBubbleDuration("猫"),
    );
    expect(estimateSpeechBubbleDuration("a".repeat(1_000))).toBe(20_000);
  });

  it("limits proactive speech without breaking Unicode rendering", () => {
    expect(truncateSpeechText("早呀～ ✨")).toBe("早呀～ ✨");
    const truncated = truncateSpeechText("猫".repeat(130));
    expect(Array.from(truncated)).toHaveLength(120);
    expect(truncated.endsWith("...")).toBe(true);
  });

  it("turns a proactive backend event into a visible speech bubble", () => {
    expect(
      speechBubbleState({
        text: "想起你之前在看的论文了。",
        durationMs: 5_000,
        source: "proactive",
        placement: "left",
      }),
    ).toEqual({
      mode: "speech",
      text: "想起你之前在看的论文了。",
      source: "proactive",
      placement: "left",
    });
  });

  it("keeps local reminder events distinct from heartbeat speech", () => {
    expect(
      speechBubbleState({
        text: "⏰ 该喝水了",
        durationMs: 5_000,
        source: "reminder",
        placement: "above",
      }),
    ).toEqual(
      expect.objectContaining({
        mode: "speech",
        source: "reminder",
        text: "⏰ 该喝水了",
      }),
    );
  });
});
