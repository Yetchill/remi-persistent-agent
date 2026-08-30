import type { PetPosition, PetSize, WorkArea } from "./screen";

const DEFAULT_WANDER_DELAY_MS = 8_000;
const DEFAULT_MOVE_DURATION_MS = 2_400;

export type MotionDirection = "left" | "right" | "none";

export type WanderMove = {
  origin: PetPosition;
  target: PetPosition;
  direction: Exclude<MotionDirection, "none">;
  durationMs: number;
};

export function legalPositionBounds(
  workArea: WorkArea,
  petSize: PetSize = {
    width: workArea.petWidth,
    height: workArea.petHeight,
  },
) {
  return {
    minX: workArea.x,
    maxX: Math.max(workArea.x, workArea.x + workArea.width - petSize.width),
    minY: workArea.y,
    maxY: Math.max(workArea.y, workArea.y + workArea.height - petSize.height),
  };
}

export function randomValidPosition(
  workArea: WorkArea,
  petSize: PetSize = {
    width: workArea.petWidth,
    height: workArea.petHeight,
  },
  random = Math.random,
): PetPosition {
  const bounds = legalPositionBounds(workArea, petSize);
  return {
    x: Math.round(bounds.minX + random() * (bounds.maxX - bounds.minX)),
    y: Math.round(bounds.minY + random() * (bounds.maxY - bounds.minY)),
  };
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

/** Prefer short/medium horizontal trips with restrained vertical movement. */
export function nextWanderMove(
  current: PetPosition,
  workArea: WorkArea,
  moveDurationMs = DEFAULT_MOVE_DURATION_MS,
  random = Math.random,
): WanderMove {
  const bounds = legalPositionBounds(workArea);
  const horizontalRange = Math.max(1, bounds.maxX - bounds.minX);
  const verticalRange = Math.max(1, bounds.maxY - bounds.minY);
  const longTrip = random() > 0.84;
  const distanceRatio = longTrip
    ? 0.34 + random() * 0.24
    : 0.08 + random() * 0.24;
  const preferredDirection = random() < 0.5 ? -1 : 1;
  let x = clamp(
    current.x + preferredDirection * horizontalRange * distanceRatio,
    bounds.minX,
    bounds.maxX,
  );
  if (Math.abs(x - current.x) < Math.min(48, horizontalRange * 0.06)) {
    x = clamp(
      current.x - preferredDirection * horizontalRange * distanceRatio,
      bounds.minX,
      bounds.maxX,
    );
  }
  const yDirection = random() < 0.5 ? -1 : 1;
  const y = clamp(
    current.y + yDirection * verticalRange * (0.02 + random() * 0.08),
    bounds.minY,
    bounds.maxY,
  );
  const distance = Math.hypot(x - current.x, y - current.y);
  const referenceDistance = Math.max(80, horizontalRange * 0.24);
  const durationScale = clamp(distance / referenceDistance, 0.62, 1.45);
  const target = { x: Math.round(x), y: Math.round(y) };
  return {
    origin: current,
    target,
    direction: target.x < current.x ? "left" : "right",
    durationMs: Math.round(moveDurationMs * durationScale),
  };
}

export function interpolatePosition(
  from: PetPosition,
  to: PetPosition,
  progress: number,
): PetPosition {
  const clamped = Math.min(1, Math.max(0, progress));
  const eased =
    clamped < 0.5 ? 4 * clamped ** 3 : 1 - (-2 * clamped + 2) ** 3 / 2;
  return {
    x: Math.round(from.x + (to.x - from.x) * eased),
    y: Math.round(from.y + (to.y - from.y) * eased),
  };
}

type WanderLoopOptions = {
  workArea: WorkArea;
  initialPosition: PetPosition;
  move: (target: PetPosition) => Promise<unknown>;
  onMoveStart?: (move: WanderMove) => Promise<unknown>;
  onMoveFinished?: (target: PetPosition) => Promise<unknown>;
  onMoveCancelled?: (target: PetPosition) => Promise<unknown>;
  signal: AbortSignal;
  wanderDelayMs?: number;
  moveDurationMs?: number;
  canMove?: () => Promise<boolean>;
  random?: () => number;
};

function delay(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) globalThis.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => finish();
    timer = globalThis.setTimeout(finish, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) finish();
  });
}

function nextFrame(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let frame: number | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) globalThis.clearTimeout(timer);
      if (frame !== undefined) globalThis.cancelAnimationFrame?.(frame);
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => finish();
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) return finish();
    if (typeof globalThis.requestAnimationFrame !== "function") {
      timer = globalThis.setTimeout(finish, 16);
      return;
    }
    frame = globalThis.requestAnimationFrame(finish);
  });
}

export async function runWanderLoop({
  workArea,
  initialPosition,
  move,
  onMoveStart,
  onMoveFinished,
  onMoveCancelled,
  signal,
  wanderDelayMs = DEFAULT_WANDER_DELAY_MS,
  moveDurationMs = DEFAULT_MOVE_DURATION_MS,
  canMove,
  random = Math.random,
}: WanderLoopOptions) {
  let current = initialPosition;

  while (!signal.aborted) {
    await delay(wanderDelayMs, signal);
    if (signal.aborted) break;
    if (canMove && !(await canMove())) continue;

    const wanderMove = nextWanderMove(
      current,
      workArea,
      moveDurationMs,
      random,
    );
    const { origin, target, durationMs } = wanderMove;
    let lastPosition = current;
    const startedAt = performance.now();
    await onMoveStart?.(wanderMove);

    while (!signal.aborted) {
      const progress = (performance.now() - startedAt) / durationMs;
      const next = interpolatePosition(origin, target, progress);
      await move(next);
      lastPosition = next;
      if (progress >= 1) break;
      await nextFrame(signal);
    }

    if (signal.aborted) {
      await onMoveCancelled?.(lastPosition);
      break;
    }
    current = target;
    await onMoveFinished?.(current);
  }
}
