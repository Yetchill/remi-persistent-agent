import { walkStepMs } from "../pet/motion";
import { listen } from "@tauri-apps/api/event";
import { subscriptions } from "../windows/subscriptions";
import { useRef, useState, useEffect } from "react";
import { PetPackPanel } from "../pet/PetPackPanel";
import { MemoryViewer } from "../memory/MemoryViewer";
import { activeSelection, type ProviderCatalog } from "../providers/config";
import { ProvidersPanel } from "../providers/ProvidersPanel";
import { SoulEditor } from "../soul/SoulEditor";
import { Advanced } from "./Advanced";
import { Flower, Icon, Row, Range, Toggle } from "./controls";
import type { AppSettings } from "./settings";

const pages = [
  ["portrait", "桌面形象"],
  ["chat", "互动偏好"],
  ["book", "记忆管理"],
  ["model", "模型连接"],
  ["sliders", "高级设置"],
] as const;

type SettingsProps = {
  settings: AppSettings;
  save: (patch: Partial<AppSettings>) => void;
  opacity: number;
  onOpacity: (v: number) => void;
  catalog: ProviderCatalog;
  onCatalogChange: (catalog: ProviderCatalog) => void;
  onError: (message?: string) => void;
  previewMode: boolean;
  visible: boolean;
  close: () => void;
};

export function SettingsPanel(props: SettingsProps) {
  const {
    catalog,
    onCatalogChange,
    onError,
    previewMode,
    close,
    visible,
    settings,
    save,
  } = props;
  const [section, navigate] = useState<(typeof pages)[number][0]>(() =>
    new URLSearchParams(window.location.search).get("section") === "model"
      ? "model"
      : "portrait",
  );
  const scroll = useRef<HTMLDivElement>(null);
  const { model: active } = activeSelection(catalog);
  function go(page: typeof section) {
    navigate(page);
    onError();
    scroll.current?.scrollTo({ top: 0 });
  }
  useEffect(() => {
    if (previewMode) return;
    const { track, dispose } = subscriptions();
    track(() => listen("show-model-settings", () => go("model")));
    return dispose;
  }, [previewMode]);
  return (
    <>
      <aside className="sidebar" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <Flower />
          Remi
        </div>
        <nav aria-label="设置导航">
          {pages.map(([id, label]) => (
            <button
              key={id}
              aria-current={section === id ? "page" : undefined}
              onClick={() => go(id)}
            >
              <Icon name={id} size={19} />
              {label}
            </button>
          ))}
        </nav>
        <button className="model-link" onClick={() => go("model")}>
          <i data-online={!!active} />
          <span>{active?.displayName || "尚未选择模型"}</span>
          <Icon name="right" size={13} />
        </button>
      </aside>
      <div className="content-pane">
        <header className="titlebar" data-tauri-drag-region>
          <h1 data-tauri-drag-region>
            {pages.find(([id]) => section === id)?.[1]}
          </h1>
          <button className="icon-button" onClick={close} aria-label="关闭设置">
            <Icon name="close" size={20} />
          </button>
        </header>
        <div ref={scroll} className="page-scroll">
          {section === "portrait" && visible && <PetPackPanel {...props} />}
          {section === "chat" && (
            <Interaction
              settings={settings}
              save={save}
              onError={onError}
              previewMode={previewMode}
            />
          )}
          {section === "book" && (
            <MemoryViewer onError={onError} previewMode={previewMode} />
          )}
          <div hidden={section !== "model"}>
            <ProvidersPanel
              active={visible && section === "model"}
              catalog={catalog}
              onChange={onCatalogChange}
              onError={onError}
              previewMode={previewMode}
            />
          </div>
          {section === "sliders" && (
            <Advanced
              settings={settings}
              save={save}
              onError={onError}
              visible={visible}
              previewMode={previewMode}
            />
          )}
        </div>
      </div>
    </>
  );
}

function Interaction({
  settings: s,
  save,
  onError,
  previewMode,
}: Pick<SettingsProps, "settings" | "save" | "onError" | "previewMode">) {
  const enabled = s.agentHeartbeat && s.proactiveInteraction;
  return (
    <>
      <div className="group">
        <Toggle
          label="主动聊天"
          hint="偶尔主动说句话，聊天和休息时保持安静。"
          checked={enabled}
          onChange={(on) =>
            save({ agentHeartbeat: on, proactiveInteraction: on })
          }
        />
        {enabled && (
          <Row title="聊天频率">
            <div className="segments" aria-label="聊天频率">
              {(["low", "normal", "high"] as const).map((v, i) => (
                <button
                  key={v}
                  aria-pressed={s.proactiveFrequency === v}
                  onClick={() => save({ proactiveFrequency: v })}
                >
                  {["偶尔", "适中", "经常"][i]}
                </button>
              ))}
            </div>
          </Row>
        )}
        <Toggle
          label="勿扰模式"
          hint="暂停主动聊天。已设置的提醒仍会按时出现。"
          checked={s.doNotDisturb}
          onChange={(doNotDisturb) => save({ doNotDisturb })}
        />
        <Toggle
          label="定时安静"
          checked={s.quietHoursEnabled}
          onChange={(quietHoursEnabled) => save({ quietHoursEnabled })}
        />
        {s.quietHoursEnabled && (
          <Row title="安静时段">
            <div className="inline">
              <input
                type="time"
                aria-label="开始时间"
                value={s.quietHoursStart}
                onChange={(e) =>
                  e.target.value && save({ quietHoursStart: e.target.value })
                }
              />
              至
              <input
                type="time"
                aria-label="结束时间"
                value={s.quietHoursEnd}
                onChange={(e) =>
                  e.target.value && save({ quietHoursEnd: e.target.value })
                }
              />
            </div>
          </Row>
        )}
      </div>
      <div className="group">
        <Toggle
          label="自动散步"
          hint="关闭后停在原处，仍然可以拖动和互动。"
          checked={s.autoWander}
          onChange={(autoWander) => save({ autoWander })}
        />
        {s.autoWander && (
          <>
            <Range
              label="散步间隔"
              min={20}
              max={120}
              step={5}
              value={s.wanderIntervalSeconds}
              unit=" 秒"
              onChange={(wanderIntervalSeconds) =>
                save({ wanderIntervalSeconds })
              }
            />
            <Row
              title="移动速度"
              hint={"每步约 " + walkStepMs(s.movementSpeed) / 1000 + " 秒"}
            >
              <div className="segments">
                {(["slow", "normal", "fast"] as const).map((v, i) => (
                  <button
                    key={v}
                    aria-pressed={s.movementSpeed === v}
                    onClick={() => save({ movementSpeed: v })}
                  >
                    {["悠闲", "正常", "轻快"][i]}
                  </button>
                ))}
              </div>
            </Row>
          </>
        )}
      </div>
      <details className="group">
        <summary>
          <Icon name="pencil" />
          性格与说话方式
        </summary>
        <SoulEditor onError={onError} previewMode={previewMode} />
      </details>
    </>
  );
}
