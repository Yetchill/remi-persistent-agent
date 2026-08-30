import { invoke } from "@tauri-apps/api/core";
import { consolidateMemories, writeMemory } from "../memory/manager";
import type { MemoryWriteResult } from "../memory/types";
import { getRelationshipSummary, retrieveMemories } from "../memory/retrieval";
import { listTaskItems } from "../items/items";
import {
  getRecentWorkingMessages,
  persistWorkingMessage,
} from "../memory/working";
import {
  getPetState,
  updatePetState,
  type PetStatePatch,
} from "../pet/petState";
import { OpenAiCompatibleProvider } from "../providers/llm/openaiCompatible";
import { getProviderCatalog } from "../providers/config";
import type { LlmProvider } from "../providers/types";
import { getSoul } from "../soul/soul";
import { getAppSettings } from "../settings/settings";
import { reportHeartbeatStage } from "../settings/settings";
import type { AppSettings } from "../settings/settings";
import { createDesktopSkillRegistry } from "../skills/builtins";
import { SkillRegistry } from "../skills/registry";
import {
  AgentResponseValidationError,
  parseAgentResponse,
  type AgentAction,
} from "./actions";
import {
  buildContext,
  type ContextSources,
  type ConversationMessage,
} from "./context";
import { createEvent, type AgentEvent } from "./events";
import { requiresLlm } from "./policy";
import {
  assessProactiveMessage,
  buildHeartbeatContextSignals,
  canSpeakProactively,
  type AgentHeartbeatTrigger,
  type HeartbeatGateMode,
  type PendingReminderSignal,
} from "./heartbeat";

const HEARTBEAT_ACTIONS = new Set<AgentAction["type"]>([
  "noop",
  "wander",
  "sleep",
  "wake",
  "speak",
]);
const MAX_AGENT_STEPS = 5;
const USER_TURN_FALLBACK =
  "我刚才没有组织好回复。你可以再说一次，我会直接回答你。";
const DEFAULT_HEARTBEAT_TRIGGER: AgentHeartbeatTrigger = {
  source: "manual",
  gateMode: "production",
};

function heartbeatTrigger(event: AgentEvent): AgentHeartbeatTrigger {
  if (
    event.type === "AGENT_HEARTBEAT" &&
    event.payload &&
    typeof event.payload === "object"
  ) {
    const payload = event.payload as Partial<AgentHeartbeatTrigger>;
    return {
      source: payload.source === "scheduler" ? "scheduler" : "manual",
      gateMode:
        payload.gateMode === "force_speak" && import.meta.env.DEV
          ? "force_speak"
          : "production",
      scheduledAt:
        typeof payload.scheduledAt === "number"
          ? payload.scheduledAt
          : undefined,
    };
  }
  return DEFAULT_HEARTBEAT_TRIGGER;
}

function heartbeatGateMode(event: AgentEvent): HeartbeatGateMode {
  return heartbeatTrigger(event).gateMode;
}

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

function limitedJson(value: unknown, maxLength = 20_000) {
  const serialized = JSON.stringify(value);
  return serialized.length <= maxLength
    ? serialized
    : JSON.stringify({
        truncated: true,
        preview: serialized.slice(0, maxLength),
      });
}

function userTextFromEvent(event: AgentEvent) {
  if (
    event.type === "USER_MESSAGE" &&
    event.payload &&
    typeof event.payload === "object" &&
    "text" in event.payload
  ) {
    return String(event.payload.text).trim();
  }
  return undefined;
}

function validateActionsForEvent(event: AgentEvent, actions: AgentAction[]) {
  if (event.type !== "AGENT_HEARTBEAT") return;
  const skillCalls = actions.filter((action) => action.type === "skill_call");
  if (skillCalls.length) return;
  if (actions.length !== 1 || !HEARTBEAT_ACTIONS.has(actions[0].type)) {
    throw new AgentResponseValidationError(
      "Agent Heartbeat must choose exactly one safe heartbeat action",
    );
  }
  if (
    heartbeatGateMode(event) === "force_speak" &&
    actions[0].type !== "speak"
  ) {
    throw new AgentResponseValidationError(
      "Force Heartbeat Speak must finish with exactly one safe speak action",
    );
  }
}

