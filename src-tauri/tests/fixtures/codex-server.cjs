#!/usr/bin/env node
// Local protocol fixture. No credentials, network, tools, or model calls.
const assert = require("node:assert/strict");
const input = require("node:readline").createInterface({
  input: process.stdin,
});
const emit = (message) => console.log(JSON.stringify(message));
const scope = { threadId: "thread", turnId: "turn" };
let initialized = false;
input.on("line", (line) => {
  const { method, id, params } = JSON.parse(line);
  const ok = (result) => emit({ id, result });
  if (method === "initialize") return ok({});
  if (method === "initialized") {
    initialized = true;
    return;
  }
  assert.ok(initialized);
  if (method === "account/read") return ok({ account: { type: "chatgpt" } });
  if (method === "model/list")
    return ok(
      params.cursor
        ? { data: [{ model: "another" }] }
        : { data: [{ model: "local-model" }], nextCursor: "page2" },
    );
  if (method === "thread/start") {
    assert.equal(params.approvalPolicy, "never");
    assert.equal(params.sandbox, "read-only");
    assert.equal(params.modelProvider, "openai");
    assert.equal(params.model, "local-model");
    assert.equal(params.ephemeral, true);
    assert.equal(params.developerInstructions, "Local persona");
    return ok({
      thread: { id: "thread" },
      modelProvider: "openai",
      approvalPolicy: "never",
      sandbox: { type: "readOnly" },
    });
  }
  assert.equal(method, "turn/start");
  assert.equal(params.threadId, "thread");
  assert.deepEqual(JSON.parse(params.input[0].text), [
    { role: "user", content: "测试消息" },
  ]);
  ok({ turn: { id: "turn" } });
  const reply = { actions: [{ type: "speak", text: "测试成功" }] };
  emit({
    method: "item/completed",
    params: {
      ...scope,
      item: {
        type: "agentMessage",
        text: JSON.stringify(reply),
        phase: "final_answer",
      },
    },
  });
  emit({
    method: "item/completed",
    params: {
      ...scope,
      item: { type: "agentMessage", text: "unrelated", phase: "commentary" },
    },
  });
  emit({
    method: "thread/tokenUsage/updated",
    params: {
      ...scope,
      tokenUsage: { total: { inputTokens: 42, outputTokens: 9 } },
    },
  });
  emit({
    method: "turn/completed",
    params: { threadId: "thread", turn: { id: "turn", status: "completed" } },
  });
});
