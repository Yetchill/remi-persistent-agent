import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import {
  getProviderCatalog,
  PROVIDER_CATALOG_CHANGED,
  type ProviderCatalog,
} from "../providers/config";
import { getPetState, updatePetState } from "../pet/petState";
import { SettingsPanel } from "../settings/SettingsPanel";
import {
  DEFAULT_SETTINGS,
  getAppSettings,
  updateAppSettings,
  type AppSettings,
} from "../settings/settings";
import {
  PET_STATE_CHANGED,
  PROFILE_IMPORTED,
  SETTINGS_CHANGED,
} from "./events";
import { subscriptions } from "./subscriptions";

export function SettingsWindow({ preview = false }: { preview?: boolean }) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [opacity, setOpacity] = useState(1);
  const [catalog, setCatalog] = useState<ProviderCatalog>({ providers: [] });
  const [error, onError] = useState<string>();
  const [visible, setVisible] = useState(preview);
  const [loaded, setLoaded] = useState(preview);
  const writes = useRef(Promise.resolve());

  const closing = useRef(false);

  async function close() {
    if (preview || closing.current) return;
    closing.current = true;
    try {
      // The name and sliders commit on blur, including a native Cmd+W.
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      await writes.current;
      // Keep uncommitted edits in this WebView only, never on disk.
      if (document.querySelector('[data-keep-settings="true"]')) {
        await invoke("hide_current_window");
        setVisible(false);
      } else {
        await getCurrentWindow().destroy();
      }
    } catch (error) {
      onError(String(error));
    } finally {
      closing.current = false;
    }
  }

  useEffect(() => {
    if (preview) return;
    const current = getCurrentWindow();
    const { track, dispose } = subscriptions();
    let active = true;
    const refresh = () =>
      void Promise.all([
        getAppSettings(),
        getPetState(),
        getProviderCatalog(),
      ]).then(
        ([next, pet, providers]) => {
          if (!active) return;
          setSettings(next);
          setOpacity(pet.opacity);
          setCatalog(providers);
          setLoaded(true);
        },
        (e) => onError(String(e)),
      );
    refresh();
    track(() =>
      listen<ProviderCatalog>(PROVIDER_CATALOG_CHANGED, (e) =>
        setCatalog(e.payload),
      ),
    );
    track(() =>
      listen<AppSettings>(SETTINGS_CHANGED, (e) => setSettings(e.payload)),
    );
    track(() => listen(PROFILE_IMPORTED, refresh));
    track(() =>
      current.onCloseRequested((e) => {
        e.preventDefault();
        close();
      }),
    );
    track(() =>
      current.onFocusChanged((e) => {
        if (e.payload) setVisible(true);
      }),
    );
    void current.isVisible().then((open) => {
      if (active && open) setVisible(true);
    });
    return () => {
      active = false;
      dispose();
    };
  }, [preview]);

  function save(patch: Partial<AppSettings>) {
    onError(undefined);
    setSettings((current) => ({ ...current, ...patch }));
    if (preview) return;
    // Serialize rapid input and merge only the edited fields with the latest cross-window state.
    writes.current = writes.current
      .then(async () => {
        const next = await updateAppSettings({
          ...(await getAppSettings()),
          ...patch,
        });
        await Promise.all(
          ["pet-window", "chat-bubble-window"].map((label) =>
            emitTo(label, SETTINGS_CHANGED, next),
          ),
        );
      })
      .catch(async (e) => {
        onError(String(e));
        setSettings(await getAppSettings().catch(() => settings));
      });
  }

  function changeOpacity(value: number) {
    setOpacity(value);
    if (preview) return;
    writes.current = writes.current
      .then(async () => {
        const pet = await updatePetState({ opacity: value });
        await emitTo("pet-window", PET_STATE_CHANGED, pet);
      })
      .catch((e) => {
        onError(String(e));
        setOpacity(opacity);
      });
  }

  return (
    <main className="settings-window-shell">
      {loaded && (
        <SettingsPanel
          settings={settings}
          save={save}
          opacity={opacity}
          onOpacity={changeOpacity}
          catalog={catalog}
          onCatalogChange={setCatalog}
          onError={onError}
          previewMode={preview}
          visible={visible}
          close={close}
        />
      )}
      {error && (
        <div className="error-message" role="alert">
          <span>{error}</span>
          <button onClick={() => onError(undefined)} aria-label="关闭提示">
            ×
          </button>
        </div>
      )}
    </main>
  );
}
