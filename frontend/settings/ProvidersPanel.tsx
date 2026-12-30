import { useRef, useState } from "react";
import { Icon, Row, Toggle } from "../components/controls";
import { ModelDirectory } from "./ModelDirectory";
import { ModelSelector } from "./ModelSelector";
import {
  PRESETS,
  appendModels,
  createProviderFromPreset,
  deleteProvider,
  removeProviderCredential,
  replaceProviderCredential,
  saveProvider,
  setProviderCredential,
  setActiveModel,
  type ModelConfig,
  type ProviderCatalog,
  type ProviderConfig,
  type ProviderPreset,
  type RemoteModel,
} from "../api/providers";

type Props = {
  catalog: ProviderCatalog;
  onChange: (catalog: ProviderCatalog) => void;
  onError: (message?: string) => void;
  previewMode?: boolean;
  active: boolean;
};

// Keep edits local to this window until the user saves or adds models.
export function reconcileProviderCatalogDraft(
  current: ProviderCatalog,
  incoming: ProviderCatalog,
  dirty: boolean,
): ProviderCatalog {
  if (!dirty) return incoming;
  const drafts = current.providers.filter((p) => p.persisted === false);
  const savedIds = new Set(incoming.providers.map((p) => p.id));
  return {
    ...incoming,
    providers: [
      ...incoming.providers.map((p) => drafts.find((d) => d.id === p.id) ?? p),
      ...drafts.filter((p) => !savedIds.has(p.id)),
    ],
  };
}

function ProviderChoices({
  choose,
}: {
  choose: (preset: ProviderPreset) => void;
}) {
  return (
    <section className="provider-choices">
      <h2>选择连接方式</h2>
      <p>选择服务商后，勾选想在 Remi 使用的模型。</p>
      <div className="provider-grid">
        {(Object.keys(PRESETS) as ProviderPreset[]).map((p) => (
          <button key={p} onClick={() => choose(p)} data-provider={p}>
            <span className="provider-symbol">
              {p === "custom" ? (
                <Icon name="add" />
              ) : p === "codex" ? (
                "›_"
              ) : (
                PRESETS[p].displayName[0]
              )}
            </span>
            <span>
              <strong>
                {p === "qwen" ? "通义千问" : PRESETS[p].displayName}
              </strong>
              <small>
                {p === "codex"
                  ? "ChatGPT 登录"
                  : p === "custom"
                    ? "OpenAI 兼容接口"
                    : p === "qwen"
                      ? "Qwen · API Key"
                      : "API Key"}
              </small>
            </span>
            <Icon name="right" size={15} />
          </button>
        ))}
      </div>
    </section>
  );
}

