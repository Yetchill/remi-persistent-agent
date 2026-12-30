import { Flower, Icon } from "../settings/controls";
import { subscriptions } from "../windows/subscriptions";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { ConversationMessage } from "../agent/context";
import { registerReminderUi } from "../items/reminderUi";
import {
  speechBubbleState,
  truncateSpeechText,
  type BubblePlacement,
  type BubbleState,
} from "./bubbleState";
import { getRecentWorkingMessages } from "../memory/working";
import {
  getProviderCatalog,
  PROVIDER_CATALOG_CHANGED,
  type ProviderCatalog,
} from "../providers/config";
import {
  getAppSettings,
  reportHeartbeatStage,
  type AppSettings,
} from "../settings/settings";
import {
  BUBBLE_AGENT_MESSAGE,
  BUBBLE_CONVERSATION_CLEARED,
  BUBBLE_OPEN_INTERACTIVE,
  BUBBLE_PLACEMENT_CHANGED,
  BUBBLE_REQUEST_FINISHED,
  BUBBLE_USER_MESSAGE,
  SETTINGS_CHANGED,
  type BubbleRequestResult,
} from "../windows/events";

const INITIAL_BUBBLE_STATE: BubbleState = {
  mode: "hidden",
  text: "",
  placement: "above",
};

const PREVIEW_BUBBLE_STATE: BubbleState = {
  mode: "interactive",
  text: "今天也想和你待在一起。",
  source: "user_conversation",
  placement: "above",
};

