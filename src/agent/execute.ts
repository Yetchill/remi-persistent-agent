/** Apply validated final actions. Tool calls never enter this executor. */
import { groundMemory } from "../memory/grounding";
import type { PetStatePatch } from "../pet/petState";
import type { FinalAction } from "./actions";
import type { ConversationMessage } from "./context";
import {
  createEvent,
  userTextFromEvent,
  type TurnEvent,
  type TurnTrace,
} from "./events";
import type { RuntimeDependencies } from "./runtime";

type StateAction = Exclude<FinalAction, { type: "remember" | "speak" }>;

function statePatch(action: StateAction): PetStatePatch | undefined {
  switch (action.type) {
    case "wander":
      return { activity: "wandering" };
    case "sleep":
      return { activity: "sleeping", mood: "sleepy" };
    case "wake":
      return { activity: "idle", mood: "neutral" };
    case "set_activity":
      return { activity: action.activity };
    case "set_goal":
      return { currentGoal: action.goal };
    case "set_mood":
      return { mood: action.mood };
    case "noop":
      return undefined;
  }
}

async function remember(
  action: Extract<FinalAction, { type: "remember" }>,
  event: TurnEvent,
  deps: RuntimeDependencies,
) {
  const { content, sourceType } = groundMemory(
    action.content,
    action.sourceType,
    userTextFromEvent(event),
  );
  const result = await deps.writeMemory(content, event.id, sourceType);
  if (!result) return;
  const type =
    result.decision === "ADD"
      ? "MEMORY_CREATED"
      : result.decision === "SUPERSEDE"
        ? "MEMORY_CONFLICT"
        : "MEMORY_UPDATED";
  await deps.traceEvent(
    createEvent(type, "agent", {
      parentEventId: event.id,
      memoryId: result.memory?.id,
      operation: result.decision,
      reasonLabel: result.lifecycle?.reasonLabel,
    }),
  );
}

export async function executeAction(
  action: FinalAction,
  event: TurnEvent,
  deps: RuntimeDependencies,
  trace: TurnTrace,
  append: (message: ConversationMessage) => Promise<void>,
) {
  const now = Date.now();
  if (action.type === "speak") {
    await append({
      id: crypto.randomUUID(),
      role: "assistant",
      content: action.text,
      timestamp: now,
    });
    await deps.updatePetState({
      activity: "talking",
      lastAgentInteractionAt: now,
    });
  } else if (action.type === "remember") {
    await remember(action, event, deps);
  } else {
    const patch = statePatch(action);
    if (
      patch &&
      (patch.activity !== "wandering" || (await deps.canAutoWander()))
    ) {
      await deps.updatePetState(patch);
    }
  }
  // Keep conversation text out of action traces.
  const summary =
    action.type === "speak"
      ? { textLength: action.text.length }
      : action.type === "remember"
        ? { sourceType: action.sourceType }
        : action;
  await trace.action(action.type, summary, undefined, now);
  await deps.traceEvent(
    createEvent("ACTION_FINISHED", "agent", {
      parentEventId: event.id,
      action: action.type,
    }),
  );
  await deps.onActionExecuted?.(event, action);
  return now;
}