export function ProvidersPanel({
  catalog,
  onChange,
  onError,
  previewMode = false,
  active,
}: Props) {
  const [drafts, setDrafts] = useState<ProviderConfig[]>([]);
  const [focus, setFocus] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  // undefined means a successful credential save. A user-cleared draft is "".
  const [keyInput, setKey] = useState<string>();
  const key = keyInput ?? "";
  const [editing, setEditing] = useState<string>();
  const [confirm, setConfirm] = useState<"provider" | "key">();
  const [notice, setNotice] = useState("");
  const savedList = useRef<HTMLDivElement>(null);
  const { providers } = reconcileProviderCatalogDraft(
    { providers: drafts },
    catalog,
    drafts.length > 0,
  );
  const provider =
    providers.find((p) => p.id === focus) ??
    providers.find((p) => p.id === catalog.activeProviderId) ??
    providers[0];
  const stored = catalog.providers.find((p) => p.id === provider?.id);
  const codex = provider?.type === "codex";
  const dirty = provider?.persisted === false || Boolean(key.trim());
  const hasKey = !!stored?.credentialConfigured;
  const hasModels = catalog.providers.some(
    (p) => p.enabled && p.models.some((m) => m.enabled),
  );

  function select(id?: string) {
    setFocus(id);
    setKey("");
    setEditing(undefined);
    setConfirm(undefined);
    setChoosing(false);
    setNotice("");
    onError();
  }
  function discard(id: string) {
    setDrafts((prev) => prev.filter((p) => p.id !== id));
  }
  function draft(next: ProviderConfig) {
    setNotice("");
    setDrafts((prev) => [
      ...prev.filter((p) => p.id !== next.id),
      { ...next, persisted: false },
    ]);
  }
  function update(patch: Partial<ProviderConfig>) {
    draft({ ...provider, ...patch });
  }
  function editModel(id: string, patch?: Partial<ModelConfig>) {
    update({
      models: provider.models.flatMap((m) =>
        m.id !== id ? [m] : patch ? [{ ...m, ...patch }] : [],
      ),
    });
  }
  function add(preset: ProviderPreset) {
    const existing =
      preset === "codex" && providers.find((p) => p.type === "codex");
    if (existing) {
      select(existing.id);
      return;
    }
    const next = createProviderFromPreset(preset);
    const name = next.displayName;
    for (
      let i = 2;
      providers.some((p) => p.displayName === next.displayName);
      i++
    )
      next.displayName = name + " " + i;
    draft(next);
    select(next.id);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    onError();
    setNotice("");
    try {
      await action();
      setConfirm(undefined);
      return true;
    } catch (e) {
      onError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function persist(activateId?: string, additions: RemoteModel[] = []) {
    const id = provider.id;
    const models = appendModels(provider.models, additions).map((m) => ({
      ...m,
      modelId: m.modelId.trim(),
      displayName: m.displayName.trim() || m.modelId.trim(),
    }));
    if (
      !provider.displayName.trim() ||
      (!codex && !provider.baseUrl.trim()) ||
      models.some((m) => !m.modelId)
    )
      throw Error("请先填写服务商名称、接口地址和模型 ID。");
    if (new Set(models.map((m) => m.modelId)).size !== models.length)
      throw Error("列表中有重复的模型 ID，请先修改。");
    if (provider.persisted === false || additions.length) {
      const saved = await saveProvider({
        ...provider,
        models,
        displayName: provider.displayName.trim(),
        baseUrl: provider.baseUrl.trim(),
      });
      onChange(saved);
      discard(id);
    }
    if (!codex && key.trim()) {
      const save = hasKey ? replaceProviderCredential : setProviderCredential;
      onChange(await save(id, key.trim()));
      setKey(undefined);
    }
    if (activateId) onChange(await setActiveModel(id, activateId));
    setFocus(id);
    setEditing(undefined);
    if (additions.length) {
      requestAnimationFrame(() =>
        savedList.current?.scrollIntoView({ block: "nearest" }),
      );
      setNotice(
        "已添加 " +
          (models.length - provider.models.length) +
          " 个模型。" +
          (catalog.activeModelId ? "" : "请在可用列表中选择默认模型。"),
      );
    }
  }
  async function remove() {
    if (confirm === "key") {
      onChange(await removeProviderCredential(provider.id));
      setKey("");
    } else {
      if (stored) onChange(await deleteProvider(provider.id));
      discard(provider.id);
      select();
    }
  }

  return (
    <fieldset
      className="provider-settings"
      disabled={busy}
      data-keep-settings={busy || drafts.length > 0 || !!key.trim()}
    >
      {hasModels && (
        <div className="group">
          <Row title="默认模型">
            <ModelSelector
              catalog={catalog}
              onChange={(next) => {
                select(next.activeProviderId);
                onChange(next);
              }}
              onError={onError}
            />
          </Row>
        </div>
      )}
      {providers.length > 0 && (
        <div className="provider-tabs">
          {providers.map((p) => (
            <button
              key={p.id}
              aria-pressed={!choosing && p.id === provider.id}
              onClick={() => {
                if (choosing || p.id !== provider.id) select(p.id);
              }}
            >
              {p.displayName || "未命名"}
              {p.persisted === false ? " ·" : ""}
            </button>
          ))}
          <button onClick={() => setChoosing(!choosing)}>
            {!choosing && <Icon name="add" size={15} />}
            {choosing ? "返回" : "添加服务商"}
          </button>
        </div>
      )}
      {choosing || !provider ? (
        <ProviderChoices choose={add} />
      ) : (
        <>
          <div className="group provider-card">
            {codex ? (
              <div className="codex-hint">
                <strong>通过 Codex 使用 ChatGPT</strong>
                <p>
                  优先使用本机 Codex
                  的登录，聊天和主动发言使用该账号的额度。移除连接不会退出
                  Codex。
                </p>
              </div>
            ) : (
              <>
                <Row title="接口地址">
                  <input
                    aria-label="接口地址"
                    type="url"
                    spellCheck={false}
                    readOnly={hasKey}
                    value={provider.baseUrl}
                    title={hasKey ? "移除密钥后可修改地址" : undefined}
                    placeholder="https://your-provider.com/v1"
                    onChange={(e) => {
                      setKey("");
                      update({ baseUrl: e.target.value });
                    }}
                  />
                </Row>
                <Row title="API Key">
                  <input
                    aria-label="API Key"
                    type="password"
                    autoComplete="new-password"
                    disabled={!provider.baseUrl.trim()}
                    placeholder={
                      hasKey
                        ? "已保存，输入新密钥可替换"
                        : "输入密钥自动获取模型，免密接口可留空"
                    }
                    value={key}
                    onChange={(e) => {
                      setFocus(provider.id);
                      setNotice("");
                      setKey(e.target.value);
                    }}
                  />
                </Row>
              </>
            )}
            <details className="provider-options">
              <summary>
                连接设置<span>{provider.enabled ? "已启用" : "已停用"}</span>
              </summary>
              <Row title="名称">
                <input
                  aria-label="服务商名称"
                  value={provider.displayName}
                  onChange={(e) => update({ displayName: e.target.value })}
                />
              </Row>
              <Toggle
                label="启用服务商"
                checked={provider.enabled}
                onChange={(enabled) => update({ enabled })}
              />
              {!codex && (
                <div className="field-row">
                  <small>
                    添加或保存后，密钥写入仅当前用户可读写的本地明文文件。
                    {hasKey && "更换接口前请先移除密钥。"}
                  </small>
                  {hasKey && (
                    <button
                      className="danger-text"
                      onClick={() => {
                        setFocus(provider.id);
                        setConfirm("key");
                      }}
                    >
                      移除密钥
                    </button>
                  )}
                </div>
              )}
            </details>
          </div>
          <ModelDirectory
            key={provider.id}
            provider={provider}
            apiKey={keyInput}
            hasSavedKey={hasKey}
            active={active && !previewMode}
            busy={busy}
            onAdd={(items) => run(() => persist(undefined, items))}
          />
          {notice && (
            <p role="status" className="model-notice">
              {notice}
            </p>
          )}
          <div ref={savedList} className="group available-list">
            <h2>
              可用列表<small> · {provider.models.length}</small>
            </h2>
            {!provider.models.length && (
              <p>勾选或手动添加模型后，即可设为默认。</p>
            )}
            {provider.models.map((m) => {
              const current =
                catalog.activeProviderId === provider.id &&
                catalog.activeModelId === m.id;
              return (
                <div key={m.id} className="saved-model">
                  <div className="section-heading">
                    <div>
                      <strong>{m.displayName || m.modelId}</strong>
                      {m.modelId !== m.displayName && (
                        <small>{m.modelId}</small>
                      )}
                    </div>
                    <div className="inline">
                      {!m.enabled ? (
                        <small>已停用</small>
                      ) : current ? (
                        <span className="current-model">默认</span>
                      ) : (
                        <button
                          disabled={
                            previewMode ||
                            !provider.enabled ||
                            !m.modelId.trim()
                          }
                          onClick={() => void run(() => persist(m.id))}
                        >
                          {dirty ? "保存并设为默认" : "设为默认"}
                        </button>
                      )}
                      <button
                        aria-expanded={editing === m.id}
                        onClick={() =>
                          setEditing(editing === m.id ? undefined : m.id)
                        }
                      >
                        {editing === m.id ? "收起" : "编辑"}
                      </button>
                    </div>
                  </div>
                  {editing === m.id && (
                    <div className="model-fields">
                      <div className="inline">
                        <label>
                          模型 ID
                          <input
                            value={m.modelId}
                            readOnly={codex}
                            onChange={(e) =>
                              editModel(m.id, { modelId: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          显示名称
                          <input
                            value={m.displayName}
                            placeholder="默认使用模型 ID"
                            onChange={(e) =>
                              editModel(m.id, { displayName: e.target.value })
                            }
                          />
                        </label>
                      </div>
                      <div className="section-heading">
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={m.enabled}
                            onChange={(e) =>
                              editModel(m.id, { enabled: e.target.checked })
                            }
                          />
                          启用
                        </label>
                        <button
                          className="danger-text"
                          onClick={() => editModel(m.id)}
                        >
                          移除模型
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {confirm ? (
            <div role="alert" className="section-heading">
              <strong>
                确认移除
                {confirm === "key" ? "已保存的 API Key" : provider.displayName}
                ？
              </strong>
              <div className="inline">
                <button onClick={() => setConfirm(undefined)}>取消</button>
                <button
                  className="danger-text"
                  onClick={() => void run(remove)}
                >
                  确认移除
                </button>
              </div>
            </div>
          ) : (
            <div className="section-heading">
              <button
                className="danger-text"
                disabled={hasKey}
                title={hasKey ? "请先移除密钥" : undefined}
                onClick={() => {
                  if (stored) setConfirm("provider");
                  else {
                    discard(provider.id);
                    select();
                  }
                }}
              >
                {stored ? "移除服务商" : "放弃新增"}
              </button>
              <button
                className="primary"
                disabled={previewMode || !dirty}
                onClick={() => void run(() => persist())}
              >
                {busy ? "保存中…" : dirty ? "保存设置" : "已保存"}
              </button>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
