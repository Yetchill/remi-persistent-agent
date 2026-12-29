/** Only the current user message can be attributed to the user verbatim. */
export function groundMemory(
  content: unknown,
  requestedSource: unknown,
  userText?: string,
) {
  if (requestedSource === "user_explicit" && userText?.trim()) {
    return { content: userText.trim(), sourceType: "user_explicit" } as const;
  }
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("content must be a non-empty string");
  }
  return { content: content.trim(), sourceType: "agent_inferred" } as const;
}
