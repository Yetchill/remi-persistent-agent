import type { PetState } from "../pet/petState";
import type { AppSettings } from "../settings/settings";

const RECENT_USER_WINDOW_MS = 5 * 60_000;
const HOUR_MS = 60 * 60_000;
const HEARTBEAT_JITTER_MIN = 0.75;
const HEARTBEAT_JITTER_RANGE = 0.5;
const MAX_PROACTIVE_MESSAGE_LENGTH = 80;

export type HeartbeatPolicyDecision = {
  allowed: boolean;
  reason: string;
};

export type HeartbeatGateMode = "production" | "force_speak";

export type AgentHeartbeatTrigger = {
  source: "scheduler" | "manual";
  gateMode: HeartbeatGateMode;
  scheduledAt?: number;
};

export type PendingReminderSignal = {
  dueAt?: number;
};

export type HeartbeatContextSignals = {
  localTime: {
    timestamp: number;
    formatted: string;
    timezone: string;
    timeOfDay:
      "early_morning" | "morning" | "afternoon" | "evening" | "late_night";
  };
  companion: {
    mood: PetState["mood"];
    energy: number;
    boredom: number;
    activity: PetState["activity"];
    currentGoal?: string;
  };
  interaction: {
    minutesSinceUserInteraction?: number;
    minutesSinceAgentInteraction?: number;
  };
  proactiveHistory: {
    messagesThisHour: number;
    recentMessages: string[];
  };
  pendingReminders: {
    count: number;
    overdueCount: number;
    dueSoonCount: number;
  };
};

export type ProactiveMessageAssessment = {
  allowed: boolean;
  reason:
    "content_ok" | "empty_message" | "message_too_long" | "near_duplicate";
};

export function canRunAgentHeartbeat(settings: AppSettings) {
  return settings.agentHeartbeat;
}

function timeOfDay(
  hour: number,
): HeartbeatContextSignals["localTime"]["timeOfDay"] {
  if (hour < 6) return "late_night";
  if (hour < 9) return "early_morning";
  if (hour < 12) return "morning";
  if (hour < 18) return "afternoon";
  if (hour < 23) return "evening";
  return "late_night";
}

function elapsedMinutes(now: number, timestamp?: number) {
  if (!timestamp || timestamp > now) return undefined;
  return Math.floor((now - timestamp) / 60_000);
}

export function buildHeartbeatContextSignals(
  state: PetState,
  proactiveSpeechTimestamps: number[],
  recentProactiveMessages: string[],
  pendingReminders: PendingReminderSignal[],
  now = Date.now(),
): HeartbeatContextSignals {
  const date = new Date(now);
  return {
    localTime: {
      timestamp: now,
      formatted: new Intl.DateTimeFormat(undefined, {
        dateStyle: "full",
        timeStyle: "short",
      }).format(date),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      timeOfDay: timeOfDay(date.getHours()),
    },
    companion: {
      mood: state.mood,
      energy: state.energy,
      boredom: state.boredom,
      activity: state.activity,
      currentGoal: state.currentGoal,
    },
    interaction: {
      minutesSinceUserInteraction: elapsedMinutes(
        now,
        state.lastUserInteractionAt,
      ),
      minutesSinceAgentInteraction: elapsedMinutes(
        now,
        state.lastAgentInteractionAt,
      ),
    },
    proactiveHistory: {
      messagesThisHour: proactiveSpeechTimestamps.filter(
        (timestamp) => timestamp <= now && now - timestamp < HOUR_MS,
      ).length,
      recentMessages: recentProactiveMessages
        .map((message) => message.trim())
        .filter(Boolean)
        .slice(-4),
    },
    pendingReminders: {
      count: pendingReminders.length,
      overdueCount: pendingReminders.filter(
        (reminder) => reminder.dueAt !== undefined && reminder.dueAt <= now,
      ).length,
      dueSoonCount: pendingReminders.filter(
        (reminder) =>
          reminder.dueAt !== undefined &&
          reminder.dueAt > now &&
          reminder.dueAt - now <= HOUR_MS,
      ).length,
    },
  };
}

function normalizedMessage(text: string) {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, "");
}

function bigrams(text: string) {
  const characters = Array.from(text);
  if (characters.length < 2) return new Set(characters);
  return new Set(
    characters
      .slice(0, -1)
      .map((value, index) => value + characters[index + 1]),
  );
}

