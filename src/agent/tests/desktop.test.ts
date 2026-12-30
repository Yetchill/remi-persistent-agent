import { expect, it, vi } from "vitest";
import { createDesktopRuntime } from "../../windows/agent";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("presents committed messages and actions without running frontend tools", async () => {
  const message = { id: "m", role: "assistant", content: "收到", timestamp: 1 };
  const action = { type: "speak", text: "收到" };
  const onMessage = vi.fn();
  const onAction = vi.fn();
  const runtime = createDesktopRuntime(onMessage, onAction);
  vi.mocked(invoke)
    .mockResolvedValueOnce([{ action, message }])
    .mockResolvedValueOnce([]);
  await runtime.handleUserMessage("测试");
  await runtime.recordAgentHeartbeat({
    source: "manual",
    gateMode: "production",
  });
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["chat", { text: "测试" }],
    ["heartbeat", { source: "manual", force: false }],
  ]);
  expect(onMessage).toHaveBeenCalledWith(
    message,
    expect.objectContaining({ type: "USER_MESSAGE" }),
  );
  expect(onAction).toHaveBeenCalledOnce();
  expect(onAction).toHaveBeenCalledWith(
    expect.objectContaining({ type: "USER_MESSAGE" }),
    action,
  );
});

it("keeps the original tool names and permissions in the shared catalog", async () => {
  const { getBuiltinSkillCatalog } = await import("../../skills/builtins");
  const { default: catalog } = await import("../../../remi/prompts/tools.json");
  const permissions = (rows: { id: string; permission: string }[]) =>
    Object.fromEntries(rows.map(({ id, permission }) => [id, permission]));
  expect(permissions(catalog)).toEqual(permissions(getBuiltinSkillCatalog()));
});
