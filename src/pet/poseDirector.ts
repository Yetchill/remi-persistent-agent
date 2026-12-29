import type { PetVisualState } from "./animation";

export type PoseIntent =
  "greet" | "study" | "rest" | "sleep" | "encourage" | "happy" | "none";

export type PoseScene = "reading" | "doze";
export type ShortEmote = "curious" | "wave" | "stretch" | "happy";

export const POSE_DURATIONS_MS = {
  wave: 4_000,
  happy: 4_000,
  stretch: 5_000,
  curious: 6_000,
  reading: 45_000,
  doze: 30_000,
} as const;

export const POSE_COOLDOWN_MS = 20_000;
export const IDLE_DELAY_MIN_MS = 45_000;
export const IDLE_DELAY_RANGE_MS = 75_000;

export type PoseDirectorState = {
  scene?: PoseScene;
  sceneUntil?: number;
  sceneCooldownUntil: number;
  emote?: ShortEmote;
  emoteUntil?: number;
  pendingInteractionEmote?: ShortEmote;
  emoteCooldowns: Partial<Record<ShortEmote, number>>;
  idleMicro?: ShortEmote;
  idleMicroUntil?: number;
  sleepRequested: boolean;
  nextIdleAt: number;
};

export type PoseSignals = {
  sleeping?: boolean;
  talking?: boolean;
  thinking?: boolean;
  walking?: boolean;
  dragging?: boolean;
  interactionOverrideScene?: boolean;
};

export type AppliedPoseIntent = {
  intent: PoseIntent;
  preferredPose?: PetVisualState;
  state: PoseDirectorState;
};

function boundedRandom(random: () => number) {
  return Math.min(1, Math.max(0, random()));
}

export function nextIdleDelayMs(random: () => number = Math.random) {
  return Math.round(
    IDLE_DELAY_MIN_MS + boundedRandom(random) * IDLE_DELAY_RANGE_MS,
  );
}

export function createPoseDirectorState(
  now = Date.now(),
  random: () => number = Math.random,
): PoseDirectorState {
  return {
    sceneCooldownUntil: 0,
    emoteCooldowns: {},
    sleepRequested: false,
    nextIdleAt: now + nextIdleDelayMs(random),
  };
}

