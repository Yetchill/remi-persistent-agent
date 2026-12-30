import { expect, it, vi } from "vitest";
import { createAgentClient } from "./agent";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("presents committed messages and actions without running frontend tools", async () => {
  const message = { id: "m", role: "assistant", content: "收到", timestamp: 1 };
  const action = { type: "speak", text: "收到" };
  const onMessage = vi.fn();
  const onAction = vi.fn();
  const client = createAgentClient(onMessage, onAction);
  vi.mocked(invoke)
    .mockResolvedValueOnce([{ action, message }])
    .mockResolvedValueOnce([]);
  await client.handleUserMessage("测试");
  await client.recordAgentHeartbeat({
    source: "manual",
    gateMode: "production",
  });
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["chat", { text: "测试" }],
    ["heartbeat", { source: "manual", force: false }],
  ]);
  expect(onMessage).toHaveBeenCalledWith(message);
  expect(onAction).toHaveBeenCalledOnce();
  expect(onAction).toHaveBeenCalledWith(action, false);
});

it("marks proactive effects separately from user replies", async () => {
  const action = { type: "speak", text: "早上好" };
  const onAction = vi.fn();
  vi.mocked(invoke).mockResolvedValueOnce([{ action }]);
  await createAgentClient(vi.fn(), onAction).recordAgentHeartbeat({
    source: "scheduler",
    gateMode: "production",
  });
  expect(onAction).toHaveBeenCalledWith(action, true);
});
