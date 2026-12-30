import { useEffect, useState } from "react";
import {
  archiveMemory,
  consolidateMemories,
  deleteMemory,
  editMemory,
  getMemoryDetail,
  getMemoryViewer,
  pinMemory,
  restoreMemory,
} from "./manager";
import type {
  Memory,
  MemoryDetail,
  MemoryKind,
  MemoryStatus,
  MemoryViewerSnapshot,
} from "./types";
import { Icon } from "../settings/controls";

const kinds = {
  semantic: "事实与偏好",
  episodic: "经历",
  relationship: "关系",
};
const statuses = {
  active: "使用中",
  archived: "已归档",
  outdated: "已过期",
  merged: "已合并",
};
const date = (timestamp?: number) =>
  timestamp ? new Date(timestamp).toLocaleString() : "—";
const empty: MemoryViewerSnapshot = {
  memories: [],
  operations: [],
  counts: { active: 0, archived: 0, outdated: 0, merged: 0, total: 0 },
  policyVersion: "",
};

function Metadata({ detail }: { detail: MemoryDetail }) {
  const { memory: m, relations } = detail;
  return (
    <details>
      <summary>来源与关联</summary>
      <dl>
        <dt>来源</dt>
        <dd>
          {m.sourceType ?? "未知"} · {m.sourceRef ?? "—"}
        </dd>
        <dt>重要度 / 置信度</dt>
        <dd>
          {m.importance.toFixed(2)} / {m.confidence.toFixed(2)}
        </dd>
        <dt>创建于</dt>
        <dd>{date(m.createdAt)}</dd>
        <dt>更新于</dt>
        <dd>{date(m.updatedAt)}</dd>
        <dt>有效期</dt>
        <dd>
          {date(m.validFrom)} 至 {date(m.validTo)}
        </dd>
        <dt>关联</dt>
        <dd>
          {relations.length
            ? relations.map((r) => (
                <div key={r.sourceId + r.targetId + r.relation}>
                  {r.sourceId.slice(0, 8)} · {r.relation} →{" "}
                  {r.targetId.slice(0, 8)}
                </div>
              ))
            : "无"}
        </dd>
      </dl>
    </details>
  );
}

