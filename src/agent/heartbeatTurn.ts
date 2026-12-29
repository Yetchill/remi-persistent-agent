/**
 * A heartbeat may use read-only tools, then finish with one safe action.
 * The scheduler and a manual diagnostic share the same delivery checks.
 */
import { AgentResponseValidationError, type FinalAction } from "./actions";
import type { ContextSources } from "./context";
import type { TurnEvent, TurnTrace } from "./events";
import {
  assessProactiveMessage,
  buildHeartbeatContextSignals,
  canSpeakProactively,
  heartbeatGateMode,
  type PendingReminderSignal,
} from "./heartbeat";
import type { RuntimeDependencies } from "./runtime";

export type ProactiveHistory = { timestamps: number[]; messages: string[] };

const ALLOWED = new Set<FinalAction["type"]>([
  "noop",
  "wander",
  "sleep",
  "wake",
  "speak",
]);
// The largest configured cooldown is four hours, multiplied by 1.5 at low frequency.
const HISTORY_MS = 6 * 60 * 60_000;

export class HeartbeatTurn {
  private noopReason = "model_noop";

  constructor(
    private readonly event: TurnEvent,
    private readonly deps: RuntimeDependencies,
    private readonly trace: TurnTrace,
    private readonly history: ProactiveHistory,
  ) {}

  private async gate(now: number) {
    const policy = await this.deps.loadHeartbeatPolicy?.();
    if (!policy)
      return { allowed: false, reason: "heartbeat_policy_unavailable" };
    if (policy.bubbleVisible)
      return { allowed: false, reason: "visible_bubble" };
    const timestamps = new Set([
      ...this.history.timestamps,
      ...(policy.proactiveSpeechTimestamps ?? []),
    ]);
    this.history.timestamps = [...timestamps].filter(
      (t) => now - t < HISTORY_MS,
    );
    return canSpeakProactively(
      policy.settings,
      policy.petState,
      this.history.timestamps,
      now,
      heartbeatGateMode(this.event),
    );
  }

  private async block(reason: string) {
    await this.trace.action("heartbeat_blocked", { reason }, reason);
    await this.deps.updatePetState({ lastHeartbeatAt: this.event.timestamp });
    await this.deps.reportHeartbeat?.({ stage: "blocked", reason });
    return false;
  }

  async canStart() {
    const decision = await this.gate(this.event.timestamp);
    const gate = { ...decision, gateMode: heartbeatGateMode(this.event) };
    await this.trace.heartbeat("gate", gate);
    await this.deps.reportHeartbeat?.({ stage: "gate", ...gate });
    return decision.allowed || this.block(decision.reason);
  }

  async prepareContext(sources: ContextSources) {
    if (!sources.runtimeMetadata?.activeModelId)
      return this.block("provider_unavailable");
    let reminders: PendingReminderSignal[] = [];
    try {
      reminders = (await this.deps.loadPendingReminders?.()) ?? [];
    } catch (error) {
      await this.trace.heartbeat(
        "signal_error",
        {
          signal: "pending_reminders",
          reason: error instanceof Error ? error.message : String(error),
        },
        "pending_reminder_signal_unavailable",
      );
    }
    sources.heartbeatSignals = buildHeartbeatContextSignals(
      sources.petState,
      this.history.timestamps,
      this.history.messages,
      reminders,
      this.event.timestamp,
    );
    const memoryIds = sources.relevantMemoryIds ?? [];
    await this.trace.heartbeat("context", {
      built: true,
      memoryIds,
      injectedMemoryCount: memoryIds.length,
    });
    return true;
  }

  /** A malformed or repetitive suggestion must not interrupt the user. */
  async select(
    actions: FinalAction[],
    malformed: boolean,
    step: number,
    lastStep: boolean,
  ): Promise<FinalAction | "retry"> {
    const forced = heartbeatGateMode(this.event) === "force_speak";
    if (
      forced &&
      (malformed || actions.length !== 1 || actions[0].type !== "speak")
    ) {
      const reason =
        "Force Heartbeat Speak requires exactly one safe speak action";
      await this.trace.heartbeat(
        "validation",
        { result: "retry", reason, step },
        reason,
      );
      if (lastStep) throw new AgentResponseValidationError(reason);
      return "retry";
    }
    if (actions.length !== 1 || !ALLOWED.has(actions[0].type)) {
      throw new AgentResponseValidationError(
        "Agent Heartbeat must choose exactly one safe heartbeat action",
      );
    }
    if (malformed) {
      this.noopReason = "malformed_model_output";
      return { type: "noop" };
    }
    const action = actions[0];
    if (action.type === "speak" && !forced) {
      const assessment = assessProactiveMessage(
        action.text,
        this.history.messages,
      );
      if (!assessment.allowed) {
        this.noopReason = assessment.reason;
        await this.trace.heartbeat("content_suppressed", {
          reason: assessment.reason,
          candidateLength: Array.from(action.text.trim()).length,
        });
        return { type: "noop" };
      }
    }
    return action;
  }

  /** Settings or bubble visibility may change while the provider is responding. */
  async canDeliver() {
    const { allowed, reason } = await this.gate(Date.now());
    if (!allowed) {
      await this.trace.action("speak_blocked", { reason }, reason);
      await this.trace.failed(reason, "speak");
      await this.deps.reportHeartbeat?.({ stage: "blocked", reason });
    }
    return allowed;
  }

  async finish(action: FinalAction, timestamp: number) {
    if (action.type === "speak") {
      this.history.timestamps.push(timestamp);
      this.history.messages = [
        ...this.history.messages,
        action.text.trim(),
      ].slice(-8);
      await this.deps.reportHeartbeat?.({
        stage: "proactive_speak",
        message: action.text,
      });
      await this.trace.heartbeat("frontend_event", {
        emitted: "proactive_speak",
      });
    } else if (action.type === "noop") {
      await this.trace.heartbeat(
        this.noopReason === "model_noop" ? "model_noop" : "noop_outcome",
        { reason: this.noopReason },
      );
    }
    await this.deps.reportHeartbeat?.({
      stage: "decision",
      decision: action.type,
      result: action.type.toUpperCase(),
      reason: action.type === "noop" ? this.noopReason : undefined,
    });
    await this.deps.updatePetState({ lastHeartbeatAt: this.event.timestamp });
  }
}