function memoryContextLine(
  memory: Awaited<ReturnType<typeof retrieveMemories>>[number],
) {
  const metadata = [
    `id=${memory.id}`,
    `source=${memory.sourceType ?? "unknown"}`,
    `confidence=${memory.confidence.toFixed(2)}`,
    `observedAt=${new Date(memory.createdAt).toISOString()}`,
  ];
  if (memory.validFrom)
    metadata.push(`validFrom=${new Date(memory.validFrom).toISOString()}`);
  if (memory.validTo)
    metadata.push(`validTo=${new Date(memory.validTo).toISOString()}`);
  return `[${memory.kind} ${metadata.join(" ")}] ${memory.content}`;
}

type TraceActionInput = {
  id: string;
  eventId: string;
  actionType: string;
  timestamp: number;
  payloadJson?: string;
  success: boolean;
  error?: string;
};

export type RuntimeDependencies = {
  provider: LlmProvider;
  traceEvent: (event: AgentEvent) => Promise<unknown>;
  traceAction: (trace: TraceActionInput) => Promise<unknown>;
  loadContextSources: (event: AgentEvent) => Promise<ContextSources>;
  loadRecentMessages: () => Promise<ConversationMessage[]>;
  persistMessage: (message: ConversationMessage) => Promise<unknown>;
  writeMemory: (
    content: string,
    sourceRef: string,
    sourceType:
      | "user_explicit"
      | "agent_inferred"
      | "conversation"
      | "heartbeat"
      | "reflection"
      | "system",
  ) => Promise<MemoryWriteResult | undefined>;
  canAutoWander: () => Promise<boolean>;
  consolidateMemories?: () => Promise<number>;
  loadHeartbeatPolicy?: () => Promise<{
    settings: AppSettings;
    petState: Awaited<ReturnType<typeof getPetState>>;
    proactiveSpeechTimestamps?: number[];
    bubbleVisible?: boolean;
  }>;
  updatePetState: (patch: PetStatePatch) => Promise<unknown>;
  onMessage: (message: ConversationMessage, event?: AgentEvent) => void;
  onActionExecuted?: (
    event: AgentEvent,
    action: AgentAction,
  ) => void | Promise<void>;
  skillRegistry?: SkillRegistry;
  reportHeartbeat?: typeof reportHeartbeatStage;
  loadPendingReminders?: () => Promise<PendingReminderSignal[]>;
};

export class AgentRuntime {
  private readonly recentConversation: ConversationMessage[] = [];
  private hydration?: Promise<void>;
  private appStartedRecorded = false;
  private appClosingRecorded = false;
  private proactiveSpeechTimestamps: number[] = [];
  private readonly recentProactiveMessages: string[] = [];
  private readonly skills: SkillRegistry;
  private agentTurnTail: Promise<void> = Promise.resolve();

  constructor(private readonly dependencies: RuntimeDependencies) {
    this.skills = dependencies.skillRegistry ?? new SkillRegistry();
  }

