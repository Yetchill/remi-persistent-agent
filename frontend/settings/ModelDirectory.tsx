import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../components/controls";
import {
  discoverModels,
  cancelCodexLogin,
  type ModelDirectory as Listing,
  type RemoteModel,
  type ProviderConfig,
} from "../api/providers";

type Props = {
  provider: ProviderConfig;
  apiKey?: string;
  hasSavedKey: boolean;
  active: boolean;
  busy: boolean;
  onAdd: (models: RemoteModel[]) => Promise<boolean>;
};

function address(raw: string) {
  try {
    const url = new URL(raw);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return;
    return url;
  } catch {
    return;
  }
}

export function canAutoFetch(url: URL) {
  return (
    url.protocol === "https:" ||
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

export function ModelDirectory({
  provider,
  apiKey,
  hasSavedKey,
  active,
  busy,
  onAdd,
}: Props) {
  const { id, type, baseUrl } = provider;
  const codex = type === "codex";
  const useStoredKey = !apiKey?.trim() && hasSavedKey;
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"refresh" | "login">();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [custom, setCustom] = useState("");
  const epoch = useRef(0);
  const login = useRef(false);
  const debounce = useRef<number>(undefined);
  const url = useMemo(() => address(baseUrl), [baseUrl]);
  const canRequest = active && (codex || !!url);
  const refresh = useCallback(
    async (signIn = false) => {
      window.clearTimeout(debounce.current);
      if (!canRequest || login.current) return;
      const request = ++epoch.current;
      setError("");
      setPending(signIn ? "login" : "refresh");
      login.current = signIn;
      try {
        const result = await discoverModels(
          { id, type, baseUrl },
          apiKey ?? "",
          signIn,
        );
        if (request !== epoch.current) return;
        const ids = new Set(result.models.map((m) => m.id));
        setSelected((prev) => new Set([...prev].filter((v) => ids.has(v))));
        setListing(result);
      } catch (e) {
        if (request === epoch.current) setError(String(e));
      } finally {
        if (request === epoch.current) {
          login.current = false;
          setPending(undefined);
        }
      }
    },
    [id, type, baseUrl, apiKey, canRequest],
  );

  useEffect(() => {
    // Reuse a successful lookup when that exact draft key was just persisted.
    if (
      canRequest &&
      useStoredKey &&
      apiKey === undefined &&
      listing?.status === "api" &&
      !error &&
      !pending
    )
      return;
    setListing(undefined);
    setError("");
    setSelected(new Set());
    setFilter("");
    setPending(undefined);
    if (
      canRequest &&
      (codex || (url && canAutoFetch(url) && (apiKey?.trim() || useStoredKey)))
    ) {
      debounce.current = window.setTimeout(
        () => void refresh(),
        apiKey?.trim() ? 750 : 100,
      );
    }
    return () => {
      window.clearTimeout(debounce.current);
      epoch.current++;
      if (login.current) {
        login.current = false;
        void cancelCodexLogin().catch(() => {});
      }
    };
  }, [canRequest, codex, url, apiKey, useStoredKey, refresh]);

  const saved = new Set(provider.models.map((model) => model.modelId.trim()));
  const all = listing?.models ?? [];
  const q = filter.trim().toLowerCase();
  const shown = all.filter(
    (m) =>
      !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
  );
  const available = shown.filter((m) => !saved.has(m.id));
  const additions = all.filter((m) => selected.has(m.id) && !saved.has(m.id));
  const allChecked =
    available.length > 0 && available.every((m) => selected.has(m.id));
  function check(items: RemoteModel[], value: boolean) {
    const next = new Set(selected);
    for (const m of items) {
      if (value) next.add(m.id);
      else next.delete(m.id);
    }
    setSelected(next);
  }
  async function addCustom() {
    const id = custom.trim();
    if (
      !active ||
      busy ||
      !id ||
      saved.has(id) ||
      (codex ? listing?.status !== "chatgpt" : !url)
    )
      return;
    if (await onAdd([{ id, name: id, isDefault: false }])) setCustom("");
  }
  const connected = listing?.status === "chatgpt" || listing?.status === "api";
  const needLogin =
    listing?.status === "signed-out" || listing?.status === "other";
  return (
    <section
      className="group catalog"
      aria-label="模型目录"
      data-keep-settings={
        !!custom.trim() || selected.size > 0 || pending === "login"
      }
    >
      <div className="section-heading">
        <h2>模型目录{all.length > 0 && <small> · {all.length}</small>}</h2>
        {pending === "login" ? (
          <button
            onClick={() =>
              void cancelCodexLogin().catch((e) => setError(String(e)))
            }
          >
            取消登录
          </button>
        ) : (
          <button
            disabled={!canRequest || !!pending}
            onClick={() => void refresh()}
          >
            <Icon name="refresh" size={15} />
            {pending ? "获取中…" : listing || error ? "刷新" : "获取模型"}
          </button>
        )}
      </div>
      <div aria-live="polite">
        {error ? (
          <p role="alert" className="danger-text">
            {error}
          </p>
        ) : pending === "login" ? (
          <p>请在浏览器完成 ChatGPT 授权，登录后会自动载入模型。</p>
        ) : pending && !listing ? (
          <p>正在获取模型列表…</p>
        ) : needLogin ? (
          <div className="login-callout">
            <p>
              {listing?.status === "other"
                ? "Codex CLI 当前使用其他登录方式。继续会切换本机 Codex 的登录。"
                : "通过本机 Codex CLI 登录，无需填写 API Key。"}
            </p>
            <button
              className="primary"
              disabled={!canRequest || !!pending}
              onClick={() => void refresh(true)}
            >
              使用 ChatGPT 登录
            </button>
          </div>
        ) : listing?.status === "missing" ? (
          <p>未找到 Codex CLI。安装后点击「刷新」，也可以选择 API 接口。</p>
        ) : listing?.status === "chatgpt" && all.length > 0 ? (
          <p>已连接本机 ChatGPT 账号，以下为 Codex 返回的可选模型。</p>
        ) : connected && !all.length ? (
          <p>服务商未返回可见模型，可在下方手动添加。</p>
        ) : listing?.status === "api" ? (
          <p>
            请选择支持对话的模型。{apiKey?.trim() && "添加时会保存当前密钥。"}
          </p>
        ) : !codex && !listing ? (
          <p>
            {!url
              ? "先填好 OpenAI 兼容接口地址。"
              : !canAutoFetch(url)
                ? "该接口使用明文 HTTP，请确认地址可信后手动获取。"
                : "填写 API Key 后自动获取，免密接口可直接点「获取模型」。"}
          </p>
        ) : null}
      </div>
      {all.length > 0 && (
        <>
          <div className="directory-search">
            <input
              type="search"
              aria-label="搜索模型"
              placeholder="搜索模型名称或 ID"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button
              disabled={!available.length}
              onClick={() => check(available, !allChecked)}
            >
              {allChecked ? "取消全选" : q ? "全选结果" : "全选"}
            </button>
          </div>
          <div className="directory-results" aria-label="服务商返回的模型">
            {!shown.length && <p>没有匹配的模型。</p>}
            {shown.map((m) => {
              const exists = saved.has(m.id);
              return (
                <label key={m.id} className="checkbox directory-option">
                  <input
                    type="checkbox"
                    checked={exists || selected.has(m.id)}
                    disabled={exists}
                    onChange={(e) => check([m], e.currentTarget.checked)}
                  />
                  <span>
                    {m.name}
                    {m.name !== m.id && <small>{m.id}</small>}
                  </span>
                  {exists ? (
                    <small>已添加</small>
                  ) : m.isDefault ? (
                    <small>服务商推荐</small>
                  ) : null}
                </label>
              );
            })}
          </div>
          <div className="section-heading">
            <small>
              {q ? "匹配 " + shown.length + " 个 · " : ""}已选{" "}
              {additions.length} 个
            </small>
            <button
              className="primary"
              disabled={busy || !additions.length || !active || !!pending}
              onClick={async () => {
                if (await onAdd(additions)) setSelected(new Set());
              }}
            >
              添加到可用列表
            </button>
          </div>
        </>
      )}
      {(!codex || listing?.status === "chatgpt") && (
        <form
          className="manual-model"
          onSubmit={(e) => {
            e.preventDefault();
            void addCustom();
          }}
        >
          <input
            aria-label="自定义模型 ID"
            spellCheck={false}
            placeholder="手动输入模型 ID"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
          <button
            type="submit"
            disabled={
              !active ||
              busy ||
              (!codex && !url) ||
              !custom.trim() ||
              saved.has(custom.trim())
            }
          >
            <Icon name="add" size={15} />
            {custom.trim() && saved.has(custom.trim())
              ? "已添加"
              : "添加自定义"}
          </button>
        </form>
      )}
    </section>
  );
}
