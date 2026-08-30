import { describe, expect, it, vi } from "vitest";
import {
  interpolatePosition,
  legalPositionBounds,
  nextWanderMove,
  randomValidPosition,
  runWanderLoop,
} from "./motion";
import type { WorkArea } from "./screen";

const workArea: WorkArea = {
  x: -1440,
  y: 25,
  width: 1440,
  height: 875,
  scaleFactor: 2,
  petWidth: 320,
  petHeight: 320,
};

describe("local motion engine", () => {
  it("uses the physical window size reported by Tauri", () => {
    expect(legalPositionBounds(workArea)).toEqual({
      minX: -1440,
      maxX: -320,
      minY: 25,
      maxY: 580,
    });
  });

  it("accounts for work-area origin and pet size", () => {
    expect(legalPositionBounds(workArea, { width: 160, height: 160 })).toEqual({
      minX: -1440,
      maxX: -160,
      minY: 25,
      maxY: 740,
    });
  });

  it("always chooses a position inside the legal area", () => {
    expect(
      randomValidPosition(workArea, { width: 160, height: 160 }, () => 0),
    ).toEqual({
      x: -1440,
      y: 25,
    });
    expect(
      randomValidPosition(workArea, { width: 160, height: 160 }, () => 1),
    ).toEqual({
      x: -160,
      y: 740,
    });
  });

  it("smoothly interpolates and clamps progress", () => {
    expect(
      interpolatePosition({ x: 10, y: 20 }, { x: 110, y: 220 }, -1),
    ).toEqual({ x: 10, y: 20 });
    expect(
      interpolatePosition({ x: 10, y: 20 }, { x: 110, y: 220 }, 0.5),
    ).toEqual({ x: 60, y: 120 });
    expect(
      interpolatePosition({ x: 10, y: 20 }, { x: 110, y: 220 }, 2),
    ).toEqual({ x: 110, y: 220 });
  });

  it("prefers bounded horizontal trips with small vertical drift", () => {
    const values = [0.2, 0.5, 0.9, 0.9, 0.5];
    let index = 0;
    const move = nextWanderMove(
      { x: -900, y: 300 },
      workArea,
      2_400,
      () => values[index++] ?? 0.5,
    );
    expect(move.direction).toBe("right");
    expect(move.target.x).toBeGreaterThan(-900);
    expect(Math.abs(move.target.y - 300)).toBeLessThanOrEqual(56);
    expect(move.durationMs).toBeGreaterThanOrEqual(1_488);
    expect(move.durationMs).toBeLessThanOrEqual(3_480);
  });

  it("keeps most movement below one third of the horizontal work area", () => {
    const values = [0.2, 0.25, 0.2, 0.2, 0.2];
    let index = 0;
    const move = nextWanderMove(
      { x: -900, y: 300 },
      workArea,
      2_400,
      () => values[index++] ?? 0.2,
    );
    expect(Math.abs(move.target.x + 900)).toBeLessThan(workArea.width / 3);
  });

  it("rechecks Auto Wander before starting a delayed move", async () => {
    vi.useFakeTimers();
    const move = vi.fn().mockResolvedValue(undefined);
    const abortController = new AbortController();
    const addListener = vi.spyOn(abortController.signal, "addEventListener");
    const removeListener = vi.spyOn(
      abortController.signal,
      "removeEventListener",
    );
    const loop = runWanderLoop({
      workArea,
      initialPosition: { x: -1000, y: 100 },
      move,
      signal: abortController.signal,
      wanderDelayMs: 100,
      canMove: vi.fn().mockResolvedValue(false),
    });
    await vi.advanceTimersByTimeAsync(250);
    abortController.abort();
    await loop;
    expect(move).not.toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalledTimes(addListener.mock.calls.length);
    vi.useRealTimers();
  });

  it("reports cancellation without finishing an aborted move", async () => {
    vi.useFakeTimers();
    const abortController = new AbortController();
    const onMoveFinished = vi.fn();
    const onMoveCancelled = vi.fn();
    const loop = runWanderLoop({
      workArea,
      initialPosition: { x: -900, y: 300 },
      move: vi.fn().mockImplementation(async () => abortController.abort()),
      signal: abortController.signal,
      wanderDelayMs: 10,
      moveDurationMs: 100,
      onMoveFinished,
      onMoveCancelled,
      random: () => 0.2,
    });
    await vi.advanceTimersByTimeAsync(20);
    await loop;
    expect(onMoveFinished).not.toHaveBeenCalled();
    expect(onMoveCancelled).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