function diceSimilarity(left: string, right: string) {
  const leftPairs = bigrams(left);
  const rightPairs = bigrams(right);
  if (!leftPairs.size && !rightPairs.size) return 1;
  let overlap = 0;
  for (const pair of leftPairs) if (rightPairs.has(pair)) overlap += 1;
  return (2 * overlap) / (leftPairs.size + rightPairs.size);
}

export function assessProactiveMessage(
  text: string,
  recentMessages: string[],
): ProactiveMessageAssessment {
  const trimmed = text.trim();
  if (!trimmed) return { allowed: false, reason: "empty_message" };
  if (Array.from(trimmed).length > MAX_PROACTIVE_MESSAGE_LENGTH) {
    return { allowed: false, reason: "message_too_long" };
  }
  const normalized = normalizedMessage(trimmed);
  const duplicate = recentMessages.some((recent) => {
    const normalizedRecent = normalizedMessage(recent);
    return (
      normalized === normalizedRecent ||
      (normalized.length >= 8 &&
        normalizedRecent.length >= 8 &&
        diceSimilarity(normalized, normalizedRecent) >= 0.82)
    );
  });
  return duplicate
    ? { allowed: false, reason: "near_duplicate" }
    : { allowed: true, reason: "content_ok" };
}

/**
 * Avoids a mechanical fixed cadence while keeping the user's configured
 * interval as the center of the scheduling window.
 */
export function nextAgentHeartbeatDelayMs(
  intervalSeconds: number,
  random = Math.random,
) {
  const baseMs = Math.max(30, intervalSeconds) * 1_000;
  const boundedRandom = Math.min(1, Math.max(0, random()));
  return Math.round(
    baseMs * (HEARTBEAT_JITTER_MIN + boundedRandom * HEARTBEAT_JITTER_RANGE),
  );
}

function minutesOfDay(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return undefined;
  }
  return hours * 60 + minutes;
}

export function isWithinQuietHours(settings: AppSettings, now: number) {
  if (!settings.quietHoursEnabled) return false;
  const start = minutesOfDay(settings.quietHoursStart);
  const end = minutesOfDay(settings.quietHoursEnd);
  if (start === undefined || end === undefined || start === end) return false;
  const date = new Date(now);
  const current = date.getHours() * 60 + date.getMinutes();
  return start < end
    ? current >= start && current < end
    : current >= start || current < end;
}

export function canSpeakProactively(
  settings: AppSettings,
  state: PetState,
  proactiveSpeechTimestamps: number[],
  now = Date.now(),
  gateMode: HeartbeatGateMode = "production",
): HeartbeatPolicyDecision {
  if (!settings.agentHeartbeat) {
    return { allowed: false, reason: "heartbeat_disabled" };
  }
  if (!settings.proactiveInteraction) {
    return { allowed: false, reason: "proactive_interaction_off" };
  }
  if (settings.doNotDisturb) {
    return { allowed: false, reason: "do_not_disturb" };
  }
  if (isWithinQuietHours(settings, now)) {
    return { allowed: false, reason: "quiet_hours" };
  }
  if (state.activity === "sleeping") {
    return { allowed: false, reason: "agent_sleeping" };
  }
  if (
    gateMode === "production" &&
    state.lastUserInteractionAt &&
    now - state.lastUserInteractionAt < RECENT_USER_WINDOW_MS
  ) {
    return { allowed: false, reason: "recent_user_interaction" };
  }
  if (state.activity === "talking" || state.activity === "thinking") {
    return { allowed: false, reason: "agent_busy" };
  }
  const recent = proactiveSpeechTimestamps.filter(
    (timestamp) => now - timestamp < HOUR_MS,
  );
  if (
    gateMode === "production" &&
    recent.length >= settings.maxProactiveMessagesPerHour
  ) {
    return { allowed: false, reason: "hourly_limit" };
  }
  const last = recent.length ? Math.max(...recent) : undefined;
  const frequencyMultiplier = {
    low: 1.5,
    normal: 1,
    high: 0.6,
  }[settings.proactiveFrequency];
  if (
    gateMode === "production" &&
    last &&
    now - last <
      settings.proactiveCooldownMinutes * frequencyMultiplier * 60_000
  ) {
    return { allowed: false, reason: "cooldown" };
  }
  return { allowed: true, reason: "policy_allows" };
}
