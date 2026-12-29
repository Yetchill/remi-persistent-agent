/**
 * One turn can take several model steps. A step either requests local tools
 * or returns final actions. Only the final actions leave this module.
 */
import type { LlmMessage, LlmProvider } from "../providers/types";
import type { SkillCaller, SkillRegistry } from "../skills/registry";
import {
  AgentResponseFormatError,
  parseAgentResponse,
  type ParsedAgentResponse,
  type FinalAction,
  type SkillCall,
} from "./actions";
import {
  buildContext,
  type ContextSources,
  type ConversationMessage,
} from "./context";
import {
  limitedJson,
  userTextFromEvent,
  type TurnEvent,
  type TurnTrace,
} from "./events";
import type { HeartbeatTurn } from "./heartbeatTurn";

const MAX_STEPS = 5;
const FORMAT_RETRY =
  '[FORMAT CORRECTION] Return only {"actions":[{"type":"speak","text":"your answer"}]} or a JSON skill_call action with skillId and input. Never use XML. Use observations already received and do not repeat completed operations.';
const FORCE_SPEAK_RETRY =
  "[FORCE SPEAK CONTRACT VIOLATION]\nReturn strict JSON with exactly one brief, harmless speak action. NOOP and all other final actions are not allowed for this verification run.";

type Turn = {
  event: TurnEvent;
  history: ConversationMessage[];
  sources: ContextSources;
  provider: LlmProvider;
  skills: SkillRegistry;
  trace: TurnTrace;
  heartbeat?: HeartbeatTurn;
};

export async function runModelLoop(
  turn: Turn,
): Promise<FinalAction[] | undefined> {
  const { event, history, sources, provider, skills, trace, heartbeat } = turn;
  const caller = event.type === "AGENT_HEARTBEAT" ? "heartbeat" : "user";
  const messages = buildContext(event, history, {
    ...sources,
    availableSkills: skills.describe(caller),
  });
  const metadata = {
    provider: sources.runtimeMetadata?.activeProviderName,
    model: sources.runtimeMetadata?.activeModelId,
    soulVersion: sources.soulVersion ?? 1,
    memoryPolicyVersion: "evolving-memory-v1",
    retrievedMemoryIds: sources.relevantMemoryIds,
    injectedMemoryCount: sources.relevantMemoryIds?.length ?? 0,
  };
  let previousCall: string | undefined;
  let retriedFormat = false;

  for (let step = 1; step <= MAX_STEPS; step++) {
    await trace.heartbeat("llm", { called: true, step });
    const { content } = await provider.complete({
      eventId: event.id,
      eventType: event.type,
      messages: [...messages],
      traceMetadata: { ...metadata, agentStep: step },
    });
    const canRetry = !heartbeat && !retriedFormat && step < MAX_STEPS;
    const parsed = await parseStep(turn, content, step, canRetry);
    if (!parsed) {
      retriedFormat = true;
      messages.push({ role: "user", content: FORMAT_RETRY });
      continue;
    }

    const calls = parsed.envelope.actions.filter(
      (action) => action.type === "skill_call",
    );
    let final = parsed.envelope.actions.filter(
      (action) => action.type !== "skill_call",
    );
    if (heartbeat && !calls.length) {
      const selected = await heartbeat.select(
        final,
        !!parsed.malformed,
        step,
        step === MAX_STEPS,
      );
      if (selected === "retry") {
        messages.push(
          { role: "assistant", content },
          { role: "user", content: FORCE_SPEAK_RETRY },
        );
        continue;
      }
      final = [selected];
    }
    await trace.heartbeat("decision", {
      parseStage: parsed.stage,
      fallbackUsed: parsed.fallbackUsed,
      step,
      actionTypes: (calls.length ? parsed.envelope.actions : final).map(
        (action) => action.type,
      ),
    });
    await trace.heartbeat("validation", { result: "ok", step });
    if (!calls.length) return final;

    if (final.length)
      messages.push(await deferReply(final, trace, step, caller));
    for (const call of calls) {
      const signature = `${call.skillId}:${stableJson(call.input)}`;
      const observation = await runSkill(
        turn,
        call,
        caller,
        step,
        signature === previousCall,
      );
      previousCall = signature;
      messages.push(
        { role: "assistant", content: JSON.stringify(call) },
        { role: "user", content: `[SKILL OBSERVATION]\n${observation}` },
      );
    }
  }
  await trace.action(
    "agent_step_limit",
    { maxSteps: MAX_STEPS, caller },
    "Agent step limit reached",
  );
  return undefined;
}

// Only a format error may request a correction. Never retry an invalid
// action or a failed provider request as though it were a parsing issue.
async function parseStep(
  { trace, heartbeat, sources }: Turn,
  content: string,
  step: number,
  canRetry: boolean,
): Promise<ParsedAgentResponse | undefined> {
  try {
    const parsed = parseAgentResponse(content);
    if (parsed.malformed && !heartbeat)
      throw new AgentResponseFormatError("Malformed model output");
    if (parsed.fallbackUsed) {
      await trace.action(
        "response_parse_fallback",
        {
          parseStage: parsed.stage,
          agentStep: step,
          modelId: sources.runtimeMetadata?.activeModelId,
        },
        parsed.parseError,
      );
    }
    return parsed;
  } catch (error) {
    if (!canRetry || !(error instanceof AgentResponseFormatError)) throw error;
    await trace.action(
      "response_format_retry",
      { agentStep: step },
      error.message,
    );
    return undefined;
  }
}

// A reply in the same step as a tool request cannot know its result yet.
async function deferReply(
  actions: FinalAction[],
  trace: TurnTrace,
  step: number,
  caller: SkillCaller,
): Promise<LlmMessage> {
  const reason =
    "Final actions mixed with Skill calls were deferred until after observations";
  await trace.action(
    "skill_step_normalized",
    {
      deferredActionTypes: actions.map((action) => action.type),
      agentStep: step,
      caller,
    },
    reason,
  );
  return {
    role: "user",
    content: `[SKILL STEP NORMALIZED]\n${reason}. Produce the final response only after using the observations below.`,
  };
}

async function runSkill(
  { event, skills, trace }: Turn,
  call: SkillCall,
  caller: SkillCaller,
  step: number,
  repeated: boolean,
) {
  const startedAt = Date.now();
  const result = repeated
    ? { ok: false as const, error: "Repeated identical Skill call blocked" }
    : await skills.execute(call.skillId, call.input, {
        eventId: event.id,
        caller,
        agentStep: step,
        userText: userTextFromEvent(event),
      });
  await trace.action(
    "skill:" + call.skillId,
    { durationMs: Date.now() - startedAt, agentStep: step, caller },
    result.ok ? undefined : result.error,
    startedAt,
  );
  return limitedJson({ skillId: call.skillId, ...result });
}

// Object key order does not distinguish two otherwise identical tool calls.
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
