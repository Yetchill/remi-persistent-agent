import type { PetActivity } from "../api/petState";
import type { PetVisualState } from "./assets";
export type { PetVisualState } from "./assets";

export const POSE_LABELS: Record<PetVisualState, string> = {
  idle: "待机",
  wave: "挥手",
  happy: "开心",
  curious: "好奇",
  talk: "说话",
  think: "思考",
  reading: "读书",
  stretch: "伸懒腰",
  doze: "打盹",
  sleep: "睡觉",
  walk: "散步",
};

// Legacy PNG packs supply frame sequences but no durations.
export const PACK_FRAME_MS: Record<Exclude<PetVisualState, "walk">, number> = {
  idle: 520,
  talk: 260,
  think: 620,
  sleep: 1000,
  curious: 620,
  wave: 260,
  stretch: 520,
  happy: 360,
  reading: 700,
  doze: 900,
};

const ACTIVITIES: Record<PetActivity, PetVisualState> = {
  sleeping: "sleep",
  thinking: "think",
  talking: "talk",
  wandering: "walk",
  idle: "idle",
};

export function visualStateForActivity(activity: PetActivity): PetVisualState {
  return ACTIVITIES[activity] ?? "idle";
}

export function estimateTalkDuration(text: string) {
  return Math.min(5000, Math.max(1200, 1100 + text.trim().length * 45));
}
