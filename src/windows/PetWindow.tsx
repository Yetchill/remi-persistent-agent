import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { createDesktopRuntime } from "../agent/desktop";
import {
  estimateSpeechBubbleDuration,
  type BubblePlacement,
} from "../chat/bubbleState";
import { type PetVisualState, visualStateForActivity } from "../pet/animation";
import { showPetContextMenu } from "../pet/contextMenu";
import { listPetPacks, onPetPackChanged, type PetPack } from "../pet/packs";
import {
  getPetState,
  recoverActivity,
  updatePetState,
  type PetState,
} from "../pet/petState";
import { PetView } from "../pet/PetView";
import { PosePlayer } from "../pet/playback";
import type { PetPosition } from "../pet/screen";
import { usePetPack } from "../pet/usePetPack";
import { useWander } from "../pet/useWander";
import {
  DEFAULT_SETTINGS,
  getAppSettings,
  reportHeartbeatStage,
  updateAppSettings,
  type AppSettings,
} from "../settings/settings";
import {
  AGENT_HEARTBEAT_FINISHED,
  BUBBLE_AGENT_MESSAGE,
  BUBBLE_CONVERSATION_CLEARED,
  BUBBLE_PLACEMENT_CHANGED,
  BUBBLE_REQUEST_FINISHED,
  BUBBLE_USER_MESSAGE,
  PET_STATE_CHANGED,
  PROFILE_IMPORTED,
  RUN_AGENT_HEARTBEAT,
  SETTINGS_CHANGED,
  type BubbleRequestResult,
  type HeartbeatTriggerEvent,
} from "./events";
import { subscriptions } from "./subscriptions";

function logError(error: unknown) {
  console.error("Remi desktop", error);
}
const sendToChat = (event: string, payload?: unknown) =>
  emitTo("chat-bubble-window", event, payload);

async function syncBubblePlacement() {
  const placement = await invoke<BubblePlacement>("sync_chat_bubble_position");
  await sendToChat(BUBBLE_PLACEMENT_CHANGED, placement);
}

function createRuntime(player: PosePlayer) {
  return createDesktopRuntime(
    (message, event) => {
      // ChatPanel restores its own last reply. Avoid replaying stored history across windows.
      if (event && message.role === "assistant")
        void sendToChat(BUBBLE_AGENT_MESSAGE, message).catch(logError);
    },
    async (event, action) => {
      if (action.type === "speak") {
        const proactive = event.type === "AGENT_HEARTBEAT";
        player.speak(
          action.text,
          proactive
            ? () => void updatePetState({ activity: "idle" }).catch(logError)
            : undefined,
        );
        const placement = await invoke<BubblePlacement | null>(
          "open_speech_bubble",
          {
            text: action.text,
            durationMs: estimateSpeechBubbleDuration(action.text),
            source: proactive ? "proactive" : "user_conversation",
          },
        );
        if (proactive)
          await reportHeartbeatStage(
            placement
              ? { stage: "bubble_emitted" }
              : {
                  stage: "bubble_suppressed",
                  reason: "visible_bubble_has_priority",
                },
          );
      } else if (action.type === "sleep" || action.type === "wake") {
        player.rest(action.type === "sleep");
      } else if (
        action.type === "set_activity" &&
        action.activity === "sleeping"
      ) {
        player.rest(true);
      }
    },
  );
}

function setRest(player: PosePlayer, sleeping: boolean) {
  player.rest(sleeping);
  return updatePetState(
    sleeping
      ? { activity: "sleeping", mood: "sleepy" }
      : { activity: "idle", mood: "neutral" },
  );
}

