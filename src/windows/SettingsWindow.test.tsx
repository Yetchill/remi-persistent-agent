// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../settings/settings";
import { SettingsWindow } from "./SettingsWindow";

const { destroy, invoke, nativeClose } = vi.hoisted(() => ({
  destroy: vi.fn().mockResolvedValue(undefined),
  invoke: vi.fn(),
  nativeClose: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
  emitTo: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    destroy,
    isVisible: async () => true,
    onCloseRequested: nativeClose,
    onFocusChanged: async () => () => {},
  }),
}));
vi.mock("../pet/PetPackPanel", () => ({
  PetPackPanel: ({ save }: { save: (partial: object) => void }) => (
    <button id="change" onClick={() => save({ petName: "test" })}>
      change
    </button>
  ),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_app_settings") return DEFAULT_SETTINGS;
    if (cmd === "get_pet_state") return { opacity: 1 };
    if (cmd === "get_provider_catalog") return { providers: [] };
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});
const click = async (selector: string) =>
  act(async () => {
    container.querySelector<HTMLButtonElement>(selector)!.click();
  });
it("waits for automatic saves before releasing the WebView on native close", async () => {
  await act(async () => root.render(<SettingsWindow />));
  let finish!: () => void;
  const pending = new Promise<typeof DEFAULT_SETTINGS>((resolve) => {
    finish = () => resolve(DEFAULT_SETTINGS);
  });
  invoke.mockResolvedValueOnce(DEFAULT_SETTINGS).mockReturnValueOnce(pending);
  await click("#change");
  const preventDefault = vi.fn();
  await act(async () => {
    nativeClose.mock.calls[0][0]({ preventDefault });
  });
  expect(preventDefault).toHaveBeenCalled();
  expect(destroy).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(destroy).toHaveBeenCalledOnce();
});
it("opens directly on the requested model page and hides rather than dropping a draft", async () => {
  history.replaceState(null, "/", "/?section=model");
  await act(async () => root.render(<SettingsWindow />));
  expect(container.querySelector("h1")?.textContent).toBe("模型连接");
  await click('[data-provider="openai"]');
  await click('[aria-label="关闭设置"]');
  expect(invoke).toHaveBeenCalledWith("hide_current_window");
  expect(destroy).not.toHaveBeenCalled();
});
it("releases the window with no draft", async () => {
  await act(async () => root.render(<SettingsWindow />));
  await click('[aria-label="关闭设置"]');
  expect(destroy).toHaveBeenCalledOnce();
});