  static createDesktopRuntime(
    onMessage: RuntimeDependencies["onMessage"],
    onActionExecuted?: RuntimeDependencies["onActionExecuted"],
  ) {
    return new AgentRuntime({
      provider: new OpenAiCompatibleProvider(),
      traceEvent: (event) =>
        invoke("trace_event", {
          trace: {
            id: event.id,
            eventType: event.type,
            source: event.source,
            timestamp: event.timestamp,
            payloadJson:
              event.payload === undefined
                ? undefined
                : JSON.stringify(event.payload),
          },
        }),
      traceAction: (trace) => invoke("trace_action", { trace }),
      loadContextSources: async (event) => {
        const query =
          event.payload &&
          typeof event.payload === "object" &&
          "text" in event.payload
            ? String(event.payload.text)
            : event.type;
        const [soul, petState, memories, relationshipSummary, catalog] =
          await Promise.all([
            getSoul(),
            getPetState(),
            retrieveMemories(query, 6),
            getRelationshipSummary(),
            getProviderCatalog(),
          ]);
        const activeProvider = catalog.providers.find(
          (provider) => provider.id === catalog.activeProviderId,
        );
        const activeModel = activeProvider?.models.find(
          (model) => model.id === catalog.activeModelId,
        );
        const relevantMemoryIds = memories.map((memory) => memory.id);
        console.debug(
          `[memory] event=${event.type} retrieved_ids=${JSON.stringify(relevantMemoryIds)}`,
        );
        return {
          soul: soul.content,
          soulVersion: soul.soulVersion,
          petState,
          relevantMemories: memories.map(memoryContextLine),
          relevantMemoryIds,
          relationshipSummary,
          runtimeMetadata: {
            activeProviderName: activeProvider?.displayName,
            activeModelDisplayName: activeModel?.displayName,
            activeModelId: activeModel?.modelId,
          },
        };
      },
      loadRecentMessages: () => getRecentWorkingMessages(50),
      persistMessage: persistWorkingMessage,
      writeMemory,
      canAutoWander: async () => (await getAppSettings()).autoWander,
      consolidateMemories,
      loadHeartbeatPolicy: async () =>
        Promise.all([
          getAppSettings(),
          getPetState(),
          invoke<number[]>("get_recent_proactive_speech_timestamps"),
          invoke<boolean>("is_chat_bubble_visible"),
        ]).then(
          ([settings, petState, proactiveSpeechTimestamps, bubbleVisible]) => ({
            settings,
            petState,
            proactiveSpeechTimestamps,
            bubbleVisible,
          }),
        ),
      updatePetState,
      onMessage,
      onActionExecuted,
      skillRegistry: createDesktopSkillRegistry(),
      reportHeartbeat: reportHeartbeatStage,
      loadPendingReminders: async () =>
        (await listTaskItems("reminder", false))
          .filter((item) => item.status === "pending")
          .map(({ dueAt }) => ({ dueAt })),
    });
  }

  async recordAppStarted() {
    if (this.appStartedRecorded) return;
    this.appStartedRecorded = true;
    await this.ensureHydrated();
    await this.handleEvent(createEvent("APP_STARTED", "system"));
  }

  async recordPetClick() {
    await this.ensureHydrated();
    await this.dependencies.updatePetState({
      lastUserInteractionAt: Date.now(),
    });
    await this.handleEvent(createEvent("USER_CLICKED_PET", "user"));
  }

  async recordAppClosing() {
    if (this.appClosingRecorded) return;
    this.appClosingRecorded = true;
    await this.handleEvent(createEvent("APP_CLOSING", "system"));
    await this.dependencies.consolidateMemories?.();
  }

  async recordPetDrag(position: { x: number; y: number }) {
    await this.handleEvent(createEvent("USER_DRAGGED_PET", "user", position));
  }

  async recordBodyHeartbeat() {
    await this.handleEvent(createEvent("BODY_HEARTBEAT", "body"));
  }

  async clearRecentConversation() {
    this.recentConversation.length = 0;
    await this.dependencies.traceEvent(
      createEvent("CONVERSATION_CLEARED", "user", {
        scope: "working_memory_only",
      }),
    );
  }

  async recordAgentHeartbeat(
    trigger: AgentHeartbeatTrigger = DEFAULT_HEARTBEAT_TRIGGER,
  ) {
    await this.ensureHydrated();
    const event = createEvent("AGENT_HEARTBEAT", "agent", trigger);
    console.debug(
      `[heartbeat] tick id=${event.id} source=${trigger.source} gates=${trigger.gateMode}`,
    );
    await this.dependencies.reportHeartbeat?.({
      stage: "runtime_started",
      timestamp: event.timestamp,
      eventId: event.id,
      gateMode: trigger.gateMode,
      triggerSource: trigger.source,
    });
    try {
      await this.handleEvent(event);
    } finally {
      await this.dependencies.reportHeartbeat?.({ stage: "completed" });
    }
  }

