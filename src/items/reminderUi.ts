import { listen } from "@tauri-apps/api/event";
import { BUBBLE_SHOW_SPEECH, type SpeechBubbleEvent } from "../windows/events";
import { setReminderUiReady } from "./items";

/**
 * Registers the speech listener before making reminder delivery eligible. Cleanup performs the
 * inverse handshake: the backend observes not-ready before the listener is removed.
 */
export async function registerReminderUi(
  receive: (payload: SpeechBubbleEvent) => void,
): Promise<() => void> {
  const registrationId = crypto.randomUUID();
  const unlisten = await listen<SpeechBubbleEvent>(
    BUBBLE_SHOW_SPEECH,
    (event) => receive(event.payload),
  );
  try {
    await setReminderUiReady(true, registrationId);
  } catch (error) {
    unlisten();
    throw error;
  }

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    void setReminderUiReady(false, registrationId)
      .catch((error: unknown) =>
        console.error("Failed to disable reminder delivery", error),
      )
      .finally(unlisten);
  };
}
