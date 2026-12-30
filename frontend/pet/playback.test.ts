import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PosePlayer } from "./playback";
import { estimateTalkDuration } from "./animation";

describe("pose playback", () => {
  let player: PosePlayer;
  beforeEach(() => {
    vi.useFakeTimers({ now: 5000 });
    player = new PosePlayer(vi.fn());
    player.start();
  });
  afterEach(() => {
    player.stop();
    vi.useRealTimers();
  });

  it("suspends reading for a reply and plays the greeting before resuming", () => {
    player.beginMessage("陪我读书");
    expect(player.pose).toBe("think");
    player.speak("好");
    player.finishMessage();
    expect(player.pose).toBe("talk");
    vi.advanceTimersByTime(estimateTalkDuration("好"));
    expect(player.pose).toBe("reading");
    player.beginMessage("你好");
    vi.advanceTimersByTime(8000);
    player.speak("你好呀");
    player.finishMessage();
    vi.advanceTimersByTime(estimateTalkDuration("你好呀"));
    expect(player.pose).toBe("wave");
    vi.advanceTimersByTime(4000);
    expect(player.pose).toBe("reading");
    vi.advanceTimersByTime(45000);
    expect(player.pose).not.toBe("reading");
  });

  it("interrupts a reply without letting an old callback cancel the next message", () => {
    const stale = vi.fn();
    player.speak("好", stale);
    player.beginMessage("困了");
    vi.advanceTimersByTime(2000);
    expect(stale).not.toHaveBeenCalled();
    expect(player.pose).toBe("think");
    player.finishMessage();
    expect(player.pose).toBe("doze");
    expect(vi.getTimerCount()).toBe(1);
  });

  it("clears movement on drag and cancels every timer when sleeping or closed", () => {
    player.move(true);
    expect(player.pose).toBe("walk");
    player.drag(true);
    expect(player.pose).toBe("idle");
    player.drag(false);
    player.beginMessage("晚安");
    player.speak("晚安");
    expect(player.pose).toBe("sleep");
    expect(vi.getTimerCount()).toBe(0);
    player.rest(false);
    expect(player.pose).toBe("idle");
    expect(vi.getTimerCount()).toBe(1);
    player.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
