import { invoke } from "@tauri-apps/api/core";
import type { FinalAction } from "../agent/actions";
import type { ConversationMessage } from "../agent/context";
import { createEvent } from "../agent/events";
import type { AgentHeartbeatTrigger } from "../agent/heartbeat";
import type { RuntimeDependencies } from "../agent/runtime";

type Effect = { action: FinalAction; message?: ConversationMessage };

/** The service already committed the turn. Only replay its UI effects, never its tools. */
export function createDesktopRuntime(
  onMessage: RuntimeDependencies["onMessage"],
  onActionExecuted?: RuntimeDependencies["onActionExecuted"],
) {
  async function present(effects: Effect[], proactive: boolean) {
    const event = proactive
      ? createEvent("AGENT_HEARTBEAT", "agent")
      : createEvent("USER_MESSAGE", "user");
    for (const { action, message } of effects) {
      if (message) onMessage(message, event);
      await onActionExecuted?.(event, action);
    }
  }
  return {
    async handleUserMessage(text: string) {
      await present(await invoke<Effect[]>("chat", { text }), false);
    },
    async recordAgentHeartbeat(trigger: AgentHeartbeatTrigger) {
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
    recordPetDrag: (_position: { x: number; y: number }) =>
      invoke<void>("pet_drag"),
    clearRecentConversation: () => invoke<void>("clear_current_conversation"),
  };
}
