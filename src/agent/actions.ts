import { hasToolMarkup, isProtocolText, readSkillMarkup } from "./protocol";
import type { PetActivity, PetMood } from "../pet/petState";

export type AgentAction =
  | { type: "speak"; text: string }
  | {
      type: "remember";
      content: string;
      sourceType?: "user_explicit" | "agent_inferred";
    }
  | { type: "wander" }
  | { type: "sleep" }
  | { type: "wake" }
  | { type: "set_activity"; activity: PetActivity }
  | { type: "set_goal"; goal: string }
  | { type: "set_mood"; mood: PetMood }
  | { type: "skill_call"; skillId: string; input: Record<string, unknown> }
  | { type: "noop" };

// Only a tool step can consume SkillCall. The final executor accepts FinalAction.
export type SkillCall = Extract<AgentAction, { type: "skill_call" }>;
export type FinalAction = Exclude<AgentAction, SkillCall>;

export type AgentActionEnvelope = {
  intent?: string;
  actions: AgentAction[];
};

export type AgentResponseParseStage =
  | "skill_markup"
  | "strict_json"
  | "fenced_json"
  | "extracted_json"
  | "safe_text_fallback";

export type ParsedAgentResponse = {
  envelope: AgentActionEnvelope;
  stage: AgentResponseParseStage;
  fallbackUsed: boolean;
  parseError?: string;
  /** Distinguish a broken envelope from a usable plain-text reply. */
  malformed?: boolean;
};

export class AgentResponseValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentResponseValidationError";
  }
}

/** An unrecognized format may be corrected once. Disallowed actions are rejected outright. */
export class AgentResponseFormatError extends AgentResponseValidationError {}

const MOODS: PetMood[] = ["neutral", "happy", "sleepy", "curious", "sad"];
const ACTIVITIES: PetActivity[] = [
  "idle",
  "wandering",
  "sleeping",
  "talking",
  "thinking",
];
const MALFORMED_RESPONSE_TEXT = "我刚才没有组织好回答，可以再问我一次吗？";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredText(value: unknown, limit: number) {
  if (typeof value !== "string" || !value.trim()) {
    throw new AgentResponseValidationError(
      "An action is missing required text",
    );
  }
  return value.trim().slice(0, limit);
}

function validateAction(value: unknown): AgentAction {
  if (!isRecord(value))
    throw new AgentResponseValidationError("Invalid action object");
  const { type } = value;
  switch (type) {
    case "noop":
    case "wander":
    case "sleep":
    case "wake":
      return { type };
    case "skill_call": {
      const skillId = requiredText(value.skillId, 120);
      if (
        !isRecord(value.input) ||
        JSON.stringify(value.input).length > 20_000
      ) {
        throw new AgentResponseValidationError(
          "Skill input must be a bounded object",
        );
      }
      return { type, skillId, input: value.input };
    }
    case "speak": {
      const text = requiredText(value.text, 4_000);
      if (isProtocolText(text))
        throw new AgentResponseFormatError("Tool markup cannot be spoken");
      return { type, text };
    }
    case "remember": {
      const { sourceType } = value;
      return {
        type,
        content: requiredText(value.content, 2_000),
        sourceType:
          sourceType === "user_explicit" || sourceType === "agent_inferred"
            ? sourceType
            : undefined,
      };
    }
    case "set_goal":
      return { type, goal: requiredText(value.goal, 500) };
    case "set_activity":
      if (ACTIVITIES.includes(value.activity as PetActivity))
        return { type, activity: value.activity as PetActivity };
      break;
    case "set_mood":
      if (MOODS.includes(value.mood as PetMood))
        return { type, mood: value.mood as PetMood };
      break;
  }
  throw new AgentResponseValidationError("Unsupported action or state");
}

function validateEnvelope(value: unknown): AgentActionEnvelope {
  if (!isRecord(value) || !("actions" in value || "type" in value)) {
    throw new AgentResponseFormatError(
      "LLM output must contain an actions array",
    );
  }
  // Some providers omit the envelope when there is a single action.
  const actions = "actions" in value ? value.actions : [value];
  if (!Array.isArray(actions) || actions.length === 0) {
    throw new AgentResponseValidationError(
      "LLM output must contain at least one action",
    );
  }
  return {
    intent:
      typeof value.intent === "string" ? value.intent.slice(0, 80) : undefined,
    actions: actions.map(validateAction),
  };
}

function fencedJson(raw: string) {
  return raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
}

function firstJsonObject(raw: string) {
  const start = raw.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < raw.length; index += 1) {
    const character = raw[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return raw.slice(start, index + 1);
    }
  }
  return undefined;
}

function parseJson(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    // Parser errors can include private response text. Only trace the format.
    return undefined;
  }
}

/** Validate a complete response before any action can have a side effect. */
export function parseAgentResponse(raw: string): ParsedAgentResponse {
  const trimmed = raw.trim();
  const json = parseJson(trimmed);
  if (json !== undefined) {
    return {
      envelope: validateEnvelope(json),
      stage: "strict_json",
      fallbackUsed: false,
    };
  }

  const markup = readSkillMarkup(trimmed);
  if (markup) {
    return {
      envelope: validateEnvelope(markup),
      stage: "skill_markup",
      fallbackUsed: false,
    };
  }
  // Never extract or execute a JSON fragment from a malformed tool wrapper.
  if (hasToolMarkup(trimmed))
    throw new AgentResponseFormatError("Invalid tool markup");

  const fenced = fencedJson(trimmed);
  const wrapped = parseJson(fenced);
  if (wrapped !== undefined) {
    return {
      envelope: validateEnvelope(wrapped),
      stage: "fenced_json",
      fallbackUsed: false,
    };
  }
  const embedded = parseJson(
    firstJsonObject(fenced ? trimmed.replace(fenced, "") : trimmed),
  );
  if (embedded !== undefined) {
    return {
      envelope: validateEnvelope(embedded),
      stage: "extracted_json",
      fallbackUsed: false,
    };
  }

  const malformed =
    !trimmed ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("[{") ||
    trimmed.includes("```") ||
    isProtocolText(trimmed);
  return {
    envelope: {
      intent: "safe_text_fallback",
      actions: [
        {
          type: "speak",
          text: malformed ? MALFORMED_RESPONSE_TEXT : trimmed.slice(0, 4_000),
        },
      ],
    },
    malformed,
    stage: "safe_text_fallback",
    fallbackUsed: true,
    parseError: malformed ? "malformed_response" : "plain_text_response",
  };
}