export function MemoryViewer({
  onError,
  previewMode = false,
}: {
  onError: (message?: string) => void;
  previewMode?: boolean;
}) {
  const [kind, setKind] = useState<MemoryKind | "">("");
  const [status, setStatus] = useState<MemoryStatus | "">("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [snapshot, setSnapshot] = useState<MemoryViewerSnapshot>();
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState<MemoryDetail>();
  const [edit, setEdit] = useState<Memory>();
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);

  useEffect(() => {
    if (previewMode) {
      setSnapshot(empty);
      return;
    }
    let current = true;
    void getMemoryViewer(
      {
        kind: kind || undefined,
        status: status || undefined,
        query: filter || undefined,
      },
      40,
    ).then(
      (next) => {
        if (!current) return;
        setSnapshot(next);
        setSelected((id) =>
          next.memories.some((m) => m.id === id) ? id : undefined,
        );
      },
      (e) => {
        if (current) onError(String(e));
      },
    );
    return () => {
      current = false;
    };
  }, [filter, kind, onError, previewMode, revision, status]);

  useEffect(() => {
    setDetail(undefined);
    setEdit(undefined);
    setDeleting(false);
    if (!selected) return;
    let current = true;
    void getMemoryDetail(selected).then(
      (next) => {
        if (current) setDetail(next);
      },
      (e) => {
        if (current) onError(String(e));
      },
    );
    return () => {
      current = false;
    };
  }, [selected, revision, onError]);

  async function mutate(action: () => Promise<unknown>, close = false) {
    setBusy(true);
    onError();
    try {
      await action();
      if (close) setSelected(undefined);
      refresh((v) => v + 1);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const counts = snapshot?.counts;
  const m = detail?.memory;
  return (
    <>
      <form
        className="memory-search"
        data-keep-settings={busy || !!edit}
        onSubmit={(e) => {
          e.preventDefault();
          setFilter(query.trim());
        }}
      >
        <input
          type="search"
          aria-label="搜索记忆"
          placeholder="搜索记忆…"
          maxLength={500}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!e.target.value) setFilter("");
          }}
        />
        <button className="primary">搜索</button>
        <select
          aria-label="记忆类型"
          value={kind}
          onChange={(e) => setKind(e.target.value as typeof kind)}
        >
          <option value="">全部类型</option>
          {Object.entries(kinds).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="记忆状态"
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
        >
          <option value="">全部状态 · {counts?.total ?? 0}</option>
          {Object.entries(statuses).map(([v, label]) => (
            <option key={v} value={v}>
              {label} · {counts?.[v as MemoryStatus] ?? 0}
            </option>
          ))}
        </select>
      </form>
      {snapshot &&
        (snapshot.memories.length === 0 ? (
          <div className="empty">
            <Icon name="book" size={36} />
            <h3>{counts?.total ? "没有符合条件的记忆" : "还没有长期记忆"}</h3>
            <p>
              {counts?.total
                ? "试试其他关键词或筛选条件。"
                : "聊天时可以说「记住，我喜欢清淡的咖啡」。"}
            </p>
          </div>
        ) : (
          <div className="group memory-list">
            {snapshot.memories.map((item) => (
              <article key={item.id}>
                <button
                  className="memory-entry"
                  disabled={busy}
                  aria-expanded={selected === item.id}
                  onClick={() =>
                    setSelected(selected === item.id ? undefined : item.id)
                  }
                >
                  <div>
                    <small>
                      {kinds[item.kind]} · {statuses[item.status]}{" "}
                      {item.pinned && " · 已置顶"}
                    </small>
                    <p>{item.content}</p>
                  </div>
                  <Icon
                    name={item.id === selected ? "down" : "right"}
                    size={16}
                  />
                </button>
                {detail && m && m.id === item.id && selected === item.id && (
                  <fieldset disabled={busy} className="memory-detail">
                    {edit ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const { content, kind, importance, confidence } =
                            edit;
                          void mutate(() =>
                            editMemory(m.id, {
                              content,
                              kind,
                              importance,
                              confidence,
                            }),
                          );
                        }}
                      >
                        <textarea
                          aria-label="记忆内容"
                          value={edit.content}
                          required
                          onChange={(e) =>
                            setEdit({ ...edit, content: e.target.value })
                          }
                        />
                        <div className="inline">
                          <label>
                            类型
                            <select
                              value={edit.kind}
                              onChange={(e) =>
                                setEdit({
                                  ...edit,
                                  kind: e.target.value as MemoryKind,
                                })
                              }
                            >
                              {Object.entries(kinds).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          </label>
                          {(["importance", "confidence"] as const).map((k) => (
                            <label key={k}>
                              {k === "importance" ? "重要度" : "置信度"}
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                max="1"
                                required
                                value={edit[k]}
                                onChange={(e) =>
                                  setEdit({
                                    ...edit,
                                    [k]: Number(e.target.value),
                                  })
                                }
                              />
                            </label>
                          ))}
                        </div>
                        <div className="inline">
                          <button
                            className="primary"
                            disabled={!edit.content.trim()}
                          >
                            保存更正
                          </button>
                          <button
                            type="button"
                            onClick={() => setEdit(undefined)}
                          >
                            取消
                          </button>
                        </div>
                      </form>
                    ) : deleting ? (
                      <div className="inline">
                        <strong>永久删除这条记忆？</strong>
                        <button onClick={() => setDeleting(false)}>取消</button>
                        <button
                          className="danger-text"
                          onClick={() =>
                            void mutate(() => deleteMemory(m.id), true)
                          }
                        >
                          确认删除
                        </button>
                      </div>
                    ) : (
                      <div className="inline">
                        <button onClick={() => setEdit(m)}>编辑</button>
                        <button
                          disabled={m.pinned}
                          onClick={() => void mutate(() => pinMemory(m.id))}
                        >
                          {m.pinned ? "已置顶" : "置顶"}
                        </button>
                        {m.status === "active" && (
                          <button
                            onClick={() =>
                              void mutate(() => archiveMemory(m.id))
                            }
                          >
                            归档
                          </button>
                        )}
                        {m.status === "archived" && (
                          <button
                            onClick={() =>
                              void mutate(() => restoreMemory(m.id))
                            }
                          >
                            恢复
                          </button>
                        )}
                        <button
                          className="danger-text"
                          onClick={() => setDeleting(true)}
                        >
                          删除
                        </button>
                      </div>
                    )}
                    <Metadata detail={detail} />
                  </fieldset>
                )}
              </article>
            ))}
          </div>
        ))}
      <details className="group">
        <summary>
          整理与操作记录<span>{counts?.active ?? 0} 条使用中</span>
        </summary>
        <div className="details-body">
          <button
            disabled={!counts?.active || busy}
            onClick={() => void mutate(consolidateMemories, true)}
          >
            合并重复记忆
          </button>
          {snapshot?.operations.map((op) => (
            <p key={op.id}>
              <time>{date(op.timestamp)}</time> · {op.operation} ·{" "}
              {op.reasonLabel} <code>{op.memoryId?.slice(0, 8)}</code>
            </p>
          ))}
        </div>
      </details>
    </>
  );
}
