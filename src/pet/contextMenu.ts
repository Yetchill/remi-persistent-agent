import { Menu } from "@tauri-apps/api/menu";
import { getCurrentWindow } from "@tauri-apps/api/window";

export type PetContextMenuActions = {
  autoWander: boolean;
  sleeping: boolean;
  onChat: () => void;
  onSettings: () => void;
  onToggleAutoWander: () => void;
  onToggleSleep: () => void;
  onClearConversation: () => void;
  onQuit: () => void;
};

export async function showPetContextMenu(actions: PetContextMenuActions) {
  const menu = await Menu.new({
    items: [
      { id: "chat", text: "聊天", action: actions.onChat },
      { id: "settings", text: "设置…", action: actions.onSettings },
      { item: "Separator" },
      {
        id: "auto-wander",
        text: "自动散步",
        checked: actions.autoWander,
        action: actions.onToggleAutoWander,
      },
      {
        id: "sleep-wake",
        text: actions.sleeping ? "唤醒" : "睡觉",
        action: actions.onToggleSleep,
      },
      { item: "Separator" },
      {
        id: "clear-conversation",
        text: "清空当前对话…",
        action: actions.onClearConversation,
      },
      { item: "Separator" },
      { id: "quit", text: "退出 Remi", action: actions.onQuit },
    ],
  });
  try {
    await menu.popup(undefined, getCurrentWindow());
  } finally {
    await menu.close();
  }
}
