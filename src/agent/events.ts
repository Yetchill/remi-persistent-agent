export type EventType =
  | "APP_STARTED"
  | "APP_CLOSING"
  | "USER_MESSAGE"
  | "USER_CLICKED_PET"
  | "USER_DRAGGED_PET"
  | "CONVERSATION_CLEARED"
  | "AGENT_HEARTBEAT"
  | "ACTION_FINISHED"
  | "ACTION_FAILED"
  | "MEMORY_CREATED"
  | "MEMORY_UPDATED"
  | "MEMORY_CONFLICT";

export type AgentEvent = {
  id: string;
  type: EventType;
  timestamp: number;
  payload?: unknown;
  source: "user" | "system" | "agent";
};

/** Only these two events enter the model loop. All others are local notifications. */
export type TurnEvent = AgentEvent & {
  type: "USER_MESSAGE" | "AGENT_HEARTBEAT";
};

export function createEvent<T extends EventType>(
  type: T,
  source: AgentEvent["source"],
  payload?: unknown,
): AgentEvent & { type: T } {
  return {
    id: crypto.randomUUID(),
    type,
    timestamp: Date.now(),
    source,
    payload,
  };
}

export function userTextFromEvent(event: AgentEvent) {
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

type TraceActionInput = {
  id: string;
  eventId: string;
  actionType: string;
  timestamp: number;
  payloadJson?: string;
  success: boolean;
  error?: string;
};

export type TraceSink = {
  traceEvent: (event: AgentEvent) => Promise<unknown>;
  traceAction: (trace: TraceActionInput) => Promise<unknown>;
};

export function limitedJson(value: unknown, maxLength = 20_000) {
  const serialized = JSON.stringify(value);
  return serialized.length <= maxLength
    ? serialized
    : JSON.stringify({
        truncated: true,
        preview: serialized.slice(0, maxLength),
      });
}

/** Correlate actions, tool observations and failures with their originating event. */
export function createTurnTrace(event: TurnEvent, sink: TraceSink) {
  function action(
    actionType: string,
    payload: unknown,
    error?: string,
    timestamp = Date.now(),
  ) {
    return sink.traceAction({
      id: crypto.randomUUID(),
      eventId: event.id,
      actionType,
      timestamp,
      payloadJson: limitedJson(payload),
      success: error === undefined,
      error,
    });
  }

  function heartbeat(
    stage: string,
    payload: Record<string, unknown>,
    error?: string,
  ) {
    if (event.type === "AGENT_HEARTBEAT") {
      return action("heartbeat_" + stage, payload, error);
    }
  }

  function failed(reason: string, action?: string) {
    return sink.traceEvent(
      createEvent("ACTION_FAILED", "agent", {
        parentEventId: event.id,
        reason,
        action,
      }),
    );
  }

  return { action, heartbeat, failed };
}

export type TurnTrace = ReturnType<typeof createTurnTrace>;
