import manifest from "../assets/pets/remi_hanfu/manifest.json";
import type { MovementSpeed } from "../settings/settings";
import type { PetPosition, PetSize, WorkArea } from "./screen";

// The two four-pose steps share a contact cadence. The last pose in each
// half extends the leading foot. The following planted pose holds that spot.
const walkFrames = manifest.timelines.walk;
const posesPerStep = walkFrames.length / 2;
const NORMAL_STEP_MS =
  walkFrames.reduce((sum, [, duration]) => sum + duration, 0) / 2;
export function walkStepMs(speed: MovementSpeed = "normal") {
  return Math.round(
    NORMAL_STEP_MS * { slow: 1.35, normal: 1, fast: 0.8 }[speed],
  );
}

export type WalkPlayback = {
  direction: "left" | "right";
  frame: number;
};

export type WanderMove = {
  origin: PetPosition;
  target: PetPosition;
  direction: WalkPlayback["direction"];
  steps: number;
  stepMs: number;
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

// Measured support points on the soles in the 336 × 448 walk cells.
// Each foot transfers weight to the opposite shoe on the next contact.
const SOLE_X = [251, 208, 184, 121, 247, 216, 188, 117];
const STRIDE = SOLE_X[0] - SOLE_X[3];
const CELL_HEIGHT = 448;

export function supportOffset(walk: WalkPlayback) {
  const phase = walk.frame % posesPerStep;
  if (phase === posesPerStep - 1) return 0; // The window now owns the full step.
  const anchor = SOLE_X[walk.frame - phase];
  const shift = (anchor - SOLE_X[walk.frame]) / CELL_HEIGHT;
  return walk.direction === "left" ? -shift : shift;
}

export function nextWanderMove(
  current: PetPosition,
  workArea: WorkArea,
  speed: MovementSpeed = "normal",
  random = Math.random,
): WanderMove {
  const bounds = legalPositionBounds(workArea);
  const stride = Math.max(
    1,
    Math.round((workArea.petHeight * STRIDE) / CELL_HEIGHT),
  );
  const desired = 2 + Math.min(3, Math.floor(random() * 4));
  const left = current.x - bounds.minX;
  const right = bounds.maxX - current.x;
  const preferLeft = random() < 0.5;
  const goLeft =
    (preferLeft ? left : right) >= desired * stride ? preferLeft : left > right;
  const steps = Math.max(
    0,
    Math.min(desired, Math.floor((goLeft ? left : right) / stride)),
  );
  const distance = steps * stride;
  const stepMs = walkStepMs(speed);
  return {
    origin: current,
    target: {
      x: current.x + (goLeft ? -distance : distance),
      y: current.y,
    },
    direction: goLeft ? "left" : "right",
    steps,
    stepMs,
    durationMs: steps * stepMs,
  };
}

/** The only positions are whole footprints. No tween and no end-of-step correction. */
export function walkSequence(move: WanderMove) {
  const { direction, origin, target, stepMs, steps } = move;
  const stride = steps ? (target.x - origin.x) / steps : 0;
  let elapsed = 0;
  return Array.from({ length: steps * posesPerStep + 1 }, (_, index) => {
    const [frame, ms] = walkFrames[index % walkFrames.length];
    const at = Math.round((elapsed * stepMs) / NORMAL_STEP_MS);
    elapsed += ms;
    const landed = index % posesPerStep === posesPerStep - 1;
    const completed = Math.floor((index + 1) / posesPerStep);
    return {
      at,
      pose: { direction, frame },
      landing: landed
        ? { x: origin.x + completed * stride, y: origin.y }
        : undefined,
    };
  });
}

type WanderLoopOptions = {
  workArea: WorkArea;
  initialPosition: PetPosition;
  move: (target: PetPosition) => Promise<unknown>;
  onMoveStart?: (walk: WalkPlayback) => Promise<unknown>;
  onPose?: (walk: WalkPlayback) => void;
  onMoveFinished?: (target: PetPosition) => Promise<unknown>;
  onMoveCancelled?: (target: PetPosition) => Promise<unknown>;
  signal: AbortSignal;
  wanderDelayMs: number;
  speed?: MovementSpeed;
  canMove?: () => Promise<boolean>;
  random?: () => number;
};

function waitForMotion(
  signal: AbortSignal,
  ms: number,
  alignWithPaint = false,
) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    let paint: number | undefined;
    function finish() {
      clearTimeout(timer);
      if (paint !== undefined) cancelAnimationFrame(paint);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(() => {
      // One paint callback per exposure, with no position updates in between.
      if (alignWithPaint && typeof requestAnimationFrame === "function")
        paint = requestAnimationFrame(finish);
      else finish();
    }, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function runWanderLoop({
  workArea,
  initialPosition,
  move,
  onMoveStart,
  onPose,
  onMoveFinished,
  onMoveCancelled,
  signal,
  wanderDelayMs,
  speed,
  canMove,
  random = Math.random,
}: WanderLoopOptions) {
  let current = initialPosition;

  while (!signal.aborted) {
    await waitForMotion(signal, wanderDelayMs);
    if (signal.aborted) break;
    if (canMove && !(await canMove())) continue;

    if (signal.aborted) break;
    const plan = nextWanderMove(current, workArea, speed, random);
    if (!plan.steps) continue;
    const [first, ...sequence] = walkSequence(plan);
    await onMoveStart?.(first.pose);
    const startedAt = performance.now();
    for (const { at, pose, landing } of sequence) {
      const due = startedAt + at;
      await waitForMotion(signal, Math.max(0, due - performance.now()), true);
      // Do not replay missed steps after sleep or a stalled WebView.
      if (signal.aborted || performance.now() - due > plan.stepMs * 0.15) break;
      onPose?.(pose);
      if (landing) {
        await move(landing);
        current = landing;
      }
    }
    if (!signal.aborted && current.x === plan.target.x) {
      await waitForMotion(signal, Math.round(plan.stepMs * 0.14));
    }
    if (signal.aborted) {
      await onMoveCancelled?.(current);
      break;
    }
    await onMoveFinished?.(current);
  }
}
