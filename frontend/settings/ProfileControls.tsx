import { emitTo } from "@tauri-apps/api/event";
import { type ChangeEvent, useRef, useState } from "react";
import {
  exportCompanionProfile,
  importCompanionProfile,
  previewCompanionProfile,
  readCompanionProfileFile,
  type ProfileExportResult,
  type ProfileImportResult,
  type ProfilePreview,
} from "../api/profile";
import { PROFILE_IMPORTED } from "../windows/events";

export function ProfileControls({
  onError,
  previewMode = false,
}: {
  onError: (message?: string) => void;
  previewMode?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [profileJson, setProfileJson] = useState<string>();
  const [preview, setPreview] = useState<ProfilePreview>();
  const [exportResult, setExportResult] = useState<ProfileExportResult>();
  const [importResult, setImportResult] = useState<ProfileImportResult>();
  const [busy, setBusy] = useState(false);

  async function exportProfile() {
    setBusy(true);
    onError(undefined);
    try {
      setExportResult(await exportCompanionProfile());
    } catch (error) {
      onError(readError(error));
    } finally {
      setBusy(false);
    }
  }

  async function selectProfile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    onError(undefined);
    try {
      const json = await readCompanionProfileFile(file);
      const nextPreview = await previewCompanionProfile(json);
      setProfileJson(json);
      setPreview(nextPreview);
      setImportResult(undefined);
    } catch (error) {
      setProfileJson(undefined);
      setPreview(undefined);
      onError(readError(error));
    } finally {
      setBusy(false);
    }
  }

  async function replaceProfile() {
    if (!profileJson || !preview) return;
    if (
      !window.confirm(
        `用 ${preview.agentName} 的档案替换当前档案？将先在本机备份。`,
      )
    ) {
      return;
    }
    setBusy(true);
    onError(undefined);
    try {
      const result = await importCompanionProfile(profileJson, true);
      setImportResult(result);
      setProfileJson(undefined);
      setPreview(undefined);
      await Promise.all([
        emitTo("pet-window", PROFILE_IMPORTED),
        emitTo("settings-window", PROFILE_IMPORTED),
      ]);
    } catch (error) {
      onError(readError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="profile-controls"
      data-keep-settings={busy || !!profileJson}
    >
      <p>
        档案包含性格、长期记忆、关系和偏好，不包含 API
        Key。导入前会先备份当前档案。
      </p>
      <div className="profile-actions">
        <button
          type="button"
          disabled={busy || previewMode}
          onClick={() => void exportProfile()}
        >
          导出档案
        </button>
        <button
          type="button"
          disabled={busy || previewMode}
          onClick={() => inputRef.current?.click()}
        >
          导入档案
        </button>
        <input
          ref={inputRef}
          className="visually-hidden"
          type="file"
          accept="application/json,.json"
          onChange={(event) => void selectProfile(event)}
        />
      </div>

      {exportResult && (
        <p className="profile-result">
          档案已导出到 <code>{exportResult.path}</code>
        </p>
      )}

      {preview && (
        <div className="profile-preview">
          <strong>预览档案</strong>
          <dl>
            <dt>名字</dt>
            <dd>{preview.agentName}</dd>
            <dt>性格版本</dt>
            <dd>{preview.soulVersion}</dd>
            <dt>记忆条数</dt>
            <dd>{preview.memoryCount}</dd>
            <dt>关系记忆</dt>
            <dd>
              {preview.relationshipAvailable
                ? `已有（${preview.relationshipMemoryCount}）`
                : "暂无"}
            </dd>
            <dt>角色包</dt>
            <dd>{preview.activePetPackId}</dd>
            <dt>参考模型</dt>
            <dd>{preview.provider.modelName ?? "无"}</dd>
          </dl>
          <p>当前模型、密钥、近期对话、位置和日志保持不变。</p>
          <div className="profile-actions">
            <button
              type="button"
              disabled={busy || previewMode}
              onClick={() => void replaceProfile()}
            >
              替换当前档案
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setProfileJson(undefined);
                setPreview(undefined);
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {importResult && (
        <p className="profile-result">
          已导入 {importResult.preview.agentName}，原档案备份在{" "}
          <code>{importResult.backupPath}</code>
        </p>
      )}
    </div>
  );
}

function readError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