export function PetWindow() {
  const [ready, setReady] = useState(false);
  const currentSize = useRef<AppSettings["petSize"]>(undefined);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [opacity, setOpacity] = useState(1);
  const [selected, setSelected] = useState<PetPack>();
  const [pose, display] = useState<PetVisualState>("idle");
  const [player] = useState(() => new PosePlayer(display));
  const [runtime] = useState(() => createRuntime(player));
  const pack = usePetPack(selected);
  const { walk, dragging, drag } = useWander(
    player,
    settings,
    ready && (pose === "idle" || pose === "walk"),
  );

  useEffect(() => {
    let alive = true;
    let heartbeat: Promise<void> | undefined;
    const { track, dispose } = subscriptions();
    player.start();

    async function load(initial: boolean) {
      const [prefs, catalog] = await Promise.all([
        getAppSettings(),
        listPetPacks(),
      ]);
      if (!alive) return;
      setSelected(catalog.packs.find((p) => p.id === catalog.activePetPackId));
      setSettings(prefs);
      if (!initial) {
        await sendToChat(SETTINGS_CHANGED, prefs);
        return;
      }
      const state = await getPetState();
      if (!alive) return;
      setOpacity(state.opacity);
      await invoke("set_pet_window_size", { petSizeName: prefs.petSize });
      currentSize.current = prefs.petSize;
      const { x, y } = await invoke<PetPosition>("set_pet_position", {
        x: state.x,
        y: state.y,
      });
      const activity = recoverActivity(state.activity);
      if (x !== state.x || y !== state.y || activity !== state.activity)
        await updatePetState({ x, y, activity });
      if (!alive) return;
      player.rest(visualStateForActivity(activity) === "sleep");
      setReady(true);
      await runtime.recordAppStarted();
    }

    async function reply(text: string) {
      let result: BubbleRequestResult = { ok: true };
      try {
        if (player.pose === "sleep") await setRest(player, false);
        player.beginMessage(text);
        await runtime.handleUserMessage(text);
        if (player.pose === "sleep")
          await updatePetState({ activity: "sleeping", mood: "sleepy" });
      } catch (error) {
        result = {
          ok: false,
          error:
            typeof error === "string" && error.includes("Codex")
              ? error
              : "刚刚没连上，请稍后再试。",
        };
        logError(error);
      } finally {
        player.finishMessage();
        await sendToChat(BUBBLE_REQUEST_FINISHED, result);
      }
    }

    void load(true).catch((error) => {
      logError(error);
      if (alive) setReady(true);
    });
    track(() =>
      listen<string>(
        BUBBLE_USER_MESSAGE,
        (e) => void reply(e.payload).catch(logError),
      ),
    );
    track(() =>
      listen<AppSettings>(SETTINGS_CHANGED, (e) => setSettings(e.payload)),
    );
    track(() =>
      listen<PetState>(PET_STATE_CHANGED, (e) => setOpacity(e.payload.opacity)),
    );
    track(() =>
      listen<HeartbeatTriggerEvent>(RUN_AGENT_HEARTBEAT, (e) => {
        if (heartbeat) return;
        heartbeat = runtime
          .recordAgentHeartbeat(e.payload)
          .catch(logError)
          .finally(() => {
            heartbeat = undefined;
            void emitTo("settings-window", AGENT_HEARTBEAT_FINISHED).catch(
              logError,
            );
          });
      }),
    );
    track(() => onPetPackChanged(setSelected));
    track(() =>
      listen(PROFILE_IMPORTED, () => void load(false).catch(logError)),
    );
    track(() =>
      getCurrentWindow().onMoved(() => {
        // Programmatic movement already repositions the bubble on the Rust side.
        if (player.dragging) void syncBubblePlacement().catch(logError);
      }),
    );
    const closing = () => void runtime.recordAppClosing().catch(logError);
    window.addEventListener("beforeunload", closing);
    return () => {
      alive = false;
      player.stop();
      dispose();
      window.removeEventListener("beforeunload", closing);
    };
  }, [runtime, player]);

  useEffect(() => {
    if (!ready || currentSize.current === settings.petSize) return;
    currentSize.current = settings.petSize;
    // A size change may clamp the window at the edge even while the pet is asleep.
    void invoke("set_pet_window_size", { petSizeName: settings.petSize })
      .then(() => invoke<PetPosition>("get_pet_position"))
      .then((position) => updatePetState(position))
      .catch(logError);
  }, [settings.petSize, ready]);

  async function openChat() {
    if (player.pose === "sleep") await setRest(player, false);
    await invoke("open_chat_bubble");
    await runtime.recordPetClick();
  }

  async function toggleWander() {
    const current = await getAppSettings();
    const next = await updateAppSettings({
      ...current,
      autoWander: !current.autoWander,
    });
    setSettings(next);
    await emitTo("settings-window", SETTINGS_CHANGED, next);
  }

  async function clearChat() {
    if (!window.confirm("清空近期对话？长期记忆和请求日志会保留。")) return;
    await runtime.clearRecentConversation();
    await sendToChat(BUBBLE_CONVERSATION_CLEARED);
  }

  function openMenu() {
    void showPetContextMenu({
      autoWander: settings.autoWander,
      sleeping: pose === "sleep",
      onChat: () => void openChat().catch(logError),
      onSettings: () => void invoke("open_settings_window").catch(logError),
      onToggleAutoWander: () => void toggleWander().catch(logError),
      onToggleSleep: () =>
        void setRest(player, player.pose !== "sleep").catch(logError),
      onClearConversation: () => void clearChat().catch(logError),
      onQuit: () =>
        void runtime
          .recordAppClosing()
          .finally(() => invoke("quit_app"))
          .catch(logError),
    }).catch(logError);
  }

  async function finishDrag(position: PetPosition) {
    try {
      const legal = await invoke<PetPosition>("set_pet_position", position);
      await updatePetState(legal);
      await runtime.recordPetDrag(legal);
      await syncBubblePlacement();
    } finally {
      drag(false);
    }
  }

  return (
    <main
      className="pet-window-shell"
      data-ready={ready}
      data-dragging={dragging}
    >
      <PetView
        name={settings.petName}
        opacity={opacity}
        visualState={pose}
        walk={walk}
        pack={pack}
        onClick={() => void openChat().catch(logError)}
        onContextMenu={openMenu}
        onDragStart={() => drag(true)}
        onDragEnd={(pos) => void finishDrag(pos).catch(logError)}
        onDragCancel={() => drag(false)}
      />
    </main>
  );
}
