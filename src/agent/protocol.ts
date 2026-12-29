export function hasToolMarkup(text: string) {
  return /<\/?(?:skill_call|tool_call|function_call|parameter|invoke|tool_calls)\b/i.test(
    text,
  );
}

/** Recognize internal protocol text before it reaches a bubble or later chat context. */
export function isProtocolText(text: string) {
  return (
    hasToolMarkup(text) ||
    /\[(?:SKILL OBSERVATION|SKILL STEP NORMALIZED)\]/i.test(text) ||
    /["'](?:skillId|skill_call|tool_calls|actions)["']\s*:/.test(text)
  );
}

/**
 * Some providers emit one XML skill invocation despite the JSON contract.
 * Accept only a complete call with flat named parameters. The result still
 * goes through the JSON action validator and SkillRegistry permissions.
 */
export function readSkillMarkup(text: string) {
  if (
    !/^<skill_call\s/.test(text) ||
    text.length > 24_000 ||
    /<!|<\?/.test(text) ||
    typeof DOMParser === "undefined"
  )
    return;
  const root = new DOMParser().parseFromString(
    text,
    "application/xml",
  ).documentElement;
  if (
    root.tagName !== "skill_call" ||
    root.attributes.length !== 1 ||
    !root.hasAttribute("id")
  )
    return;

  const input: Record<string, unknown> = {};
  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()) continue;
    if (
      !(node instanceof Element) ||
      node.tagName !== "parameter" ||
      node.attributes.length !== 1 ||
      node.childElementCount > 0
    )
      return;
    const name = node.getAttribute("name");
    if (!name || !/^[a-zA-Z]\w*$/.test(name) || name in input) return;
    const value = node.textContent?.trim() ?? "";
    // Textual identifiers and note contents retain their leading zeros.
    input[name] =
      name === "limit" && /^\d+$/.test(value) ? Number(value) : value;
  }
  return { type: "skill_call", skillId: root.getAttribute("id"), input };
}
