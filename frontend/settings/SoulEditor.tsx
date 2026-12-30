import seed from "../../remi/prompts/SOUL.md?raw";
import { type FormEvent, useEffect, useState } from "react";
import { getSoul, updateSoul } from "../api/soul";

type SoulEditorProps = {
  previewMode?: boolean;
  onError: (message?: string) => void;
};

export function SoulEditor({ onError, previewMode }: SoulEditorProps) {
  const [content, setContent] = useState(previewMode ? seed : "");
  const [original, setOriginal] = useState(previewMode ? seed : "");
  const [saved, setSaved] = useState(false);
  const [version, setVersion] = useState(1);

  useEffect(() => {
    if (previewMode) return;
    void getSoul()
      .then((document) => {
        setContent(document.content);
        setOriginal(document.content);
        setVersion(document.soulVersion);
      })
      .catch((error: unknown) => onError(String(error)));
  }, [onError, previewMode]);

  async function save(event: FormEvent) {
    event.preventDefault();
    onError(undefined);
    setSaved(false);
    try {
      const document = await updateSoul(content);
      setContent(document.content);
      setOriginal(document.content);
      setVersion(document.soulVersion);
      setSaved(true);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <form
      className="soul-editor"
      data-keep-settings={content !== original}
      onSubmit={(event) => void save(event)}
    >
      <label>
        SOUL.md · 版本 {version}
        <textarea
          value={content}
          onChange={(event) => {
            setContent(event.target.value);
            setSaved(false);
          }}
          required
        />
      </label>
      <button
        className="primary"
        disabled={previewMode || !content.trim()}
        type="submit"
      >
        {saved ? "已保存" : "保存性格"}
      </button>
    </form>
  );
}