export function ChatPanel({ preview = false }: { preview?: boolean }) {
  const previewSpeech =
    preview &&
    new URLSearchParams(window.location.search).get("mode") === "speech";
  const initialBubble: BubbleState = preview
    ? {
        ...PREVIEW_BUBBLE_STATE,
        mode: previewSpeech ? "speech" : "interactive",
      }
    : INITIAL_BUBBLE_STATE;
  const [bubble, setBubble] = useState<BubbleState>(initialBubble);
  const [input, setInput] = useState("");
  const [requestPending, setRequestPending] = useState(false);
  const [proactiveRenderSequence, setProactiveRenderSequence] = useState(0);
  const [petName, setPetName] = useState("Remi");
  const [catalog, setCatalog] = useState<ProviderCatalog>({ providers: [] });
  const inputRef = useRef<HTMLInputElement>(null);
  const speechRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<BubbleState>(initialBubble);
  const proactiveTimerRef = useRef<number | undefined>(undefined);

  function updateBubble(
    update: Partial<BubbleState> | ((current: BubbleState) => BubbleState),
  ) {
    setBubble((current) => {
      const next =
        typeof update === "function"
          ? update(current)
          : { ...current, ...update };
      bubbleRef.current = next;
      return next;
    });
  }

  function cancelProactiveTimer() {
    if (proactiveTimerRef.current !== undefined) {
      window.clearTimeout(proactiveTimerRef.current);
      proactiveTimerRef.current = undefined;
    }
  }

  function hideBubble() {
    cancelProactiveTimer();
    updateBubble({ mode: "hidden" });
    if (!preview) void invoke("hide_current_window");
  }

  useEffect(() => {
    if (preview) return;
    void Promise.all([
      getProviderCatalog(),
      getRecentWorkingMessages(),
      getAppSettings(),
    ]).then(
      ([nextCatalog, messages, savedSettings]) => {
        setCatalog(nextCatalog);
        setPetName(savedSettings.petName);
        const latest = messages
          .filter((message) => message.role === "assistant")
          .at(-1)?.content;
        if (latest) {
          updateBubble({ text: latest, source: "user_conversation" });
        }
      },
      (caught: unknown) => {
        console.error("Failed to prepare chat bubble", caught);
      },
    );
    const { track, dispose } = subscriptions();
    track(() =>
      listen<ConversationMessage>(BUBBLE_AGENT_MESSAGE, (event) => {
        if (event.payload.role === "assistant") {
          updateBubble({
            text: event.payload.content,
            source: "user_conversation",
          });
        }
      }),
    );
    track(() =>
      listen(BUBBLE_CONVERSATION_CLEARED, () => {
        updateBubble({ text: "", source: undefined });
      }),
    );
    track(() =>
      listen(BUBBLE_OPEN_INTERACTIVE, () => {
        cancelProactiveTimer();
        // A CLI turn or model selection may have completed while hidden.
        void Promise.all([
          getProviderCatalog(),
          getRecentWorkingMessages(),
        ]).then(
          ([fresh, messages]) => {
            setCatalog(fresh);
            const text = messages
              .filter((m) => m.role === "assistant")
              .at(-1)?.content;
            updateBubble({ text: text ?? "", source: "user_conversation" });
          },
          () => {},
        );
        updateBubble({ mode: "interactive" });
        requestAnimationFrame(() => inputRef.current?.focus());
      }),
    );
    track(() =>
      registerReminderUi((payload) => {
        cancelProactiveTimer();
        updateBubble(speechBubbleState(payload));
        proactiveTimerRef.current = window.setTimeout(() => {
          proactiveTimerRef.current = undefined;
          hideBubble();
        }, payload.durationMs);
        if (payload.source === "proactive") {
          setProactiveRenderSequence((sequence) => sequence + 1);
          void reportHeartbeatStage({ stage: "bubble_received" }).catch(
            (caught: unknown) =>
              console.error(
                "Failed to report proactive bubble delivery",
                caught,
              ),
          );
        }
      }),
    );
    track(() =>
      listen<BubblePlacement>(BUBBLE_PLACEMENT_CHANGED, (event) => {
        updateBubble({ placement: event.payload });
      }),
    );
    track(() =>
      listen<BubbleRequestResult>(BUBBLE_REQUEST_FINISHED, (event) => {
        setRequestPending(false);
        if (!event.payload.ok && event.payload.error) {
          updateBubble({
            text: event.payload.error,
            source: "user_conversation",
          });
        }
        inputRef.current?.focus();
      }),
    );
    track(() =>
      listen<ProviderCatalog>(PROVIDER_CATALOG_CHANGED, (event) => {
        setCatalog(event.payload);
      }),
    );
    track(() =>
      listen<AppSettings>(SETTINGS_CHANGED, (event) => {
        setPetName(event.payload.petName);
      }),
    );
    track(() =>
      getCurrentWindow().onFocusChanged(({ payload }) => {
        if (!payload && bubbleRef.current.mode === "interactive") hideBubble();
      }),
    );
    track(() =>
      getCurrentWindow().onCloseRequested((event) => {
        event.preventDefault();
        hideBubble();
      }),
    );
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hideBubble();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelProactiveTimer();
      dispose();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [preview]);

  useEffect(() => {
    if (
      preview ||
      proactiveRenderSequence === 0 ||
      bubble.mode !== "speech" ||
      bubble.source !== "proactive"
    ) {
      return;
    }
    // WebKit can suspend animation frames in an unfocused overlay. Verify
    // the committed text and layout while the native bubble is still open.
    let active = true;
    void invoke<boolean>("is_chat_bubble_visible")
      .then((visible) => {
        if (!active) return;
        const node = speechRef.current;
        const bounds = node?.getBoundingClientRect();
        return reportHeartbeatStage({
          stage: "bubble_rendered",
          visible: Boolean(
            visible &&
            node?.isConnected &&
            node.textContent === truncateSpeechText(bubble.text) &&
            bounds &&
            bounds.width > 0 &&
            bounds.height > 0,
          ),
        });
      })
      .catch((caught: unknown) =>
        console.error("Failed to verify proactive bubble render", caught),
      );
    return () => {
      active = false;
    };
  }, [
    bubble.mode,
    bubble.source,
    bubble.text,
    preview,
    proactiveRenderSequence,
  ]);

  const hasActiveModel =
    preview || Boolean(catalog.activeProviderId && catalog.activeModelId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (preview || !text || requestPending || !hasActiveModel) return;
    setInput("");
    setRequestPending(true);
    try {
      await emitTo("pet-window", BUBBLE_USER_MESSAGE, text);
    } catch (caught) {
      setRequestPending(false);
      console.error("Failed to send chat message", caught);
      updateBubble({
        text: "唔……刚刚没连上。请稍后再试。",
        source: "user_conversation",
      });
    }
  }

  if (bubble.mode === "hidden") return null;

  if (bubble.mode === "speech") {
    return (
      <div
        className="speech-bubble"
        data-placement={bubble.placement}
        role="status"
        aria-live="polite"
      >
        {bubble.source === "reminder" ? <Icon name="bell" /> : <Flower />}
        <span ref={speechRef}>
          {truncateSpeechText(
            bubble.source === "reminder"
              ? bubble.text.replace(/^⏰\s*/u, "")
              : bubble.text,
          )}
        </span>
      </div>
    );
  }

  async function setupModel() {
    if (preview) return;
    await invoke("open_settings_window", { model: true });
  }

  return (
    <section
      className="chat-bubble"
      data-placement={bubble.placement}
      aria-label={petName + " 的对话"}
    >
      <header>
        <Flower />
        <strong>{petName}</strong>
        <button
          type="button"
          className="icon-button"
          aria-label="关闭聊天"
          onClick={hideBubble}
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      <p className="latest-reply" aria-live="polite" key={bubble.text}>
        {requestPending ? (
          <span className="thinking">正在想…</span>
        ) : (
          bubble.text ||
          (hasActiveModel
            ? "我在呢，聊点什么？"
            : "先连接一个模型，我们就可以聊天了。")
        )}
      </p>
      {hasActiveModel ? (
        <form className="bubble-input" onSubmit={(event) => void submit(event)}>
          <input
            ref={inputRef}
            aria-label="消息"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="跟我说点什么…"
            autoComplete="off"
          />
          <button
            type="submit"
            aria-label="发送"
            disabled={!input.trim() || requestPending}
          >
            <Icon name="send" size={17} />
          </button>
        </form>
      ) : (
        <button className="primary connect" onClick={() => void setupModel()}>
          连接模型 <Icon name="right" size={14} />
        </button>
      )}
    </section>
  );
}
