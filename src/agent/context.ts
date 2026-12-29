import type { PetState } from "../pet/petState";
import type { LlmMessage } from "../providers/types";
import { userTextFromEvent, type AgentEvent } from "./events";
import { heartbeatGateMode, type HeartbeatContextSignals } from "./heartbeat";

import actions from "./prompts/actions.txt?raw";
import chat from "./prompts/chat.txt?raw";
import heartbeat from "./prompts/heartbeat.txt?raw";

export const HISTORY_LIMIT = 12;

export type ConversationMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
};

export type ContextSources = {
  soul: string;
  soulVersion?: number;
  petState: PetState;
  relevantMemories?: string[];
  relevantMemoryIds?: string[];
  availableSkills?: string[];
  relationshipSummary?: string;
  runtimeMetadata?: RuntimeMetadata;
  heartbeatSignals?: HeartbeatContextSignals;
};

export type RuntimeMetadata = {
  activeProviderName?: string;
  activeModelDisplayName?: string;
  activeModelId?: string;
};

/** Build one stable prompt per turn. Local SOUL content is editable independently
 * of the shared action format and the separate chat and heartbeat rules. */
export function buildContext(
  event: AgentEvent,
  recentConversation: ConversationMessage[],
  sources: ContextSources,
): LlmMessage[] {
  // The runtime persists the current message before the model call. Other callers
  // may supply an earlier snapshot. In either case include the user text once.
  const text = userTextFromEvent(event);
  const last = recentConversation.at(-1);
  const appendUser = text && (last?.role !== "user" || last.content !== text);
  const recent = recentConversation
    .slice(appendUser ? 1 - HISTORY_LIMIT : -HISTORY_LIMIT)
    .map<LlmMessage>(({ role, content }) => ({ role, content }));
  if (appendUser) recent.push({ role: "user", content: text });
  const { mood, activity, currentGoal } = sources.petState;
  const backend = sources.runtimeMetadata;
  const systemSections = [
    `[SOUL]\n${sources.soul}`,
    `[SOUL VERSION]\n${sources.soulVersion ?? 1}`,
    `[AGENT IDENTITY]\nFollow SOUL as your identity across model changes.`,
    `[RUNTIME BACKEND]
Provider = ${backend?.activeProviderName ?? "Not configured"}
Model = ${backend?.activeModelDisplayName ?? "Not configured"}
Model ID = ${backend?.activeModelId ?? "Not configured"}`,
    `[CURRENT STATE]\n${JSON.stringify({ mood, activity, currentGoal })}`,
    `[CURRENT EVENT]\n${event.type}`,
    `[TURN BOUNDARY]\nAct only on the current event. Execute older requests only if the latest user message explicitly asks to resume them.`,
    `[MEMORY POLICY]\nHeartbeat, reflection and agent_inferred memories are unconfirmed. Interpret relative dates in a memory against its observedAt timestamp, not the current date.`,
  ];
  if (sources.relevantMemories?.length) {
    systemSections.push(
      `[RELEVANT MEMORIES]\n${sources.relevantMemories.join("\n")}`,
    );
  }
  if (sources.relationshipSummary) {
    systemSections.push(
      `[RELATIONSHIP SUMMARY]\n${sources.relationshipSummary}`,
    );
  }
  if (sources.availableSkills?.length) {
    systemSections.push(
      `[SKILL REGISTRY]\n${sources.availableSkills.join("\n")}`,
    );
  }
  systemSections.push(
    `[AVAILABLE ACTIONS + OUTPUT CONTRACT]\n${actions.trim()}`,
  );
  if (event.type === "AGENT_HEARTBEAT") {
    if (sources.heartbeatSignals) {
      systemSections.push(
        `[HEARTBEAT SIGNALS]\n${JSON.stringify(sources.heartbeatSignals)}`,
      );
    }
    systemSections.push(`[HEARTBEAT POLICY]\n${heartbeat.trim()}`);
    if (heartbeatGateMode(event) === "force_speak") {
      systemSections.push(
        `[FORCE HEARTBEAT SPEAK E2E]\nThis is an end-to-end proactive speech verification run. Generate exactly one short, natural proactive message consistent with Remi's persona. After any SAFE_READ observations, choose exactly one brief, harmless speak action as the final action. Do not choose noop, wander, sleep, or wake for this debug run.`,
      );
    }
  } else {
    systemSections.push(`[CHAT POLICY]\n${chat.trim()}`);
  }

  return [{ role: "system", content: systemSections.join("\n\n") }, ...recent];
}
