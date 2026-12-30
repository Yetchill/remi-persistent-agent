// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { ModelDirectory } from "./ModelDirectory";
import { createProviderFromPreset } from "../api/providers";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn() }));

let box: HTMLDivElement;
let root: Root;
const provider = createProviderFromPreset("openai");
const add = vi.fn().mockResolvedValue(true);
const model = (id: string) => ({ id, name: id, isDefault: false });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  invoke.mockReset().mockResolvedValue(undefined);
  add.mockClear();
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function render(key: string | undefined, active = true, saved = false) {
  await act(async () =>
    root.render(
      <ModelDirectory
        provider={provider}
        apiKey={key}
        hasSavedKey={saved}
        active={active}
        busy={false}
        onAdd={add}
      />,
    ),
  );
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function click(text: string) {
  const btn = Array.from(box.querySelectorAll("button")).find(
    (b) => b.textContent === text,
  );
  expect(btn).toBeDefined();
  await act(async () => btn?.click());
}

it("debounces typing, rejects obsolete responses and adds checked rows only", async () => {
  let complete!: (rows: unknown[]) => void;
  invoke
    .mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    )
    .mockResolvedValueOnce([model("current-a"), model("current-b")]);
  await render("a");
  await tick(150);
  await render("ab");
  await tick(800);
  expect(invoke).toHaveBeenCalledOnce();
  await render("new");
  await tick(800);
  await act(async () => complete([model("stale")]));
  expect(box.textContent).not.toContain("stale");
  const boxes = box.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
  expect(boxes).toHaveLength(2);
  await act(async () => boxes[1].click());
  await click("添加到可用列表");
  expect(add).toHaveBeenCalledExactlyOnceWith([model("current-b")]);
});

it("never requests a hidden or empty form, and supports existing saved keys on open", async () => {
  invoke.mockResolvedValue([]);
  await render("draft", false);
  await tick(1000);
  await render("");
  await tick(1000);
  expect(invoke).not.toHaveBeenCalled();
  await render("", true, true);
  await tick(200);
  expect(invoke).toHaveBeenCalledOnce();
  expect(box.textContent).toContain("未返回可见模型");
  expect(box.querySelector(".manual-model")).not.toBeNull();
});

it("allows a custom ID even if the provider cannot list models", async () => {
  invoke.mockRejectedValueOnce("HTTP 404");
  await render("test");
  await tick(800);
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("HTTP 404");
  const input = box.querySelector<HTMLInputElement>(".manual-model input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "my-custom");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("添加自定义");
  expect(add).toHaveBeenCalledExactlyOnceWith([model("my-custom")]);
});

it("reuses a successful lookup on save, but discards it if a draft key is manually cleared", async () => {
  invoke
    .mockResolvedValueOnce([model("first")])
    .mockResolvedValueOnce([model("replacement")])
    .mockResolvedValueOnce([model("saved")]);
  await render("input");
  await tick(800);
  await render(undefined, true, true);
  await tick(800);
  expect(invoke).toHaveBeenCalledOnce();
  expect(box.textContent).toContain("first");
  await render("new-key", true, true);
  await tick(800);
  expect(box.textContent).toContain("replacement");
  await render("", true, true);
  await tick(200);
  expect(box.textContent).toContain("saved");
  expect(box.textContent).not.toContain("replacement");
});

it("requests OAuth only on click and cancels when leaving the panel", async () => {
  const preset = createProviderFromPreset("codex");
  const show = async (active: boolean) =>
    act(async () =>
      root.render(
        <ModelDirectory
          provider={preset}
          hasSavedKey={false}
          active={active}
          busy={false}
          onAdd={add}
        />,
      ),
    );
  invoke
    .mockResolvedValueOnce({ status: "signed-out", models: [] })
    .mockReturnValueOnce(new Promise(() => {}));
  await show(true);
  await tick(150);
  expect(invoke.mock.calls).toEqual([["codex_models", { login: false }]]);
  expect(box.querySelector("input[type=password]")).toBeNull();
  await click("使用 ChatGPT 登录");
  expect(invoke).toHaveBeenLastCalledWith("codex_models", { login: true });
  await show(false);
  expect(invoke).toHaveBeenLastCalledWith("cancel_codex_login");
});
