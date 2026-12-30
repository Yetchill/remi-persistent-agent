import { usePetPack } from "./usePetPack";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import {
  activatePetPack,
  importPetPack,
  listPetPacks,
  onPetPackChanged,
  type PetPackCatalog,
} from "../api/packs";
import { builtinPack } from "./assets";
import { PetArtwork } from "./PetArtwork";
import { POSE_LABELS, type PetVisualState } from "./animation";
import { Icon, Range, Row } from "../components/controls";
import type { AppSettings } from "../api/settings";
import { subscriptions } from "../windows/subscriptions";

const poses = Object.keys(POSE_LABELS) as PetVisualState[];
const initial = { activePetPackId: builtinPack.id, packs: [builtinPack] };

export function PetPackPanel({
  settings,
  save,
  opacity,
  onOpacity,
  onError,
  previewMode,
}: {
  settings: AppSettings;
  save: (patch: Partial<AppSettings>) => void;
  opacity: number;
  onOpacity: (v: number) => void;
  onError: (error?: string) => void;
  previewMode: boolean;
}) {
  const [catalog, setCatalog] = useState<PetPackCatalog>(initial);
  const [id, setId] = useState(initial.activePetPackId);
  const [pose, setPose] = useState<PetVisualState>("idle");
  const [alpha, setAlpha] = useState(opacity);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const importer = useRef<HTMLDetailsElement>(null);
  const selected = catalog.packs.find((p) => p.id === id);
  const pack = usePetPack(selected, onError);
  const choices =
    selected?.source === "imported"
      ? poses.filter((p) => selected.states[p]?.length)
      : poses;

  useEffect(() => setAlpha(opacity), [opacity]);
  useEffect(() => {
    if (previewMode) return;
    const { track, dispose } = subscriptions();
    let current = true;
    const load = () =>
      void listPetPacks().then(
        (next) => {
          if (current) {
            setCatalog(next);
            setId(next.activePetPackId);
          }
        },
        (e) => onError(String(e)),
      );
    load();
    track(() => onPetPackChanged(load));
    track(() =>
      getCurrentWindow().onDragDropEvent(({ payload }) => {
        setDragging(payload.type === "enter" || payload.type === "over");
        if (payload.type === "drop" && payload.paths[0]) {
          setPath(payload.paths[0]);
          if (importer.current) {
            importer.current.open = true;
            importer.current.scrollIntoView({ block: "end" });
          }
        }
      }),
    );
    return () => {
      current = false;
      dispose();
    };
  }, [previewMode, onError]);

  useEffect(() => setPose("idle"), [selected]);

  async function changePack(importing: boolean) {
    setBusy(true);
    onError();
    try {
      if (importing) {
        const imported = await importPetPack(path.trim());
        setCatalog(await listPetPacks());
        setId(imported.id);
        setPath("");
        if (importer.current) importer.current.open = false;
      } else setCatalog(await activatePetPack(id));
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function step(delta: number) {
    setPose(
      choices[
        (choices.indexOf(pose) + delta + choices.length) % choices.length
      ],
    );
  }
  const active = selected?.id === catalog.activePetPackId;
  return (
    <>
      <section className="portrait-preview" aria-label="动作预览">
        <div className="landscape">
          <button
            type="button"
            className="pose-step"
            aria-label="上一个动作"
            onClick={() => step(-1)}
          >
            <Icon name="left" />
          </button>
          <button
            className="preview-pet"
            aria-label="切换预览动作"
            onClick={() => step(1)}
          >
            <PetArtwork
              name={settings.petName}
              visualState={pose}
              previewSpeed={settings.movementSpeed}
              opacity={alpha}
              pack={pack}
            />
          </button>
          <button
            type="button"
            className="pose-step"
            aria-label="下一个动作"
            onClick={() => step(1)}
          >
            <Icon name="right" />
          </button>
        </div>
        <div className="pose-controls">
          <div className="pose-picker">
            <select
              aria-label="预览动作"
              value={pose}
              onChange={(e) => setPose(e.target.value as PetVisualState)}
            >
              {choices.map((p) => (
                <option key={p} value={p}>
                  {POSE_LABELS[p]}
                </option>
              ))}
            </select>
            <Icon name="down" size={14} />
          </div>
          <div className="pose-dots">
            {choices.map((p) => (
              <button
                key={p}
                aria-label={POSE_LABELS[p]}
                aria-pressed={pose === p}
                title={POSE_LABELS[p]}
                onClick={() => setPose(p)}
              />
            ))}
          </div>
          <span>
            {String(choices.indexOf(pose) + 1).padStart(2, "0")} /{" "}
            {choices.length}
          </span>
        </div>
      </section>
      <div className="group">
        <Row title="名字">
          <input
            className="pet-name"
            key={settings.petName}
            aria-label="名字"
            maxLength={60}
            defaultValue={settings.petName}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") e.currentTarget.value = settings.petName;
              if (e.key === "Enter" || e.key === "Escape")
                e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const petName = e.target.value.trim() || settings.petName;
              e.target.value = petName;
              if (petName !== settings.petName) save({ petName });
            }}
          />
        </Row>
        <Row title="桌面大小">
          <div className="segments">
            {(["small", "medium", "large"] as const).map((v, i) => (
              <button
                key={v}
                aria-pressed={v === settings.petSize}
                onClick={() => save({ petSize: v })}
              >
                {["小", "中", "大"][i]}
              </button>
            ))}
          </div>
        </Row>
        <Range
          label="不透明度"
          min={20}
          max={100}
          step={1}
          value={Math.round(opacity * 100)}
          unit="%"
          live={(v) => setAlpha(v / 100)}
          onChange={(v) => onOpacity(v / 100)}
        />
      </div>
      <details
        className={`group pack-import ${dragging ? "dragging" : ""}`}
        ref={importer}
      >
        <summary>
          <Icon name="folder" />
          角色包
          <span>
            {selected?.source === "builtin" ? "汉服 · 内置" : selected?.name}
          </span>
        </summary>
        <div className="details-body">
          <div className="inline">
            <select
              aria-label="已安装的角色包"
              value={id}
              onChange={(e) => setId(e.target.value)}
            >
              {catalog.packs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · v{p.version}
                </option>
              ))}
            </select>
            <button
              className="primary"
              disabled={busy || active || !pack}
              onClick={() => void changePack(false)}
            >
              {active ? "使用中" : "使用此形象"}
            </button>
          </div>
          <p>
            把含有 manifest.json 和 PNG
            帧的文件夹拖进窗口。切换形象会保留记忆和性格。
          </p>
          <div className="inline">
            <input
              aria-label="文件夹路径"
              placeholder="或输入文件夹路径"
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <button
              disabled={previewMode || busy || !path.trim()}
              onClick={() => void changePack(true)}
            >
              导入角色包
            </button>
          </div>
        </div>
      </details>
    </>
  );
}
