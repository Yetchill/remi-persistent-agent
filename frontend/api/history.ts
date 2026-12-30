import { invoke } from "@tauri-apps/api/core";

export type ConversationMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
};

function hasToolMarkup(text: string) {
  // Reject partial wrappers as well. A nested JSON parameter is never a standalone action.
  return /<\/?\s*(?:[|｜]{1,2}DSML|(?:skill_call|tool_call|function_call|parameter|invoke|tool_calls)\b)/i.test(
    text,
  );
}

/** Recognize internal protocol text before it reaches a bubble or later chat context. */
function isProtocolText(text: string) {
  return (
    hasToolMarkup(text) ||
    /\[(?:SKILL OBSERVATION|SKILL STEP NORMALIZED)\]/i.test(text) ||
    /["'](?:skillId|skill_call|tool_calls|actions)["']\s*:/.test(text)
  );
}

export async function getRecentMessages() {
  const history = await invoke<ConversationMessage[]>("get_recent_messages", {
    limit: 12,
  });
  // Older versions stored unparsed tool calls as assistant speech. Never replay
  // those calls or display them again. Keep the original local history intact.
  return history.filter(
    ({ role, content }) => role !== "assistant" || !isProtocolText(content),
  );
}
