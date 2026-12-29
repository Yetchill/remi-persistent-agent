import { getCurrentWindow } from "@tauri-apps/api/window";
import { lazy, Suspense } from "react";

// Each Tauri WebView loads only its own UI and shared dependencies.
const Pet = lazy(async () => ({
  default: (await import("./windows/PetWindow")).PetWindow,
}));
const Chat = lazy(async () => ({
  default: (await import("./chat/ChatPanel")).ChatPanel,
}));
const Settings = lazy(async () => ({
  default: (await import("./windows/SettingsWindow")).SettingsWindow,
}));

export default function App() {
  const preview = import.meta.env.DEV
    ? new URLSearchParams(window.location.search).get("preview")
    : undefined;
  const label = preview ?? getCurrentWindow().label;
  return (
    <Suspense fallback={null}>
      {label === "settings-window" ? (
        <Settings preview={!!preview} />
      ) : label === "chat-bubble-window" ? (
        <Chat preview={!!preview} />
      ) : (
        <Pet />
      )}
    </Suspense>
  );
}
