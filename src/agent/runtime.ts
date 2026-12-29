/**
 * Agent entry point. Local events only update state or traces. User messages
 * and heartbeats share a queue so each turn sees a consistent conversation.
 */
import type { MemoryWriteResult, MemorySourceType } from "../memory/types";
import type { PetState, PetStatePatch } from "../pet/petState";
import type { LlmProvider } from "../providers/types";
import type { reportHeartbeatStage, AppSettings } from "../settings/settings";
import { SkillRegistry } from "../skills/registry";
import {
  AgentResponseValidationError,
  type AgentAction,
  type FinalAction,
} from "./actions";
import {
  HISTORY_LIMIT,
  type ContextSources,
  type ConversationMessage,
} from "./context";
import {
  createEvent,
  createTurnTrace,
  type AgentEvent,
  type TraceSink,
  type TurnEvent,
  type TurnTrace,
} from "./events";
import { executeAction } from "./execute";
import {
  heartbeatGateMode,
  type AgentHeartbeatTrigger,
  type PendingReminderSignal,
} from "./heartbeat";
import { HeartbeatTurn, type ProactiveHistory } from "./heartbeatTurn";
import { runModelLoop } from "./modelLoop";

const USER_TURN_FALLBACK =
  "我刚才没有组织好回复。你可以再说一次，我会直接回答你。";
const STEP_LIMIT_REPLY =
  "我试了几次，但这次没能可靠完成。你可以换个说法再试一次。";

export class AgentRuntime {
  private readonly history: ConversationMessage[] = [];
  private readonly proactive: ProactiveHistory = {
    timestamps: [],
    messages: [],
  };
  private readonly skills: SkillRegistry;
  private hydration?: Promise<void>;
  private tail = Promise.resolve();
  private started = false;
  private closing = false;

  constructor(private readonly deps: RuntimeDependencies) {
    this.skills = deps.skillRegistry ?? new SkillRegistry();
  }

  async handleUserMessage(text: string) {
    const content = text.trim();
    if (!content) return;
    return this.enqueue(async () => {
      const event = createEvent("USER_MESSAGE", "user", { text: content });
      await this.append({
        id: crypto.randomUUID(),
        role: "user",
        content,
        timestamp: event.timestamp,
      });
      await this.deps.updatePetState({
        activity: "thinking",
        lastUserInteractionAt: event.timestamp,
      });
      try {
        await this.runTurn(event);
      } finally {
        await this.deps.updatePetState({ activity: "idle" });
      }
    });
  }

  recordAgentHeartbeat(
    trigger: AgentHeartbeatTrigger = {
      source: "manual",
      gateMode: "production",
    },
  ) {
    return this.enqueue(async () => {
      const event = createEvent("AGENT_HEARTBEAT", "agent", trigger);
      await this.deps.reportHeartbeat?.({
        stage: "runtime_started",
        timestamp: event.timestamp,
        eventId: event.id,
        gateMode: heartbeatGateMode(event),
        triggerSource: trigger.source,
      });
      try {
        await this.runTurn(event);
      } finally {
        await this.deps.reportHeartbeat?.({ stage: "completed" });
      }
    });
  }

  /** Gate the turn, take one context snapshot, then apply only validated final actions. */
  private async runTurn(event: TurnEvent) {
    const { deps, history, skills } = this;
    const trace = createTurnTrace(event, deps);
    const heartbeat =
      event.type === "AGENT_HEARTBEAT"
        ? new HeartbeatTurn(event, deps, trace, this.proactive)
        : undefined;
    const execute = (action: FinalAction) =>
      executeAction(action, event, deps, trace, (message) =>
        this.append(message, event),
      );

    await deps.traceEvent(event);
    let sources: ContextSources | undefined;
    try {
      if (heartbeat && !(await heartbeat.canStart())) return;
      sources = await deps.loadContextSources(event);
      if (heartbeat && !(await heartbeat.prepareContext(sources))) return;

      const actions = await runModelLoop({
        event,
        history,
        sources,
        skills,
        provider: deps.provider,
        trace,
        heartbeat,
      });
      if (!actions) {
        if (heartbeat)
          await deps.reportHeartbeat?.({
            stage: "runtime_error",
            error: "agent_step_limit",
          });
        else await execute({ type: "speak", text: STEP_LIMIT_REPLY });
        return;
      }

      for (const action of actions) {
        if (
          heartbeat &&
          action.type === "speak" &&
          !(await heartbeat.canDeliver())
        )
          return;
        const timestamp = await execute(action);
        await heartbeat?.finish(action, timestamp);
      }
      if (!heartbeat && !actions.some((action) => action.type === "speak")) {
        await execute({ type: "speak", text: USER_TURN_FALLBACK });
      }
    } catch (error) {
      await this.recordFailure(
        trace,
        error,
        !!heartbeat,
        sources?.runtimeMetadata?.activeModelId,
      );
      if (heartbeat) return;
      if (!(error instanceof AgentResponseValidationError)) throw error;
      await execute({ type: "speak", text: USER_TURN_FALLBACK });
    }
  }