  async handleUserMessage(text: string) {
    const content = text.trim();
    if (!content) return;
    await this.ensureHydrated();
    const message: ConversationMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content,
      timestamp: Date.now(),
    };
    await this.appendMessage(message);
    await this.dependencies.updatePetState({
      activity: "thinking",
      lastUserInteractionAt: message.timestamp,
    });
    try {
      await this.handleEvent(
        createEvent("USER_MESSAGE", "user", { text: content }),
      );
    } finally {
      await this.dependencies.updatePetState({ activity: "idle" });
    }
  }

  async handleEvent(event: AgentEvent) {
    await this.dependencies.traceEvent(event);
    if (!requiresLlm(event)) return;
    return this.enqueueAgentTurn(() => this.handleLlmEvent(event));
  }

  private async handleLlmEvent(event: AgentEvent) {
    let sources: ContextSources | undefined;
    let heartbeatNoopReason = "model_noop";
    try {
      if (event.type === "AGENT_HEARTBEAT") {
        const policy = await this.dependencies.loadHeartbeatPolicy?.();
        const persistedTimestamps = policy?.proactiveSpeechTimestamps ?? [];
        this.proactiveSpeechTimestamps = [
          ...this.proactiveSpeechTimestamps,
          ...persistedTimestamps,
        ].filter(
          (timestamp, index, values) =>
            event.timestamp - timestamp < 60 * 60_000 &&
            values.indexOf(timestamp) === index,
        );
        const decision = policy
          ? policy.bubbleVisible
            ? { allowed: false, reason: "visible_bubble" }
            : canSpeakProactively(
                policy.settings,
                policy.petState,
                this.proactiveSpeechTimestamps,
                event.timestamp,
                heartbeatGateMode(event),
              )
          : { allowed: false, reason: "heartbeat_policy_unavailable" };
        await this.traceHeartbeatStage(event, "gate", {
          allowed: decision.allowed,
          reason: decision.reason,
          gateMode: heartbeatGateMode(event),
        });
        await this.dependencies.reportHeartbeat?.({
          stage: "gate",
          reason: decision.reason,
          allowed: decision.allowed,
          gateMode: heartbeatGateMode(event),
        });
        if (!decision.allowed) {
          await this.dependencies.traceAction({
            id: crypto.randomUUID(),
            eventId: event.id,
            actionType: "heartbeat_blocked",
            timestamp: Date.now(),
            payloadJson: JSON.stringify({ reason: decision.reason }),
            success: false,
            error: decision.reason,
          });
          await this.dependencies.updatePetState({
            lastHeartbeatAt: event.timestamp,
          });
          await this.dependencies.reportHeartbeat?.({
            stage: "blocked",
            reason: decision.reason,
          });
          console.debug(`[heartbeat] blocked reason=${decision.reason}`);
          return;
        }
      }
      sources = await this.dependencies.loadContextSources(event);
      const caller = event.type === "AGENT_HEARTBEAT" ? "heartbeat" : "user";
      sources.availableSkills = this.skills.describe(caller);
      if (event.type === "AGENT_HEARTBEAT") {
        let pendingReminders: PendingReminderSignal[] = [];
        try {
          pendingReminders =
            (await this.dependencies.loadPendingReminders?.()) ?? [];
        } catch (error) {
          await this.traceHeartbeatStage(
            event,
            "signal_error",
            {
              signal: "pending_reminders",
              reason: error instanceof Error ? error.message : String(error),
            },
            false,
            "pending_reminder_signal_unavailable",
          );
        }
        sources.heartbeatSignals = buildHeartbeatContextSignals(
          sources.petState,
          this.proactiveSpeechTimestamps,
          this.recentProactiveMessages,
          pendingReminders,
          event.timestamp,
        );
      }
      if (
        event.type === "AGENT_HEARTBEAT" &&
        !sources.runtimeMetadata?.activeModelId
      ) {
        const reason = "provider_unavailable";
        await this.dependencies.traceAction({
          id: crypto.randomUUID(),
          eventId: event.id,
          actionType: "heartbeat_blocked",
          timestamp: Date.now(),
          payloadJson: JSON.stringify({ reason }),
          success: false,
          error: reason,
        });
        await this.dependencies.reportHeartbeat?.({ stage: "blocked", reason });
        await this.dependencies.updatePetState({
          lastHeartbeatAt: event.timestamp,
        });
        return;
      }
      const injectedMemoryIds = sources.relevantMemoryIds ?? [];
      console.debug(
        `[memory] event=${event.type} injected_ids=${JSON.stringify(injectedMemoryIds)} count=${injectedMemoryIds.length}`,
      );
      if (event.type === "AGENT_HEARTBEAT") {
        await this.traceHeartbeatStage(event, "context", {
          built: true,
          memoryIds: injectedMemoryIds,
          injectedMemoryCount: injectedMemoryIds.length,
        });
      }
      const observations: Array<{
        role: "assistant" | "user";
        content: string;
      }> = [];
      let previousSkillSignature: string | undefined;
      for (let step = 1; step <= MAX_AGENT_STEPS; step += 1) {
        await this.traceHeartbeatStage(event, "llm", { called: true, step });
        const response = await this.dependencies.provider.complete({
          eventId: event.id,
          eventType: event.type,
          messages: [
            ...buildContext(event, this.recentConversation, sources),
            ...observations,
          ],
          traceMetadata: {
            provider: sources.runtimeMetadata?.activeProviderName,
            model: sources.runtimeMetadata?.activeModelId,
            soulVersion: sources.soulVersion ?? 1,
            memoryPolicyVersion: "evolving-memory-v1",
            retrievedMemoryIds: sources.relevantMemoryIds,
            injectedMemoryCount: sources.relevantMemoryIds?.length ?? 0,
            agentStep: step,
          },
        });
        const parsed = parseAgentResponse(response.content);
        const malformedFallback =
          parsed.fallbackUsed &&
          (response.content.trim().startsWith("{") ||
            response.content.includes("```") ||
            !response.content.trim());
        if (event.type === "AGENT_HEARTBEAT" && malformedFallback) {
          parsed.envelope.actions = [{ type: "noop" }];
          heartbeatNoopReason = "malformed_model_output";
        }
        if (
          event.type === "AGENT_HEARTBEAT" &&
          heartbeatGateMode(event) === "production" &&
          parsed.envelope.actions.length === 1 &&
          parsed.envelope.actions[0].type === "speak"
        ) {
          const assessment = assessProactiveMessage(
            parsed.envelope.actions[0].text,
            this.recentProactiveMessages,
          );
          if (!assessment.allowed) {
            heartbeatNoopReason = assessment.reason;
            await this.traceHeartbeatStage(event, "content_suppressed", {
              reason: assessment.reason,
              candidateLength: Array.from(
                parsed.envelope.actions[0].text.trim(),
              ).length,
            });
            parsed.envelope.actions = [{ type: "noop" }];
          }
        }
        const actionTypes = parsed.envelope.actions.map(
          (action) => action.type,
        );
        await this.traceHeartbeatStage(event, "decision", {
          parseStage: parsed.stage,
          fallbackUsed: parsed.fallbackUsed,
          actionTypes,
          step,
        });
        if (parsed.fallbackUsed) {
          await this.dependencies.traceAction({
            id: crypto.randomUUID(),
            eventId: event.id,
            actionType: "response_parse_fallback",
            timestamp: Date.now(),
            payloadJson: JSON.stringify({
              provider: sources.runtimeMetadata?.activeProviderName,
              model: sources.runtimeMetadata?.activeModelDisplayName,
              modelId: sources.runtimeMetadata?.activeModelId,
              parseStage: parsed.stage,
              fallbackUsed: true,
              agentStep: step,
            }),
            success: false,
            error: parsed.parseError,
          });
        }
        if (
          event.type === "AGENT_HEARTBEAT" &&
          heartbeatGateMode(event) === "force_speak" &&
          !actionTypes.includes("skill_call") &&
          (actionTypes.length !== 1 || actionTypes[0] !== "speak")
        ) {
          const reason =
            "Force Heartbeat Speak requires exactly one safe speak action";
          await this.traceHeartbeatStage(
            event,
            "validation",
            { result: "retry", reason, step },
            false,
            reason,
          );
          if (step === MAX_AGENT_STEPS) {
            throw new AgentResponseValidationError(reason);
          }
          observations.push(
            { role: "assistant", content: response.content },
            {
              role: "user",
              content:
                "[FORCE SPEAK CONTRACT VIOLATION]\nReturn strict JSON with exactly one brief, harmless speak action. NOOP and all other final actions are not allowed for this verification run.",
            },
          );
          continue;
        }
        validateActionsForEvent(event, parsed.envelope.actions);
        await this.traceHeartbeatStage(event, "validation", {
          result: "ok",
          step,
        });
        const skillCalls = parsed.envelope.actions.filter(
          (action): action is Extract<AgentAction, { type: "skill_call" }> =>
            action.type === "skill_call",
        );
        if (skillCalls.length) {
          const deferredFinalActions = parsed.envelope.actions.filter(
            (action) => action.type !== "skill_call",
          );
          if (deferredFinalActions.length) {
            const reason =
              "Final actions mixed with Skill calls were deferred until after observations";
            await this.dependencies.traceAction({
              id: crypto.randomUUID(),
              eventId: event.id,
              actionType: "skill_step_normalized",
              timestamp: Date.now(),
              payloadJson: limitedJson({
                deferredActionTypes: deferredFinalActions.map(
                  (action) => action.type,
                ),
                agentStep: step,
                caller,
              }),
              success: false,
              error: reason,
            });
            observations.push({
              role: "user",
              content: `[SKILL STEP NORMALIZED]\n${reason}. Produce the final response only after using the observations below.`,
            });
          }
          for (const call of skillCalls) {
            const signature = `${call.skillId}:${stableJson(call.input)}`;
            const startedAt = Date.now();
            const repeated = signature === previousSkillSignature;
            previousSkillSignature = signature;
            const result = repeated
              ? {
                  ok: false as const,
                  error: "Repeated identical Skill call blocked",
                }
              : await this.skills.execute(call.skillId, call.input, {
                  eventId: event.id,
                  caller,
                  agentStep: step,
                  userText: userTextFromEvent(event),
                });
            await this.dependencies.traceAction({
              id: crypto.randomUUID(),
              eventId: event.id,
              actionType: `skill:${call.skillId}`,
              timestamp: startedAt,
              payloadJson: limitedJson({
                arguments: call.input,
                result: result.ok ? result.output : undefined,
                durationMs: Date.now() - startedAt,
                agentStep: step,
                caller,
              }),
              success: result.ok,
              error: result.ok ? undefined : result.error,
            });
            observations.push(
              {
                role: "assistant",
                content: JSON.stringify({
                  type: "skill_call",
                  skillId: call.skillId,
                  input: call.input,
                }),
              },
              {
                role: "user",
                content: `[SKILL OBSERVATION]\n${limitedJson({
                  skillId: call.skillId,
                  ...result,
                })}`,
              },
            );
          }
          continue;
        }

        let userReplyProduced = false;
        for (const action of parsed.envelope.actions) {
          if (!(await this.executeAction(event, action))) return;
          if (action.type === "speak") userReplyProduced = true;
        }
        if (event.type === "USER_MESSAGE" && !userReplyProduced) {
          await this.executeAction(event, {
            type: "speak",
            text: USER_TURN_FALLBACK,
          });
        }
        if (event.type === "AGENT_HEARTBEAT") {
          const decision = actionTypes.join(",");
          if (decision === "noop") {
            await this.traceHeartbeatStage(
              event,
              heartbeatNoopReason === "model_noop"
                ? "model_noop"
                : "noop_outcome",
              { reason: heartbeatNoopReason },
            );
          }
          await this.dependencies.reportHeartbeat?.({
            stage: "decision",
            decision,
            result: decision.toUpperCase(),
            reason: decision === "noop" ? heartbeatNoopReason : undefined,
          });
          await this.dependencies.updatePetState({
            lastHeartbeatAt: event.timestamp,
          });
        }
        return;
      }

      await this.dependencies.traceAction({
        id: crypto.randomUUID(),
        eventId: event.id,
        actionType: "agent_step_limit",
        timestamp: Date.now(),
        payloadJson: JSON.stringify({ maxSteps: MAX_AGENT_STEPS, caller }),
        success: false,
        error: "Agent step limit reached",
      });
      if (event.type === "USER_MESSAGE") {
        await this.executeAction(event, {
          type: "speak",
          text: "我试了几次，但这次没能可靠完成。你可以换个说法再试一次。",
        });
      } else {
        await this.dependencies.reportHeartbeat?.({
          stage: "runtime_error",
          error: "agent_step_limit",
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const validationFailure = error instanceof AgentResponseValidationError;
      if (event.type === "AGENT_HEARTBEAT") {
        await this.traceHeartbeatStage(
          event,
          validationFailure ? "validation" : "failure",
          { result: "rejected", reason: message },
          false,
          message,
        );
        await this.dependencies.reportHeartbeat?.({
          stage: validationFailure ? "runtime_error" : "provider_error",
          error: message,
        });
      }
      await this.dependencies.traceAction({
        id: crypto.randomUUID(),
        eventId: event.id,
        actionType: validationFailure
          ? "invalid_agent_action"
          : "invalid_or_failed_response",
        timestamp: Date.now(),
        payloadJson: JSON.stringify({
          provider: sources?.runtimeMetadata?.activeProviderName,
          model: sources?.runtimeMetadata?.activeModelDisplayName,
          modelId: sources?.runtimeMetadata?.activeModelId,
          parseStage: validationFailure ? "validation" : "provider_or_runtime",
          fallbackUsed: false,
        }),
        success: false,
        error: message,
      });
      await this.dependencies.traceEvent(
        createEvent("ACTION_FAILED", "agent", {
          parentEventId: event.id,
          reason: message,
        }),
      );
      if (validationFailure) {
        if (event.type === "USER_MESSAGE") {
          await this.executeAction(event, {
            type: "speak",
            text: USER_TURN_FALLBACK,
          });
        }
        return;
      }
      if (event.type === "AGENT_HEARTBEAT") return;
      throw error;
    }
  }

  private enqueueAgentTurn<T>(run: () => Promise<T>) {
    const result = this.agentTurnTail.then(run, run);
    this.agentTurnTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private ensureHydrated() {
    this.hydration ??= this.dependencies
      .loadRecentMessages()
      .then((messages) => {
        for (const message of messages) {
          if (
            this.recentConversation.some(
              (existing) => existing.id === message.id,
            )
          )
            continue;
          this.recentConversation.push(message);
          if (this.recentConversation.length > 12)
            this.recentConversation.shift();
          this.dependencies.onMessage(message);
        }
      });
    return this.hydration;
  }

  private async appendMessage(
    message: ConversationMessage,
    event?: AgentEvent,
  ) {
    await this.dependencies.persistMessage(message);
    this.recentConversation.push(message);
    if (this.recentConversation.length > 12) this.recentConversation.shift();
    this.dependencies.onMessage(message, event);
  }

  private async executeAction(event: AgentEvent, action: AgentAction) {
    const now = Date.now();
    switch (action.type) {
      case "speak":
        if (event.type === "AGENT_HEARTBEAT") {
          const policy = this.dependencies.loadHeartbeatPolicy
            ? await this.dependencies.loadHeartbeatPolicy()
            : undefined;
          const decision = policy
            ? policy.bubbleVisible
              ? { allowed: false, reason: "visible_bubble" }
              : canSpeakProactively(
                  policy.settings,
                  policy.petState,
                  this.proactiveSpeechTimestamps,
                  now,
                  heartbeatGateMode(event),
                )
            : { allowed: false, reason: "heartbeat_policy_unavailable" };
          if (!decision.allowed) {
            console.debug(
              `[heartbeat] executed=speak_blocked reason=${decision.reason}`,
            );
            await this.dependencies.traceAction({
              id: crypto.randomUUID(),
              eventId: event.id,
              actionType: "speak_blocked",
              timestamp: now,
              payloadJson: JSON.stringify({ reason: decision.reason }),
              success: false,
              error: decision.reason,
            });
            await this.dependencies.traceEvent(
              createEvent("ACTION_FAILED", "agent", {
                parentEventId: event.id,
                action: "speak",
                reason: decision.reason,
              }),
            );
            await this.dependencies.reportHeartbeat?.({
              stage: "blocked",
              reason: decision.reason,
            });
            return false;
          }
          this.proactiveSpeechTimestamps = this.proactiveSpeechTimestamps
            .filter((timestamp) => now - timestamp < 60 * 60_000)
            .concat(now);
        }
        await this.appendMessage(
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: action.text,
            timestamp: now,
          },
          event,
        );
        await this.dependencies.updatePetState({
          activity: "talking",
          lastAgentInteractionAt: now,
        });
        if (event.type === "AGENT_HEARTBEAT") {
          this.recentProactiveMessages.push(action.text.trim());
          if (this.recentProactiveMessages.length > 8) {
            this.recentProactiveMessages.shift();
          }
        }
        break;
      case "remember":
        {
          const userText =
            event.type === "USER_MESSAGE" &&
            event.payload &&
            typeof event.payload === "object" &&
            "text" in event.payload
              ? String(event.payload.text).trim()
              : undefined;
          const explicitlyGrounded =
            action.sourceType === "user_explicit" && Boolean(userText);
          const result = await this.dependencies.writeMemory(
            explicitlyGrounded ? userText! : action.content,
            event.id,
            event.type === "AGENT_HEARTBEAT"
              ? "heartbeat"
              : explicitlyGrounded
                ? "user_explicit"
                : "agent_inferred",
          );
          if (result) {
            await this.dependencies.traceEvent(
              createEvent(
                result.decision === "ADD"
                  ? "MEMORY_CREATED"
                  : result.decision === "SUPERSEDE"
                    ? "MEMORY_CONFLICT"
                    : "MEMORY_UPDATED",
                "agent",
                {
                  parentEventId: event.id,
                  memoryId: result.memory?.id,
                  operation: result.decision,
                  reasonLabel: result.lifecycle?.reasonLabel,
                },
              ),
            );
          }
        }
        break;
      case "wander":
        if (await this.dependencies.canAutoWander()) {
          await this.dependencies.updatePetState({ activity: "wandering" });
        }
        break;
      case "sleep":
        await this.dependencies.updatePetState({
          activity: "sleeping",
          mood: "sleepy",
        });
        break;
      case "wake":
        await this.dependencies.updatePetState({
          activity: "idle",
          mood: "neutral",
        });
        break;
      case "set_activity":
        await this.dependencies.updatePetState({ activity: action.activity });
        break;
      case "set_goal":
        await this.dependencies.updatePetState({ currentGoal: action.goal });
        break;
      case "set_mood":
        await this.dependencies.updatePetState({ mood: action.mood });
        break;
      case "noop":
        break;
      case "skill_call":
        throw new AgentResponseValidationError(
          "Skill calls must execute inside the bounded Agent loop",
        );
    }
    await this.dependencies.traceAction({
      id: crypto.randomUUID(),
      eventId: event.id,
      actionType: action.type,
      timestamp: now,
      payloadJson:
        event.type === "AGENT_HEARTBEAT" && action.type === "speak"
          ? JSON.stringify({ type: "speak", textLength: action.text.length })
          : JSON.stringify(action),
      success: true,
    });
    await this.dependencies.traceEvent(
      createEvent("ACTION_FINISHED", "agent", {
        parentEventId: event.id,
        action: action.type,
      }),
    );
    await this.dependencies.onActionExecuted?.(event, action);
    if (event.type === "AGENT_HEARTBEAT") {
      console.debug(`[heartbeat] executed=${action.type}`);
      if (action.type === "speak") {
        await this.dependencies.reportHeartbeat?.({
          stage: "proactive_speak",
          message: action.text,
        });
        await this.traceHeartbeatStage(event, "frontend_event", {
          emitted: "proactive_speak",
        });
      }
    }
    return true;
  }

  private async traceHeartbeatStage(
    event: AgentEvent,
    stage: string,
    payload: Record<string, unknown>,
    success = true,
    error?: string,
  ) {
    if (event.type !== "AGENT_HEARTBEAT") return;
    const fields = Object.entries(payload)
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join(" ");
    console.debug(`[heartbeat] ${stage} ${fields}`.trim());
    await this.dependencies.traceAction({
      id: crypto.randomUUID(),
      eventId: event.id,
      actionType: `heartbeat_${stage}`,
      timestamp: Date.now(),
      payloadJson: JSON.stringify(payload),
      success,
      error,
    });
  }
}
