import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PACK_FRAME_MS, type PetVisualState } from "./animation";
import { stripAnimation, stripFor } from "./assets";
import { supportOffset, walkStepMs, type WalkPlayback } from "./motion";
import type { MovementSpeed } from "../settings/settings";
import { frameFilesForState, type ResolvedPetPack } from "./packs";

type PetArtworkProps = {
  name: string;
  opacity: number;
  visualState?: PetVisualState;
  className?: string;
  pack?: ResolvedPetPack;
  walk?: WalkPlayback;
  previewSpeed?: MovementSpeed;
};

async function decodeFrame(source: string) {
  const image = new Image();
  image.src = source;
  return image.decode().then(
    () => true,
    () => false,
  );
}

// Cache only readiness. The WebView can evict the decoded images itself.
export class StateFramePreloader {
  private ready = new Set<string>();
  private inflight = new Map<string, Promise<boolean>>();

  constructor(
    private capacity = 2,
    private decoder = decodeFrame,
  ) {}

  preload(key: string, sources: readonly string[]) {
    if (this.ready.delete(key)) {
      this.ready.add(key);
      return Promise.resolve(true);
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const task = Promise.all([...new Set(sources)].map(this.decoder))
      .then((results) => {
        if (!results.length || !results.every(Boolean)) return false;
        this.ready.add(key);
        if (this.ready.size > this.capacity)
          this.ready.delete(this.ready.values().next().value!);
        return true;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  has(key: string) {
    return this.ready.has(key);
  }
  readyFamilyKeys() {
    return [...this.ready];
  }
}

const cache = new StateFramePreloader();
function clipFor(state: PetVisualState, pack?: ResolvedPetPack) {
  if (pack?.source === "imported") {
    return {
      state,
      frames: frameFilesForState(pack, state),
      animation: undefined,
    };
  }
  const { source, timeline } = stripFor(state);
  return { state, frames: [source], animation: stripAnimation(timeline) };
}
const idle = clipFor("idle");

export function PetArtwork({
  name,
  opacity,
  visualState = "idle",
  className,
  pack,
  walk,
  previewSpeed,
}: PetArtworkProps) {
  const ref = useRef<HTMLImageElement>(null);
  const target = useMemo(() => clipFor(visualState, pack), [visualState, pack]);
  const [clip, setClip] = useState(idle);

  useEffect(() => {
    let current = true;
    void cache.preload(target.frames.join("|"), target.frames).then((ok) => {
      if (current) setClip(ok ? target : idle);
    });
    return () => {
      current = false;
    };
  }, [target]);

  useLayoutEffect(() => {
    // Hold the last walking pose while the next action decodes. Do not start
    // a fresh preview loop or reverse a left-facing step during that handoff.
    if (clip.state === "walk" && visualState !== "walk") return;
    const image = ref.current!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let playback: Animation | undefined;
    let timer: number | undefined;
    const cycleMs = 2 * walkStepMs(previewSpeed);
    const stop = () => {
      playback?.cancel();
      window.clearInterval(timer);
    };
    const play = () => {
      stop();
      image.style.objectPosition = "";
      image.style.left = "";
      image.dataset.direction =
        clip.state === "walk" && walk ? walk.direction : "none";
      if (image.getAttribute("src") !== clip.frames[0])
        image.src = clip.frames[0];
      if (reduced.matches || document.hidden) return;
      // Desktop walking is driven only by the footprint sequence. A CSS
      // animation or interval here would let the legs drift out of phase.
      if (clip.state === "walk" && walk) {
        if (clip.animation) {
          image.style.objectPosition = (walk.frame * 100) / 7 + "% 50%";
          image.style.left = supportOffset(walk) * 100 + "%";
        } else {
          image.src =
            clip.frames[Math.floor((walk.frame * clip.frames.length) / 8)];
        }
        return;
      }
      const start = performance.now();
      if (clip.animation) {
        const { keyframes, duration } = clip.animation;
        playback = image.animate(keyframes, {
          duration: clip.state === "walk" ? cycleMs : duration,
          iterations: Infinity,
        });
      } else if (clip.frames.length > 1) {
        const ms =
          clip.state === "walk"
            ? cycleMs / clip.frames.length
            : PACK_FRAME_MS[clip.state];
        const paint = () => {
          image.src =
            clip.frames[
              Math.floor((performance.now() - start) / ms) % clip.frames.length
            ];
        };
        paint();
        timer = window.setInterval(paint, ms);
      }
    };
    play();
    reduced.addEventListener("change", play);
    document.addEventListener("visibilitychange", play);
    return () => {
      stop();
      reduced.removeEventListener("change", play);
      document.removeEventListener("visibilitychange", play);
    };
  }, [clip, previewSpeed, walk, visualState]);

  return (
    <img
      ref={ref}
      src={clip.frames[0]}
      className={["pet-art", className].filter(Boolean).join(" ")}
      data-strip={Boolean(clip.animation)}
      data-pose={clip.state}
      draggable={false}
      alt={name}
      style={{ opacity }}
      onError={() => setClip(idle)}
    />
  );
}
