import { describe, expect, it, vi } from "vitest";
import {
  walkSequence,
  supportOffset,
  legalPositionBounds,
  nextWanderMove,
  randomValidPosition,
  runWanderLoop,
  walkStepMs,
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

  it("keeps footfalls on the same ground line", () => {
    const values = [0.2, 0.5, 0.9, 0.9, 0.5];
    let index = 0;
    const move = nextWanderMove(
      { x: -900, y: 300 },
      workArea,
      "normal",
      () => values[index++] ?? 0.5,
    );
    expect(move.direction).toBe("right");
    expect(move.target.x).toBeGreaterThan(-900);
    expect(move.target.y).toBe(300);
    expect(move.durationMs).toBe(2000);
    expect(move.steps).toBe(2);
  });

  it("keeps most movement below one third of the horizontal work area", () => {
    const values = [0.2, 0.25, 0.2, 0.2, 0.2];
    let index = 0;
    const move = nextWanderMove(
      { x: -900, y: 300 },
      workArea,
      "normal",
      () => values[index++] ?? 0.2,
    );
    expect(Math.abs(move.target.x + 900)).toBeLessThan(workArea.width / 3);
  });

  it.each([
    ["slow", 1350],
    ["normal", 1000],
    ["fast", 800],
  ] as const)(
    "ties the %s cadence to full steps with no long-trip speedup",
    (speed, ms) => {
      expect(walkStepMs(speed)).toBe(ms);
      const area = {
        ...workArea,
        x: 0,
        width: 1920,
        petHeight: 200,
        petWidth: 200,
      };
      const origin = { x: 600, y: 100 };
      for (const n of [0, 0.3, 0.55, 0.95]) {
        const move = nextWanderMove(origin, area, speed, () => n);
        expect(move.steps).toBe(2 + Math.floor(n * 4));
        expect(Math.abs(move.target.x - origin.x)).toBe(move.steps * 58);
        expect(move.durationMs).toBe(move.steps * ms);
        expect(
          nextWanderMove(origin, { ...area, width: 7680 }, speed, () => n),
        ).toEqual(move);
      }
    },
  );

  it.each(["left", "right"] as const)(
    "pins the support sole through each %s step and never drifts on the landing pose",
    (direction) => {
      const area = { ...workArea, x: 0, width: 2560, petHeight: 448 };
      const origin = { x: 1200, y: 120 };
      const random = vi
        .fn()
        .mockReturnValueOnce(0.95)
        .mockReturnValue(direction === "left" ? 0 : 1);
      const plan = nextWanderMove(origin, area, "normal", random);
      const frames = walkSequence(plan);
      const sign = direction === "left" ? -1 : 1;
      expect(plan.steps).toBe(5);
      expect(frames.filter((f) => f.landing)).toHaveLength(5);
      let x = origin.x;
      for (let step = 0; step < plan.steps; step++) {
        // Contact points sampled from the light and dark shoe in the source strip.
        const soles = step % 2 ? [247, 216, 188, 117] : [251, 208, 184, 121];
        const foot = x + sign * soles[0];
        for (let i = 0; i < 4; i++) {
          const { pose, landing } = frames[step * 4 + i];
          expect(pose.frame).toBe((step * 4 + i) % 8);
          if (landing) x = landing.x;
          expect(x + sign * soles[i] + supportOffset(pose) * 448).toBeCloseTo(
            foot,
          );
        }
        const contact = frames[step * 4 + 4];
        expect(contact.landing).toBeUndefined();
        expect(supportOffset(contact.pose)).toBeCloseTo(0);
        expect(x).toBe(origin.x + sign * (step + 1) * 130);
      }
      expect(x).toBe(plan.target.x);
    },
  );

  it("keeps logical step length stable on Retina displays and turns at the edge", () => {
    const start = { x: 0, y: 45 };
    const area = {
      ...workArea,
      x: 0,
      petHeight: 200,
      petWidth: 200,
      scaleFactor: 1,
    };
    const one = nextWanderMove(start, area, "normal", () => 0);
    const two = nextWanderMove(
      start,
      { ...area, scaleFactor: 2, petWidth: 400, petHeight: 400 },
      "normal",
      () => 0,
    );
    expect(one.direction).toBe("right");
    expect(two.target.x).toBe(2 * one.target.x);
    expect(two.durationMs).toBe(one.durationMs);
    expect(nextWanderMove(start, { ...area, width: 220 }).steps).toBe(0);
  });

  it.each(["slow", "normal", "fast"] as const)(
    "only moves the window once on each %s landing",
    async (speed) => {
      vi.useFakeTimers();
      try {
        const c = new AbortController();
        let frame = -1;
        const moved: { x: number; y: number; frame: number }[] = [];
        const poses: number[] = [];
        const finish = vi.fn(async () => c.abort());
        const loop = runWanderLoop({
          workArea,
          initialPosition: { x: -900, y: 300 },
          speed,
          move: async (p) => {
            moved.push({ ...p, frame });
          },
          onMoveStart: async (p) => {
            frame = p.frame;
            poses.push(frame);
          },
          onPose: (p) => {
            frame = p.frame;
            poses.push(frame);
          },
          onMoveFinished: finish,
          signal: c.signal,
          wanderDelayMs: 100,
          random: () => 0.2,
        });
        const stepMs = walkStepMs(speed);
        const contactAt = 100 + Math.round(stepMs * 0.7);
        await vi.advanceTimersByTimeAsync(contactAt - 1);
        expect(moved).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(moved).toEqual([{ x: -993, y: 300, frame: 3 }]);
        await vi.advanceTimersByTimeAsync(stepMs - 1);
        expect(moved).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(moved[1]).toEqual({ x: -1086, y: 300, frame: 7 });
        await vi.advanceTimersByTimeAsync(stepMs);
        await loop;
        expect(poses).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 0]);
        expect(moved).toHaveLength(2);
        expect(finish).toHaveBeenCalledWith({ x: -1086, y: 300 });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("cancels a lifted foot before landing without moving the window", async () => {
    vi.useFakeTimers();
    try {
      const c = new AbortController();
      const move = vi.fn();
      const onMoveCancelled = vi.fn();
      const loop = runWanderLoop({
        workArea,
        initialPosition: { x: -900, y: 300 },
        move,
        onMoveCancelled,
        signal: c.signal,
        wanderDelayMs: 10,
        random: () => 0.2,
      });
      await vi.advanceTimersByTimeAsync(550);
      c.abort();
      await loop;
      expect(move).not.toHaveBeenCalled();
      expect(onMoveCancelled).toHaveBeenCalledWith({ x: -900, y: 300 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not catch up with a burst after the WebView stalls", async () => {
    vi.useFakeTimers();
    try {
      const c = new AbortController();
      const move = vi.fn(async (_position: { x: number; y: number }) => {
        await new Promise((resolve) => setTimeout(resolve, 1400));
      });
      const finish = vi.fn(async () => c.abort());
      const loop = runWanderLoop({
        workArea,
        initialPosition: { x: -900, y: 300 },
        move,
        onMoveFinished: finish,
        signal: c.signal,
        wanderDelayMs: 100,
        random: () => 0.2,
      });
      await vi.advanceTimersByTimeAsync(2900);
      await loop;
      expect(move).toHaveBeenCalledOnce();
      expect(finish).toHaveBeenCalledWith(move.mock.calls[0][0]);
    } finally {
      vi.useRealTimers();
    }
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
      speed: "fast",
      onMoveFinished,
      onMoveCancelled,
      random: () => 0.2,
    });
    await vi.advanceTimersByTimeAsync(800);
    await loop;
    expect(onMoveFinished).not.toHaveBeenCalled();
    expect(onMoveCancelled).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
