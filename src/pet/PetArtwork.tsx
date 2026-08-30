import { useEffect, useMemo, useRef, useState } from "react";
import {
  framesForVisualState,
  usePetAnimationFrame,
  type PetVisualState,
} from "./animation";
import type { MotionDirection } from "./motion";
import type { ResolvedPetPack } from "./packs";

type PetArtworkProps = {
  name: string;
  opacity: number;
  visualState?: PetVisualState;
  className?: string;
  pack?: ResolvedPetPack;
  movementDirection?: MotionDirection;
};

export type FrameDecoder = (source: string) => Promise<boolean>;

async function decodeFrame(source: string) {
  const image = new Image();
  image.src = source;
  try {
    await image.decode();
    return true;
  } catch {
    return false;
  }
}

/** Keeps only tiny state-family metadata; decoded Image objects are never retained. */
export class StateFramePreloader {
  private readonly readyFamilies = new Map<string, true>();
  private readonly inFlight = new Map<string, Promise<boolean>>();

  constructor(
    private readonly maxReadyFamilies = 2,
    private readonly decoder: FrameDecoder = decodeFrame,
  ) {}

  preload(familyKey: string, sources: readonly string[]) {
    if (this.readyFamilies.has(familyKey)) {
      this.touch(familyKey);
      return Promise.resolve(true);
    }
    const existing = this.inFlight.get(familyKey);
    if (existing) return existing;
    const uniqueSources = [...new Set(sources.filter(Boolean))];
    const pending = Promise.all(
      uniqueSources.map((source) => this.decoder(source)),
    )
      .then((results) => {
        const ready = uniqueSources.length > 0 && results.every(Boolean);
        if (ready) {
          this.readyFamilies.set(familyKey, true);
          this.trim();
        }
        return ready;
      })
      .finally(() => this.inFlight.delete(familyKey));
    this.inFlight.set(familyKey, pending);
    return pending;
  }

  has(familyKey: string) {
    return this.readyFamilies.has(familyKey);
  }

  readyFamilyKeys() {
    return [...this.readyFamilies.keys()];
  }

  private touch(familyKey: string) {
    this.readyFamilies.delete(familyKey);
    this.readyFamilies.set(familyKey, true);
  }

  private trim() {
    while (this.readyFamilies.size > Math.max(1, this.maxReadyFamilies)) {
      const oldest = this.readyFamilies.keys().next().value;
      if (oldest === undefined) return;
      this.readyFamilies.delete(oldest);
    }
  }
}

const STATE_FRAME_PRELOADER = new StateFramePreloader();

export function preloadAnimationFrames(
  sources: readonly string[],
  familyKey = sources.join("|"),
) {
  return STATE_FRAME_PRELOADER.preload(familyKey, sources);
}

export function PetArtwork({
  name,
  opacity,
  visualState = "idle",
  className,
  pack,
  movementDirection = "none",
}: PetArtworkProps) {
  const [packFailed, setPackFailed] = useState(false);
  const effectiveState = packFailed ? "idle" : visualState;
  const effectivePack = packFailed ? undefined : pack;
  const frame = usePetAnimationFrame(effectiveState, effectivePack);
  const targetFrames = framesForVisualState(effectiveState, effectivePack);
  const familyKey = useMemo(
    () =>
      `${effectivePack?.id ?? "builtin"}:${effectiveState}:${targetFrames.join("|")}`,
    [effectivePack, effectiveState, targetFrames],
  );
  const [readyFamilyKey, setReadyFamilyKey] = useState<string>();
  const [displayedFrame, setDisplayedFrame] = useState(frame);
  const lastValidFrameRef = useRef(frame);

  useEffect(() => setPackFailed(false), [pack]);

  useEffect(() => {
    let disposed = false;
    void preloadAnimationFrames(targetFrames, familyKey).then((loaded) => {
      if (disposed) return;
      if (!loaded && effectivePack) {
        setPackFailed(true);
        return;
      }
      if (loaded) setReadyFamilyKey(familyKey);
    });
    return () => {
      disposed = true;
    };
  }, [effectivePack, familyKey, targetFrames]);

  useEffect(() => {
    if (readyFamilyKey === familyKey && frame) setDisplayedFrame(frame);
  }, [familyKey, frame, readyFamilyKey]);

  return (
    <img
      src={displayedFrame || frame}
      className={className}
      data-direction={movementDirection}
      draggable={false}
      alt={`${name} desktop pet`}
      style={{ opacity }}
      onLoad={() => {
        lastValidFrameRef.current = displayedFrame || frame;
      }}
      onError={() => {
        if (pack) {
          setPackFailed(true);
        } else if (lastValidFrameRef.current) {
          setDisplayedFrame(lastValidFrameRef.current);
        }
      }}
    />
  );
}
