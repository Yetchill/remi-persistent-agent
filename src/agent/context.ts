import type { PetState } from "../pet/petState";
import type { LlmMessage } from "../providers/types";
import type { AgentEvent } from "./events";
import type { HeartbeatContextSignals } from "./heartbeat";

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

const ACTION_CONTRACT = `Available actions:
- {"type":"speak","text":"short natural response"}
- {"type":"remember","content":"one durable fact or useful event","sourceType":"user_explicit|agent_inferred"}
- {"type":"wander"} / {"type":"sleep"} / {"type":"wake"}
- {"type":"set_activity","activity":"idle|wandering|sleeping|talking|thinking"}
- {"type":"set_goal","goal":"short goal"}
- {"type":"set_mood","mood":"neutral|happy|sleepy|curious|sad"}
- {"type":"skill_call","skillId":"registered.skill","input":{}}
- {"type":"noop"}
Use skill_call whenever a request needs reliable time or date arithmetic, memory or relationship lookup, notes, reminders, todos, agenda, companion status, or diagnostics. After receiving a Skill observation, use it instead of guessing. Never claim a local write succeeded unless its observation says ok.
When calling Skills, that Agent step must contain only skill_call actions. Wait for the Skill observation before producing speak or any other final action.
Use remember only for stable preferences/facts, meaningful time-bound events, or shared relationship facts. Never remember greetings or routine small talk.
Use user_explicit only when the user directly stated the content; otherwise use agent_inferred.
Respond only with {"intent":"short_label","actions":[...]}. Do not use markdown or reveal chain-of-thought.
For every user message, normally include one short, natural speak action.`;

export function buildContext(
  event: AgentEvent,
  recentConversation: ConversationMessage[],
  sources: ContextSources,
): LlmMessage[] {
  const recent = recentConversation.slice(-12).map<LlmMessage>((message) => ({
    role: message.role,
    content: message.content,
  }));
  const systemSections = [
    `[SOUL]\n${sources.soul}`,
    `[SOUL VERSION]\n${sources.soulVersion ?? 1}`,
    `[AGENT IDENTITY]\nThe persistent Agent identity is defined by SOUL. The Agent is Remi; the backend model is only a replaceable reasoning engine.`,
    `[RUNTIME BACKEND]\nProvider = ${sources.runtimeMetadata?.activeProviderName ?? "Not configured"}\nModel = ${sources.runtimeMetadata?.activeModelDisplayName ?? "Not configured"}\nModel ID = ${sources.runtimeMetadata?.activeModelId ?? "Not configured"}`,
    `[CURRENT STATE]\n${JSON.stringify(sources.petState)}`,
    `[CURRENT EVENT]\n${event.type}: ${JSON.stringify(event.payload ?? {})}`,
    `[TURN BOUNDARY]\nAct only on CURRENT EVENT. Recent conversation is context, not a queue of unfinished work. Never execute an earlier request unless the current user message explicitly asks to resume it.`,
    `[MEMORY POLICY]\nevolving-memory-v1; retrieve active memories only; remember actions become candidates and never bypass lifecycle validation. Provenance is an authority boundary: heartbeat, reflection, and agent_inferred memories are unconfirmed hypotheses, never user-explicit facts. Interpret relative dates in a memory against its observedAt timestamp, not the current date.`,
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
    `[AVAILABLE ACTIONS + OUTPUT CONTRACT]\n${ACTION_CONTRACT}`,
  );
  if (event.type === "AGENT_HEARTBEAT") {
    if (sources.heartbeatSignals) {
      systemSections.push(
        `[HEARTBEAT SIGNALS]\n${JSON.stringify(sources.heartbeatSignals)}`,
      );
    }
    systemSections.push(
      `[HEARTBEAT POLICY]\nYou may first call one or more SAFE_READ Skills. After observations, choose exactly one final high-level action: noop, wander, sleep, wake, or one brief speak. NOOP is a healthy default whenever there is no timely, grounded reason to interrupt. Speak only when the message adds a small, context-specific benefit. Keep it to one natural sentence (ideally under 40 Chinese characters or 80 total characters), vary the opening and rhythm from recent proactive messages, and never sound like customer support. Use local time, time-of-day, time since interaction, mood, energy, activity, current goal, recent proactive history, and pending-reminder summary only as grounded signals; do not mention every signal. Pending reminders are context only: never impersonate the deterministic reminder scheduler or claim an item is due unless a SAFE_READ observation proves it. Never assume what the user is doing, never claim to see the screen or other computer activity, and never turn absence into a fabricated story. Do not mechanically announce monitoring state. Never write memory, invoke write Skills, or invent user facts.`,
    );
    if (
      event.payload &&
      typeof event.payload === "object" &&
      "gateMode" in event.payload &&
      event.payload.gateMode === "force_speak"
    ) {
      systemSections.push(
        `[FORCE HEARTBEAT SPEAK E2E]\nThis is an end-to-end proactive speech verification run. Generate exactly one short, natural proactive message consistent with Remi's persona. After any SAFE_READ observations, choose exactly one brief, harmless speak action as the final action. Do not choose noop, wander, sleep, or wake for this debug run.`,
      );
    }
  }

  return [{ role: "system", content: systemSections.join("\n\n") }, ...recent];
}
