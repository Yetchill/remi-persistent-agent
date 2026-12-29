import { isProtocolText } from "../agent/protocol";
import { invoke } from "@tauri-apps/api/core";
import { HISTORY_LIMIT, type ConversationMessage } from "../agent/context";

export function persistWorkingMessage(message: ConversationMessage) {
  return invoke<void>("persist_message", { message });
}

export async function getRecentWorkingMessages(limit = HISTORY_LIMIT) {
  const history = await invoke<ConversationMessage[]>("get_recent_messages", {
    limit,
  });
  // Older versions stored unparsed tool calls as assistant speech. Never replay
  // those calls or display them again. Keep the original local history intact.
  return history.filter(
    ({ role, content }) => role !== "assistant" || !isProtocolText(content),
  );
}

export function clearCurrentConversation() {
  return invoke<number>("clear_current_conversation");
}