const NORMALIZE_SPACE = /[\s，。！？、,.!?：:；;（）()「」『』“”‘’'"_-]+/gu;

function normalizedText(text: string) {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(NORMALIZE_SPACE, "");
}

function containsAny(text: string, terms: readonly string[]) {
  return terms.some((term) => text.includes(term));
}

export function detectPoseIntent(text: string): PoseIntent {
  const value = normalizedText(text);
  if (!value) return "none";
  if (containsAny(value, ["晚安", "goodnight", "去睡觉", "睡觉吧"])) {
    return "sleep";
  }
  if (
    containsAny(value, [
      "陪我读书",
      "陪我学习",
      "一起学习",
      "一起读书",
      "写作业",
      "studywithme",
      "readwithme",
      "dohomework",
    ])
  ) {
    return "study";
  }
  if (
    containsAny(value, [
      "休息一下",
      "休息一会",
      "歇一下",
      "歇一会",
      "困了",
      "好困",
      "sleepy",
      "drowsy",
      "takeabreak",
    ])
  ) {
    return "rest";
  }
  if (containsAny(value, ["加油", "鼓励我", "encourageme", "youcandoit"])) {
    return "encourage";
  }
  if (
    containsAny(value, ["谢谢", "感谢", "开心", "太好了", "thankyou", "thanks"])
  ) {
    return "happy";
  }
  if (
    containsAny(value, [
      "你好",
      "早安",
      "早上好",
      "hello",
      "goodmorning",
      "hiya",
    ]) ||
    value === "hi"
  ) {
    return "greet";
  }
  return "none";
}

function restPose(text: string): "stretch" | "doze" {
  const value = normalizedText(text);
  return containsAny(value, ["困了", "好困", "sleepy", "drowsy"])
    ? "doze"
    : "stretch";
}

function startEmote(
  state: PoseDirectorState,
  emote: ShortEmote,
  now: number,
): PoseDirectorState {
  const cooldownUntil = state.emoteCooldowns[emote] ?? 0;
  if (now < cooldownUntil) return state;
  return {
    ...state,
    emote,
    emoteUntil: now + POSE_DURATIONS_MS[emote],
    pendingInteractionEmote: emote,
    emoteCooldowns: {
      ...state.emoteCooldowns,
      [emote]: now + POSE_COOLDOWN_MS,
    },
    sleepRequested: false,
  };
}

export function applyPoseIntent(
  state: PoseDirectorState,
  text: string,
  now = Date.now(),
): AppliedPoseIntent {
  const intent = detectPoseIntent(text);
  const interrupted = {
    ...state,
    idleMicro: undefined,
    idleMicroUntil: undefined,
    pendingInteractionEmote: undefined,
  };
  if (intent === "none") return { intent, state: interrupted };
  if (intent === "sleep") {
    return {
      intent,
      preferredPose: "sleep",
      state: {
        ...interrupted,
        scene: undefined,
        sceneUntil: undefined,
        emote: undefined,
        emoteUntil: undefined,
        pendingInteractionEmote: undefined,
        sleepRequested: true,
      },
    };
  }
  const scene =
    intent === "study"
      ? "reading"
      : intent === "rest" && restPose(text) === "doze"
        ? "doze"
        : undefined;
  if (scene) {
    const sameSceneCooling =
      interrupted.scene === scene && now < interrupted.sceneCooldownUntil;
    return {
      intent,
      preferredPose: scene,
      state: sameSceneCooling
        ? { ...interrupted, sleepRequested: false }
        : {
            ...interrupted,
            scene,
            sceneUntil: now + POSE_DURATIONS_MS[scene],
            sceneCooldownUntil: now + POSE_COOLDOWN_MS,
            emote: undefined,
            emoteUntil: undefined,
            pendingInteractionEmote: undefined,
            sleepRequested: false,
          },
    };
  }
  const emote: ShortEmote =
    intent === "greet" ? "wave" : intent === "rest" ? "stretch" : "happy";
  const next = startEmote(interrupted, emote, now);
  return { intent, preferredPose: emote, state: next };
}

export function expirePoseDirectorState(
  state: PoseDirectorState,
  now = Date.now(),
): PoseDirectorState {
  let next = state;
  if (state.sceneUntil !== undefined && now >= state.sceneUntil) {
    next = {
      ...next,
      scene: undefined,
      sceneUntil: undefined,
    };
  }
  if (state.emoteUntil !== undefined && now >= state.emoteUntil) {
    next = {
      ...next,
      emote: undefined,
      emoteUntil: undefined,
    };
  }
  if (state.idleMicroUntil !== undefined && now >= state.idleMicroUntil) {
    next = { ...next, idleMicro: undefined, idleMicroUntil: undefined };
  }
  return next;
}

export function resolveDirectedPose(
  state: PoseDirectorState,
  signals: PoseSignals,
  now = Date.now(),
): PetVisualState {
  const active = expirePoseDirectorState(state, now);
  if (signals.sleeping || active.sleepRequested) return "sleep";
  if (active.scene && !signals.interactionOverrideScene && !active.emote) {
    return active.scene;
  }
  if (signals.talking) return "talk";
  if (signals.thinking) return "think";
  if (active.emote) return active.emote;
  if (signals.walking) return "walk";
  if (active.idleMicro) return active.idleMicro;
  return "idle";
}

export function isIdleBehaviorEligible(
  signals: PoseSignals & { scene?: PoseScene; shortEmote?: ShortEmote },
) {
  return !(
    signals.sleeping ||
    signals.talking ||
    signals.thinking ||
    signals.walking ||
    signals.dragging ||
    signals.scene ||
    signals.shortEmote
  );
}

export function selectIdleMicro(
  random: () => number = Math.random,
): ShortEmote {
  const value = boundedRandom(random);
  if (value < 0.62) return "curious";
  if (value < 0.82) return "stretch";
  if (value < 0.95) return "happy";
  return "wave";
}

export function advanceIdleBehavior(
  state: PoseDirectorState,
  signals: PoseSignals,
  now = Date.now(),
  random: () => number = Math.random,
): PoseDirectorState {
  const active = expirePoseDirectorState(state, now);
  if (now < active.nextIdleAt) return active;
  const eligible = isIdleBehaviorEligible({
    ...signals,
    scene: active.scene,
    shortEmote: active.emote,
  });
  if (!eligible || active.sleepRequested) {
    return { ...active, nextIdleAt: now + nextIdleDelayMs(random) };
  }
  const idleMicro = selectIdleMicro(random);
  return {
    ...active,
    idleMicro,
    idleMicroUntil: now + POSE_DURATIONS_MS[idleMicro],
    nextIdleAt: now + POSE_DURATIONS_MS[idleMicro] + nextIdleDelayMs(random),
  };
}

export function nextPoseWakeAt(state: PoseDirectorState) {
  return Math.min(
    state.nextIdleAt,
    state.sceneUntil ?? Number.POSITIVE_INFINITY,
    state.emoteUntil ?? Number.POSITIVE_INFINITY,
    state.idleMicroUntil ?? Number.POSITIVE_INFINITY,
  );
}

/** Starts the full visible dwell after think/talk without changing scene or cooldown clocks. */
export function resumePendingInteractionEmote(
  state: PoseDirectorState,
  now = Date.now(),
): PoseDirectorState {
  const emote = state.pendingInteractionEmote;
  if (!emote) return state;
  return {
    ...state,
    emote,
    emoteUntil: now + POSE_DURATIONS_MS[emote],
    pendingInteractionEmote: undefined,
  };
}
