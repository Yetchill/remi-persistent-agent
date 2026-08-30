import { invoke } from "@tauri-apps/api/core";
import type { PetState } from "../pet/petState";

export type PetSize = "small" | "medium" | "large";
export type MovementSpeed = "slow" | "normal" | "fast";
export type ProactiveFrequency = "low" | "normal" | "high";

export type AppSettings = {
  petName: string;
  petSize: PetSize;
  autoWander: boolean;
  wanderIntervalSeconds: number;
  movementSpeed: MovementSpeed;
  proactiveInteraction: boolean;
  proactiveFrequency: ProactiveFrequency;
  agentHeartbeat: boolean;
  agentHeartbeatIntervalSeconds: number;
  heartbeatDevMode: boolean;
  proactiveCooldownMinutes: number;
  maxProactiveMessagesPerHour: number;
  doNotDisturb: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
};

export type RuntimeOverview = {
  petState: PetState;
  memoryCount: number;
  semanticCount: number;
  episodicCount: number;
  relationshipCount: number;
  traceCount: number;
  lastProactiveAction?: {
    actionType: string;
    timestamp: number;
    payloadJson?: string;
    success: boolean;
    reason?: string;
  };
  recentSkillCalls: Array<{
    actionType: string;
    timestamp: number;
    payloadJson?: string;
    success: boolean;
    reason?: string;
  }>;
  recentFailures: Array<{
    actionType: string;
    timestamp: number;
    payloadJson?: string;
    success: boolean;
    reason?: string;
  }>;
};

export type HeartbeatDiagnostics = {
  enabled: boolean;
  schedulerRunning: boolean;
  schedulerStartedAt?: number;
  nextHeartbeatAt?: number;
  lastTickAt?: number;
  lastResult?: string;
  lastBlockReason?: string;
  lastAgentDecision?: string;
  lastProactiveMessage?: string;
  cooldownRemainingMs: number;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  doNotDisturb: boolean;
  proactiveMessagesThisHour: number;
  lastProviderError?: string;
  lastBubbleEmittedAt?: number;
  lastBubbleReceivedAt?: number;
  lastRuntimeError?: string;
  inFlight: boolean;
  devMode: boolean;
  proactiveInteractionEnabled: boolean;
  lastGateMode?: "production" | "force_speak";
  lastGateAllowed?: boolean;
  lastTriggerSource?: "scheduler" | "manual";
  recentInteractionRemainingMs: number;
  lastProviderRequestAt?: number;
  lastProviderResponseAt?: number;
  lastProviderHttpStatus?: number;
  lastBubbleRenderedAt?: number;
  lastBubbleVisible?: boolean;
  lastBubbleSuppressedAt?: number;
  gateStatus: "N/A" | "PASS" | "BLOCKED";
  providerStatus: "NOT_CALLED" | "SUCCESS" | "ERROR";
  decisionStatus: "N/A" | "SPEAK" | "NOOP";
  bubbleStatus:
    "NOT_EMITTED" | "EMITTED" | "RECEIVED" | "RENDERED" | "SUPPRESSED";
};

export const DEFAULT_SETTINGS: AppSettings = {
  petName: "Remi",
  petSize: "large",
  autoWander: true,
  wanderIntervalSeconds: 30,
  movementSpeed: "normal",
  proactiveInteraction: true,
  proactiveFrequency: "normal",
  agentHeartbeat: true,
  agentHeartbeatIntervalSeconds: 600,
  heartbeatDevMode: false,
  proactiveCooldownMinutes: 30,
  maxProactiveMessagesPerHour: 2,
  doNotDisturb: false,
  quietHoursEnabled: false,
  quietHoursStart: "23:00",
  quietHoursEnd: "08:00",
};

export function getAppSettings() {
  return invoke<AppSettings>("get_app_settings");
}

export function updateAppSettings(settings: AppSettings) {
  return invoke<AppSettings>("update_app_settings", { settings });
}

export function getRuntimeOverview() {
  return invoke<RuntimeOverview>("get_runtime_overview");
}

export function getHeartbeatDiagnostics() {
  return invoke<HeartbeatDiagnostics>("get_heartbeat_diagnostics");
}

export function reportHeartbeatStage(update: {
  stage: string;
  eventId?: string;
  timestamp?: number;
  result?: string;
  reason?: string;
  decision?: string;
  message?: string;
  error?: string;
  gateMode?: "production" | "force_speak";
  triggerSource?: "scheduler" | "manual";
  allowed?: boolean;
  visible?: boolean;
}) {
  return invoke<void>("report_heartbeat_stage", { update });
}

export function movementDuration(speed: MovementSpeed) {
  return { slow: 4_000, normal: 2_400, fast: 1_400 }[speed];
}
