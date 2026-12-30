import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  emit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ emit: mocks.emit }));

import {
  removeProviderCredential,
  replaceProviderCredential,
  saveProvider,
  type ProviderCatalog,
} from "./providers";

const catalog: ProviderCatalog = {
  providers: [
    {
      id: "provider-1",
      displayName: "Provider",
      type: "openai-compatible",
      baseUrl: "https://example.test/v1",
      enabled: true,
      credentialConfigured: true,
      models: [
        {
          id: "model-1",
          displayName: "Updated Model",
          modelId: "updated-model",
          enabled: true,
        },
      ],
    },
  ],
};

describe("Provider credential command boundaries", () => {
  beforeEach(() => {
    mocks.invoke.mockReset().mockResolvedValue(catalog);
    mocks.emit.mockClear();
  });

  it("saves model metadata without sending an API Key sentinel", async () => {
    await saveProvider(catalog.providers[0]);

    expect(mocks.invoke).toHaveBeenCalledWith("save_provider", {
      provider: catalog.providers[0],
    });
    expect(JSON.stringify(mocks.invoke.mock.calls[0])).not.toContain("apiKey");
  });

  it("uses explicit replace and remove commands for credential lifecycle", async () => {
    await replaceProviderCredential("provider-1", "temporary-input");
    await removeProviderCredential("provider-1");

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
      "replace_provider_credential",
      "remove_provider_credential",
    ]);
  });
});

import {
  appendModels,
  createProviderFromPreset,
  discoverModels,
} from "./providers";

describe("model directory", () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.emit.mockClear();
  });
  it("can list a draft provider without persisting a provider or its draft key", async () => {
    const draft = createProviderFromPreset("custom");
    expect(draft.baseUrl).toBe("");
    draft.baseUrl = "http://localhost:11434/v1";
    mocks.invoke.mockResolvedValueOnce([
      { id: "local", name: "Local", isDefault: false },
    ]);
    const list = await discoverModels(draft, "  demo-key  ");
    expect(list.models[0].id).toBe("local");
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(
      "list_provider_models",
      { providerId: draft.id, baseUrl: draft.baseUrl, apiKey: "demo-key" },
    );
    expect(mocks.emit).not.toHaveBeenCalled();
  });
  it("does not substitute a placeholder when querying a stored key", async () => {
    const preset = createProviderFromPreset("openai");
    mocks.invoke.mockResolvedValueOnce([]);
    await discoverModels(preset, "");
    expect(mocks.invoke).toHaveBeenCalledWith("list_provider_models", {
      providerId: preset.id,
      baseUrl: preset.baseUrl,
      apiKey: undefined,
    });
  });
  it("only starts OAuth explicitly and never passes API credentials to Codex", async () => {
    const preset = createProviderFromPreset("codex");
    expect(preset.baseUrl).toBe("");
    expect(preset.type).toBe("codex");
    await discoverModels(preset, "must-not-cross");
    await discoverModels(preset, "", true);
    expect(mocks.invoke.mock.calls).toEqual([
      ["codex_models", { login: false }],
      ["codex_models", { login: true }],
    ]);
  });
  it("adds selected IDs once and preserves local identity, disabled flags and aliases", () => {
    const saved = [
      { id: "saved", modelId: "a", displayName: "My label", enabled: false },
    ];
    const more = ["a", "b", " b ", "custom/1", ""].map((id) => ({
      id,
      name: id,
      isDefault: false,
    }));
    const result = appendModels(saved, more);
    expect(result.map((m) => m.modelId)).toEqual(["a", "b", "custom/1"]);
    expect(result[0]).toBe(saved[0]);
    expect(result[0].enabled).toBe(false);
    expect(saved).toHaveLength(1);
  });
});
