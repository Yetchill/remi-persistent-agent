import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";

export type ModelConfig = {
  id: string;
  displayName: string;
  modelId: string;
  enabled: boolean;
  persisted?: boolean;
};

export type ProviderConfig = {
  id: string;
  displayName: string;
  type: "openai-compatible" | "codex";
  baseUrl: string;
  enabled: boolean;
  credentialConfigured: boolean;
  models: ModelConfig[];
  persisted?: boolean;
};

export type ProviderCatalog = {
  providers: ProviderConfig[];
  activeProviderId?: string;
  activeModelId?: string;
};

export function activeSelection(catalog: ProviderCatalog) {
  const provider = catalog.providers.find(
    (item) => item.id === catalog.activeProviderId,
  );
  const model = provider?.models.find(
    (item) => item.id === catalog.activeModelId,
  );
  return { provider, model };
}

export type ProviderPreset =
  "openai" | "deepseek" | "qwen" | "kimi" | "custom" | "codex";

export const PRESETS: Record<
  ProviderPreset,
  { displayName: string; baseUrl: string }
> = {
  openai: { displayName: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  deepseek: { displayName: "DeepSeek", baseUrl: "https://api.deepseek.com" },
  qwen: {
    displayName: "Qwen",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  },
  kimi: { displayName: "Kimi", baseUrl: "https://api.moonshot.cn/v1" },
  codex: { displayName: "Codex", baseUrl: "" },
  custom: { displayName: "自定义接口", baseUrl: "" },
};

export const PROVIDER_CATALOG_CHANGED = "provider-catalog-changed";

export function createProviderFromPreset(
  preset: ProviderPreset,
): ProviderConfig {
  const values = PRESETS[preset];
  return {
    id: crypto.randomUUID(),
    displayName: values.displayName,
    type: preset === "codex" ? "codex" : "openai-compatible",
    baseUrl: values.baseUrl,
    enabled: true,
    credentialConfigured: false,
    persisted: false,
    models: [],
  };
}

function normalizeCatalog(catalog: ProviderCatalog): ProviderCatalog {
  return {
    ...catalog,
    providers: catalog.providers.map((provider) => ({
      ...provider,
      persisted: true,
      models: provider.models.map((model) => ({ ...model, persisted: true })),
    })),
  };
}

async function publishCatalog(promise: Promise<ProviderCatalog>) {
  const catalog = normalizeCatalog(await promise);
  await emit(PROVIDER_CATALOG_CHANGED, catalog);
  return catalog;
}

export function getProviderCatalog() {
  return invoke<ProviderCatalog>("get_provider_catalog").then(normalizeCatalog);
}

export function saveProvider(provider: ProviderConfig) {
  return publishCatalog(
    invoke<ProviderCatalog>("save_provider", {
      provider,
    }),
  );
}

export function setProviderCredential(providerId: string, apiKey: string) {
  return publishCatalog(
    invoke<ProviderCatalog>("set_provider_credential", { providerId, apiKey }),
  );
}

export function replaceProviderCredential(providerId: string, apiKey: string) {
  return publishCatalog(
    invoke<ProviderCatalog>("replace_provider_credential", {
      providerId,
      apiKey,
    }),
  );
}

export function removeProviderCredential(providerId: string) {
  return publishCatalog(
    invoke<ProviderCatalog>("remove_provider_credential", { providerId }),
  );
}

export function deleteProvider(providerId: string) {
  return publishCatalog(
    invoke<ProviderCatalog>("delete_provider", { providerId }),
  );
}

export function setActiveModel(providerId: string, modelId: string) {
  return publishCatalog(
    invoke<ProviderCatalog>("set_active_model", { providerId, modelId }),
  );
}

export type RemoteModel = { id: string; name: string; isDefault: boolean };
export type ModelDirectory = {
  status: "api" | "chatgpt" | "signed-out" | "other" | "missing";
  models: RemoteModel[];
};

export async function discoverModels(
  provider: Pick<ProviderConfig, "id" | "type" | "baseUrl">,
  key: string,
  login = false,
): Promise<ModelDirectory> {
  if (provider.type === "codex")
    return invoke<ModelDirectory>("codex_models", { login });
  const models = await invoke<RemoteModel[]>("list_provider_models", {
    providerId: provider.id,
    baseUrl: provider.baseUrl.trim(),
    apiKey: key.trim() || undefined,
  });
  return { status: "api", models };
}

export function cancelCodexLogin() {
  return invoke<void>("cancel_codex_login");
}

export function appendModels(
  saved: ModelConfig[],
  additions: RemoteModel[],
): ModelConfig[] {
  const known = new Set(saved.map((m) => m.modelId.trim()));
  const combined = [...saved];
  for (const item of additions) {
    const modelId = item.id.trim();
    if (!modelId || known.has(modelId)) continue;
    known.add(modelId);
    combined.push({
      id: crypto.randomUUID(),
      modelId,
      displayName: item.name.trim() || modelId,
      enabled: true,
      persisted: false,
    });
  }
  return combined;
}
