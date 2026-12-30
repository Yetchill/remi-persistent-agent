import { invoke } from "@tauri-apps/api/core";
import type { HeartbeatTriggerEvent } from "../windows/events";
import type { ConversationMessage } from "./history";
import type { PetActivity } from "./petState";

// Only fields consumed by the desktop. Python owns validation and execution.
type DisplayAction =
  | { type: "speak"; text: string }
  | { type: "set_activity"; activity: PetActivity }
  | {
      type:
        | "wander"
        | "sleep"
        | "wake"
        | "remember"
        | "set_mood"
        | "set_goal"
        | "noop";
    };

type Effect = { action: DisplayAction; message?: ConversationMessage };

/** The service already committed the turn. Only replay its UI effects, never its tools. */
export function createAgentClient(
  onMessage: (message: ConversationMessage) => void,
  onActionExecuted?: (
    action: DisplayAction,
    proactive: boolean,
  ) => void | Promise<void>,
) {
  async function present(effects: Effect[], proactive: boolean) {
    for (const { action, message } of effects) {
      if (message) onMessage(message);
      await onActionExecuted?.(action, proactive);
    }
  }
  return {
    async handleUserMessage(text: string) {
      await present(await invoke<Effect[]>("chat", { text }), false);
    },
    async recordAgentHeartbeat(trigger: HeartbeatTriggerEvent) {
      await present(
        await invoke<Effect[]>("heartbeat", {
          source: trigger.source,
          force: import.meta.env.DEV && trigger.gateMode === "force_speak",
        }),
        true,
      );
    },
    recordAppStarted: () => invoke<void>("app_started"),
    recordAppClosing: () => invoke<void>("app_closing"),
    recordPetClick: () => invoke<void>("pet_click"),
    recordPetDrag: () => invoke<void>("pet_drag"),
    clearRecentConversation: () => invoke<void>("clear_current_conversation"),
  };
}
