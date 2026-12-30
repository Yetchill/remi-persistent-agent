import { invoke } from "@tauri-apps/api/core";
import type { BubblePlacement } from "../chat/bubbleState";
import type { PetPosition, WorkArea } from "../pet/screen";
import type { PetSize } from "./settings";

export const getWorkArea = () => invoke<WorkArea>("get_work_area");
export const getPetPosition = () => invoke<PetPosition>("get_pet_position");
export const setPetPosition = (position: PetPosition) =>
  invoke<PetPosition>("set_pet_position", position);
export const setPetWindowSize = (petSizeName: PetSize) =>
  invoke<void>("set_pet_window_size", { petSizeName });
export const syncChatBubble = () =>
  invoke<BubblePlacement>("sync_chat_bubble_position");
export const openChatBubble = () => invoke<BubblePlacement>("open_chat_bubble");
export const isChatBubbleVisible = () =>
  invoke<boolean>("is_chat_bubble_visible");
export const openSpeechBubble = (speech: {
  text: string;
  durationMs: number;
  source: "proactive" | "user_conversation";
}) => invoke<BubblePlacement | null>("open_speech_bubble", speech);
export const hideCurrentWindow = () => invoke<void>("hide_current_window");
export const openSettings = (model = false) =>
  invoke<void>("open_settings_window", { model });
export const quitApp = () => invoke<void>("quit_app");
