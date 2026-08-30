import { useEffect, useRef, useState } from "react";
import { REMI_HANFU_CHARACTER } from "./assets";
import type { PetActivity } from "./petState";
import type { ResolvedPetPack } from "./packs";

export type PetVisualState =
  | "idle"
  | "walk"
  | "talk"
  | "think"
  | "sleep"
  | "curious"
  | "wave"
  | "stretch"
  | "happy"
  | "reading"
  | "doze";

export type PetAnimationClip = {
  frameDurationMs: number;
  loop: boolean;
};

export const PET_ANIMATION_CLIPS: Readonly<
  Record<PetVisualState, PetAnimationClip>
> = {
  idle: { frameDurationMs: 520, loop: true },
  walk: { frameDurationMs: 125, loop: true },
  talk: { frameDurationMs: 260, loop: true },
  think: { frameDurationMs: 620, loop: true },
  sleep: { frameDurationMs: 1_000, loop: true },
  curious: { frameDurationMs: 620, loop: true },
  wave: { frameDurationMs: 260, loop: true },
  stretch: { frameDurationMs: 520, loop: true },
  happy: { frameDurationMs: 360, loop: true },
  reading: { frameDurationMs: 700, loop: true },
  doze: { frameDurationMs: 900, loop: true },
};

export function visualStateForActivity(activity: PetActivity): PetVisualState {
  if (activity === "sleeping") return "sleep";
  if (activity === "thinking") return "think";
  if (activity === "talking") return "talk";
  if (activity === "wandering") return "walk";
  return "idle";
}

const VISUAL_PRIORITY: PetVisualState[] = [
  "sleep",
  "reading",
  "doze",
  "talk",
  "think",
  "curious",
  "wave",
  "stretch",
  "happy",
  "walk",
  "idle",
];

export function resolveVisualState(
  activeStates: readonly PetVisualState[],
): PetVisualState {
  return (
    VISUAL_PRIORITY.find((state) => activeStates.includes(state)) ?? "idle"
  );
}

export function framesForVisualState(
  state: PetVisualState,
  pack?: Pick<ResolvedPetPack, "states" | "suggestedLoops">,
): readonly string[] {
  if (pack) {
    const idle = pack.states.idle?.length
      ? pack.states.idle
      : REMI_HANFU_CHARACTER.states.idle;
    const stateFrames = pack.states[state]?.length ? pack.states[state] : idle;
    return pack.suggestedLoops[state]?.length
      ? pack.suggestedLoops[state]
      : stateFrames;
  }
  const loops: Partial<Record<PetVisualState, readonly string[]>> =
    REMI_HANFU_CHARACTER.loops;
  return (
    loops[state] ??
    REMI_HANFU_CHARACTER.states[
      state as keyof typeof REMI_HANFU_CHARACTER.states
    ] ??
    REMI_HANFU_CHARACTER.loops.idle
  );
}

export function estimateTalkDuration(text: string) {
  return Math.min(5_000, Math.max(1_200, 1_100 + text.trim().length * 45));
}

export function frameIndexAtElapsed(
  elapsedMs: number,
  frameCount: number,
  clip: PetAnimationClip,
  initialFrame = 0,
) {
  if (frameCount <= 1) return 0;
  const advanced = Math.max(0, Math.floor(elapsedMs / clip.frameDurationMs));
  if (clip.loop) return (initialFrame + advanced) % frameCount;
  return Math.min(frameCount - 1, initialFrame + advanced);
}

export function usePetAnimationFrame(
  state: PetVisualState,
  pack?: Pick<ResolvedPetPack, "states" | "suggestedLoops">,
) {
  const frames = framesForVisualState(state, pack);
  const [frameIndex, setFrameIndex] = useState(0);
  const frameIndexRef = useRef(0);

  useEffect(() => {
    if (frames.length < 2) {
      frameIndexRef.current = 0;
      setFrameIndex(0);
      return;
    }
    const clip = PET_ANIMATION_CLIPS[state];
    const initialFrame = frameIndexRef.current % frames.length;
    const startedAt = performance.now();
    let animationFrame = 0;
    const tick = (now: number) => {
      const next = frameIndexAtElapsed(
        now - startedAt,
        frames.length,
        clip,
        initialFrame,
      );
      if (next !== frameIndexRef.current) {
        frameIndexRef.current = next;
        setFrameIndex(next);
      }
      animationFrame = window.requestAnimationFrame(tick);
    };
    animationFrame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [frames, state]);

  return frames[frameIndex] ?? frames[0];
}
