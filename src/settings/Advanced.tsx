import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ProfileControls } from "../profile/ProfileControls";
import { getBuiltinSkillCatalog } from "../skills/builtins";
import {
  AGENT_HEARTBEAT_FINISHED,
  RUN_AGENT_HEARTBEAT,
} from "../windows/events";
import { subscriptions } from "../windows/subscriptions";
import { Icon, Range, Row, Toggle } from "./controls";
import {
  getHeartbeatDiagnostics,
  getRuntimeOverview,
  type AppSettings,
  type HeartbeatDiagnostics,
  type RuntimeOverview,
} from "./settings";
import { RequestLog } from "./RequestLog";

const skills = getBuiltinSkillCatalog();
const groups: Record<string, string> = {
  time: "日期与时间",
  memory: "记忆",
  relationship: "关系",
  notes: "笔记",
  tasks: "日程",
  reminder: "提醒",
  todo: "待办",
  companion: "角色",
  diagnostics: "诊断",
};
type PanelProps = { onError: (message?: string) => void; previewMode: boolean };

function Fold({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="group" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {title}
        <span>{hint}</span>
      </summary>
      {open && children}
    </details>
  );
}

function Skills() {
  return (
    <div className="details-body">
      <p>
        在聊天中直接提出需求，例如「明天早上九点提醒我开会」。主动聊天只会使用只读工具。
      </p>
      {Object.entries(groups).map(([key, name]) => (
        <div key={key} className="tool-group">
          <strong>{name}</strong>
          <div>
            {skills
              .filter((s) => s.id.startsWith(key + "."))
              .map((s) => (
                <div key={s.id}>
                  <span>{s.name}</span>
                  <code>{s.id}</code>
                  <small>{s.heartbeatAvailable ? "只读" : "本地写入"}</small>
                </div>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Diagnostics({ onError, previewMode }: PanelProps) {
  const [status, setStatus] = useState<HeartbeatDiagnostics>();
  const [overview, setOverview] = useState<RuntimeOverview>();
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => {
    if (previewMode) return;
    void Promise.all([getHeartbeatDiagnostics(), getRuntimeOverview()]).then(
      ([d, o]) => {
        setStatus(d);
        setOverview(o);
        setBusy(d.inFlight);
      },
      (e) => onError(String(e)),
    );
  }, [onError, previewMode]);
  useEffect(() => {
    refresh();
    if (previewMode) return;
    const { track, dispose } = subscriptions();
    track(() => listen(AGENT_HEARTBEAT_FINISHED, refresh));
    return dispose;
  }, [previewMode, refresh]);

  async function run(gateMode: "production" | "force_speak") {
    setBusy(true);
    try {
      await emitTo("pet-window", RUN_AGENT_HEARTBEAT, {
        source: "manual",
        gateMode,
      });
    } catch (e) {
      setBusy(false);
      onError(String(e));
    }
  }
  return (
    <div className="details-body">
      <div className="inline">
        <button
          disabled={previewMode || busy}
          onClick={() => void run("production")}
        >
          {busy ? "运行中…" : "检查一次主动聊天"}
        </button>
        <button onClick={refresh} disabled={previewMode}>
          <Icon name="refresh" size={15} />
          刷新
        </button>
      </div>
      <p>手动检查也遵循勿扰和频率设置，条件满足时会请求当前模型。</p>
      {status && (
        <dl>
          <dt>后台调度</dt>
          <dd>{status.schedulerRunning ? "运行中" : "已停止"}</dd>
          <dt>下次检查</dt>
          <dd>
            {status.nextHeartbeatAt
              ? new Date(status.nextHeartbeatAt).toLocaleString()
              : "未安排"}
          </dd>
          <dt>最近结果</dt>
          <dd>{status.lastBlockReason || status.lastResult || "暂无"}</dd>
          <dt>本小时主动发言</dt>
          <dd>{status.proactiveMessagesThisHour} 次</dd>
          <dt>长期记忆</dt>
          <dd>{overview?.memoryCount} 条</dd>
          <dt>事件与动作</dt>
          <dd>{overview?.traceCount} 条</dd>
        </dl>
      )}
      <details>
        <summary>详细状态</summary>
        <pre>
          {JSON.stringify(
            {
              heartbeat: status,
              pet: overview?.petState,
              lastAction: overview?.lastProactiveAction,
            },
            null,
            2,
          )}
        </pre>
      </details>
      {import.meta.env.DEV && !previewMode && (
        <div className="inline">
          <button disabled={busy} onClick={() => void run("force_speak")}>
            测试模型发言
          </button>
          <button
            onClick={() =>
              void invoke("open_speech_bubble", {
                text: "气泡可以正常显示。",
                durationMs: 5000,
                source: "user_conversation",
              }).catch((e) => onError(String(e)))
            }
          >
            测试气泡
          </button>
        </div>
      )}
    </div>
  );
}

export function Advanced({
  settings: s,
  save,
  onError,
  visible,
  previewMode,
}: PanelProps & {
  settings: AppSettings;
  save: (patch: Partial<AppSettings>) => void;
  visible: boolean;
}) {
  return (
    <>
      <h2>功能与数据</h2>
      <Fold title="内置工具" hint={skills.length + " 项"}>
        <Skills />
      </Fold>
      <Fold title="角色档案" hint="备份与导入">
        <ProfileControls onError={onError} previewMode={previewMode} />
      </Fold>
      <Fold title="主动聊天" hint="频率与上限">
        <div className="details-body">
          <Toggle
            label="后台定时检查"
            checked={s.agentHeartbeat}
            onChange={(agentHeartbeat) =>
              save({
                agentHeartbeat,
                proactiveInteraction: agentHeartbeat || s.proactiveInteraction,
              })
            }
          />
          {s.heartbeatDevMode ? (
            <Range
              label="检查间隔"
              min={10}
              max={30}
              step={5}
              value={s.agentHeartbeatIntervalSeconds}
              unit=" 秒"
              onChange={(agentHeartbeatIntervalSeconds) =>
                save({ agentHeartbeatIntervalSeconds })
              }
            />
          ) : (
            <Range
              label="检查间隔"
              min={10}
              max={120}
              step={5}
              value={Math.round(s.agentHeartbeatIntervalSeconds / 60)}
              unit=" 分钟"
              onChange={(v) => save({ agentHeartbeatIntervalSeconds: v * 60 })}
            />
          )}
          <Range
            label="基础冷却时间"
            min={5}
            max={240}
            step={5}
            value={s.proactiveCooldownMinutes}
            unit=" 分钟"
            onChange={(proactiveCooldownMinutes) =>
              save({ proactiveCooldownMinutes })
            }
          />
          <Row title="每小时发言上限">
            <select
              aria-label="每小时发言上限"
              value={s.maxProactiveMessagesPerHour}
              onChange={(e) =>
                save({ maxProactiveMessagesPerHour: Number(e.target.value) })
              }
            >
              {Array.from({ length: 11 }, (_, i) => (
                <option value={i} key={i}>
                  {i ? i + " 次" : "不主动发言"}
                </option>
              ))}
            </select>
          </Row>
          {import.meta.env.DEV && (
            <Toggle
              label="开发模式加速"
              checked={s.heartbeatDevMode}
              onChange={(heartbeatDevMode) =>
                save({
                  heartbeatDevMode,
                  agentHeartbeatIntervalSeconds: heartbeatDevMode ? 20 : 600,
                })
              }
            />
          )}
        </div>
      </Fold>
      <h2>运行与调试</h2>
      <Fold title="运行诊断" hint="后台调度与消息投递">
        {visible && <Diagnostics onError={onError} previewMode={previewMode} />}
      </Fold>
      <Fold title="请求日志" hint="最近 50 条">
        {visible && <RequestLog onError={onError} previewMode={previewMode} />}
      </Fold>
    </>
  );
}