  private async recordFailure(
    trace: TurnTrace,
    error: unknown,
    proactive: boolean,
    modelId?: string,
  ) {
    const message = error instanceof Error ? error.message : String(error);
    const invalid = error instanceof AgentResponseValidationError;
    if (proactive) {
      await trace.heartbeat(
        invalid ? "validation" : "failure",
        { result: "rejected", reason: message },
        message,
      );
      await this.deps.reportHeartbeat?.({
        stage: invalid ? "runtime_error" : "provider_error",
        error: message,
      });
    }
    await trace.action(
      invalid ? "invalid_agent_action" : "invalid_or_failed_response",
      {
        modelId,
        parseStage: invalid ? "validation" : "provider_or_runtime",
      },
      message,
    );
    await trace.failed(message);
  }

  // Queue persistence and model access together. A failed turn rejects its
  // caller while leaving the queue ready for the next message.
  private enqueue(run: () => Promise<void>) {
    const result = this.tail.then(() => this.hydrate()).then(run);
    this.tail = result.catch(() => {});
    return result;
  }

  private hydrate() {
    this.hydration ??= this.deps
      .loadRecentMessages()
      .then((messages) => {
        for (const message of messages) {
          if (!this.history.some((existing) => existing.id === message.id))
            this.publish(message);
        }
      })
      .catch((error) => {
        this.hydration = undefined;
        throw error;
      });
    return this.hydration;
  }

  private async append(message: ConversationMessage, event?: AgentEvent) {
    await this.deps.persistMessage(message);
    this.publish(message, event);
  }

  private publish(message: ConversationMessage, event?: AgentEvent) {
    this.history.push(message);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    if (event) this.deps.onMessage(message, event);
    else this.deps.onMessage(message);
  }

  clearRecentConversation() {
    return this.enqueue(async () => {
      await this.deps.clearConversation?.();
      this.history.length = 0;
      await this.deps.traceEvent(
        createEvent("CONVERSATION_CLEARED", "user", {
          scope: "working_memory_only",
        }),
      );
    });
  }

  async recordAppStarted() {
    if (this.started) return;
    this.started = true;
    await this.hydrate();
    await this.deps.traceEvent(createEvent("APP_STARTED", "system"));
  }

  async recordAppClosing() {
    if (this.closing) return;
    this.closing = true;
    await this.deps.traceEvent(createEvent("APP_CLOSING", "system"));
    await this.deps.consolidateMemories?.();
  }

  async recordPetClick() {
    await this.hydrate();
    await this.deps.updatePetState({ lastUserInteractionAt: Date.now() });
    await this.deps.traceEvent(createEvent("USER_CLICKED_PET", "user"));
  }

  async recordPetDrag(position: { x: number; y: number }) {
    await this.deps.traceEvent(
      createEvent("USER_DRAGGED_PET", "user", position),
    );
  }
}

/** The desktop adapter supplies these services. Tests use in-memory substitutes. */
export type RuntimeDependencies = TraceSink & {
  provider: LlmProvider;
  clearConversation?: () => Promise<unknown>;
  loadContextSources: (event: AgentEvent) => Promise<ContextSources>;
  loadRecentMessages: () => Promise<ConversationMessage[]>;
  persistMessage: (message: ConversationMessage) => Promise<unknown>;
  writeMemory: (
    content: string,
    sourceRef: string,
    sourceType: MemorySourceType,
  ) => Promise<MemoryWriteResult | undefined>;
  canAutoWander: () => Promise<boolean>;
  consolidateMemories?: () => Promise<number>;
  loadHeartbeatPolicy?: () => Promise<{
    settings: AppSettings;
    petState: PetState;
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
