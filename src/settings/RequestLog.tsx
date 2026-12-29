import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { Icon, Toggle } from "./controls";

type RequestSummary = {
  id: string;
  timestamp: number;
  eventType: string;
  model: string;
  provider: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  success: boolean;
  error?: string;
  hasBody: boolean;
};
type Log = { logBodies: boolean; entries: RequestSummary[] };

function formatJson(value: string | null) {
  if (!value) return "无响应正文";
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

function RequestDetail({ id }: { id: string }) {
  const [detail, setDetail] = useState<string>();
  useEffect(() => {
    let current = true;
    void invoke<[string, string | null]>("request_detail", { id }).then(
      ([request, response]) => {
        if (current)
          setDetail(
            "请求\n" +
              formatJson(request) +
              "\n\n响应\n" +
              formatJson(response),
          );
      },
      (e) => {
        if (current) setDetail(String(e));
      },
    );
    return () => {
      current = false;
    };
  }, [id]);
  return <pre>{detail ?? "读取中…"}</pre>;
}

export function RequestLog({
  onError,
  previewMode,
}: {
  onError: (message?: string) => void;
  previewMode: boolean;
}) {
  const [log, setLog] = useState<Log>({ logBodies: false, entries: [] });
  const [selected, setSelected] = useState<string>();
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(
    async (command?: string, args?: Record<string, unknown>) => {
      if (previewMode) return;
      setBusy(true);
      onError();
      try {
        if (command) await invoke(command, args);
        setLog(await invoke<Log>("request_log"));
        setClearing(false);
        setSelected(undefined);
      } catch (e) {
        onError(String(e));
      } finally {
        setBusy(false);
      }
    },
    [onError, previewMode],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <div className="details-body">
      <fieldset disabled={busy || previewMode}>
        <Toggle
          label="本次运行记录正文"
          checked={log.logBodies}
          onChange={(enabled) => void refresh("set_log_bodies", { enabled })}
        />
        <p>
          默认只记模型、耗时、用量和结果。开启后，新请求的对话、记忆和回复会保存在本机。重启后停止记录正文，已存日志仍会保留。
        </p>
        <div className="inline">
          <button onClick={() => void refresh()}>
            <Icon name="refresh" size={15} />
            刷新
          </button>
          {!clearing ? (
            <button
              disabled={!log.entries.length}
              className="danger-text"
              onClick={() => setClearing(true)}
            >
              清空请求日志
            </button>
          ) : (
            <>
              <button onClick={() => setClearing(false)}>取消</button>
              <button
                className="danger-text"
                onClick={() => void refresh("clear_request_log")}
              >
                确认清空全部请求日志
              </button>
            </>
          )}
        </div>
      </fieldset>
      {clearing && (
        <p role="alert">
          将删除所有历史请求及响应，包括 50 条以前的日志。对话和长期记忆会保留。
        </p>
      )}
      {!log.entries.length && <p>暂无请求记录</p>}
      {log.entries.map((row) => (
        <article key={row.id} className="request-entry">
          <div className="section-heading">
            <strong>{row.model}</strong>
            <span className={row.success ? "" : "danger-text"}>
              {row.success ? "成功" : "失败"} · {row.latencyMs} ms
            </span>
          </div>
          <small>
            {new Date(row.timestamp).toLocaleString()} · {row.provider} ·{" "}
            {row.eventType === "AGENT_HEARTBEAT" ? "主动聊天" : "对话"}
          </small>
          <div className="section-heading">
            <small>
              输入 {row.inputTokens ?? "—"} / 输出 {row.outputTokens ?? "—"}{" "}
              Token
            </small>
            {row.hasBody && (
              <button
                onClick={() =>
                  setSelected(selected === row.id ? undefined : row.id)
                }
              >
                {selected === row.id ? "收起" : "查看正文"}
              </button>
            )}
          </div>
          {row.error && <p className="danger-text">{row.error}</p>}
          {row.id === selected && <RequestDetail id={row.id} />}
        </article>
      ))}
    </div>
  );
}
