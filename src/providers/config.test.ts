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
} from "./config";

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
