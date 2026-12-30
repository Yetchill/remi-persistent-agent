export function hasToolMarkup(text: string) {
  // Reject partial wrappers as well. A nested JSON parameter is never a standalone action.
  return /<\/?\s*(?:[|｜]{1,2}DSML|(?:skill_call|tool_call|function_call|parameter|invoke|tool_calls)\b)/i.test(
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
 * Accept only whole, well-formed tool messages. A rejected wrapper cannot
 * fall through to speech or execute an embedded JSON fragment.
 */
export function readSkillMarkup(text: string) {
  if (
    text.length > 24_000 ||
    /<!|<\?/.test(text) ||
    typeof DOMParser === "undefined"
  )
    return;
  const marker = /^<(｜｜DSML｜｜|\|\|DSML\|\|) calls>/.exec(text)?.[1];
  if (!marker && !/^<skill_call\s/.test(text)) return;
  if (marker) {
    // The prefix must match on every tag. An unmarked XML fragment inside
    // a provider wrapper must never become an executable call.
    const prefix = marker + " ";
    if (!text.endsWith(`</${prefix}calls>`)) return;
    for (const tag of text.split("<").slice(1)) {
      if (!tag.startsWith(prefix) && !tag.startsWith("/" + prefix)) return;
    }
    text = text.replaceAll("<" + prefix, "<").replaceAll("</" + prefix, "</");
  }
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const root = doc.documentElement;
  if (doc.querySelector("parsererror")) return;
  if (!marker) {
    if (
      root.tagName !== "skill_call" ||
      root.attributes.length !== 1 ||
      !root.hasAttribute("id")
    )
      return;
    const input = parameters(root, false);
    if (input)
      return { type: "skill_call", skillId: root.getAttribute("id"), input };
    return;
  }
  if (root.tagName !== "calls" || root.attributes.length) return;
  const actions = [];
  for (const node of root.childNodes) {
    if (blank(node)) continue;
    if (
      !(node instanceof Element) ||
      node.tagName !== "invoke" ||
      node.attributes.length !== 1
    )
      return;
    const call = decodeInvocation(node);
    if (!call) return;
    actions.push(call);
  }
  if (actions.length) return { actions };
}

// A named tool may carry flat parameters or one object named input.
// The generic skill_call wrapper requires both skillId and input.
function decodeInvocation(node: Element) {
  const name = node.getAttribute("name");
  const params = parameters(node, true);
  if (!name || !params) return;
  const wrapped = name === "skill_call";
  const skillId = wrapped ? params.skillId : name;
  if (typeof skillId !== "string" || !/^[a-zA-Z][\w.-]{0,119}$/.test(skillId))
    return;
  if (wrapped && !("input" in params)) return;
  if ("input" in params && Object.keys(params).length !== (wrapped ? 2 : 1))
    return;
  const input = "input" in params ? params.input : params;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => key in Object.prototype)
  )
    return;
  return { type: "skill_call", skillId, input };
}

function blank(node: Node) {
  return node.nodeType === Node.TEXT_NODE && !node.textContent?.trim();
}

function parameters(element: Element, typed: boolean) {
  const input: Record<string, unknown> = {};
  for (const node of element.childNodes) {
    if (blank(node)) continue;
    if (
      !(node instanceof Element) ||
      node.tagName !== "parameter" ||
      node.attributes.length !== (typed ? 2 : 1) ||
      node.childNodes.length > 1 ||
      node.childElementCount
    )
      return;
    const name = node.getAttribute("name");
    if (!name || !/^[a-zA-Z]\w*$/.test(name) || name in input) return;
    const value = node.textContent?.trim() ?? "";
    if (!typed) {
      input[name] =
        name === "limit" && /^\d+$/.test(value) ? Number(value) : value;
    } else if (node.getAttribute("string") === "true") {
      input[name] = value;
    } else if (node.getAttribute("string") === "false") {
      try {
        input[name] = JSON.parse(value) as unknown;
      } catch {
        return;
      }
    } else return;
  }
  return input;
}
