import { invoke } from "@tauri-apps/api/core";

export type Note = {
  id: string;
  content: string;
  createdAt: number;
  updatedAt: number;
};

export type TaskItem = {
  id: string;
  kind: "reminder" | "todo";
  title: string;
  dueAt?: number;
  status: "pending" | "done" | "cancelled";
  deliveredAt?: number;
  deliveryClaimedAt?: number;
  createdAt: number;
  updatedAt: number;
};

export function createNote(content: string) {
  return invoke<Note>("create_note", { content });
}

export function searchNotes(query = "", limit = 20) {
  return invoke<Note[]>("search_notes", { query, limit });
}

export function updateNote(id: string, content: string) {
  return invoke<Note>("update_note", { id, content });
}

export function deleteNote(id: string) {
  return invoke<boolean>("delete_note", { id });
}

export function createTaskItem(
  kind: TaskItem["kind"],
  title: string,
  dueAt?: number,
) {
  return invoke<TaskItem>("create_task_item", { kind, title, dueAt });
}

export function listTaskItems(
  kind?: TaskItem["kind"],
  includeCompleted = false,
) {
  return invoke<TaskItem[]>("list_task_items", { kind, includeCompleted });
}

export function setTaskItemStatus(id: string, status: TaskItem["status"]) {
  return invoke<TaskItem>("set_task_item_status", { id, status });
}

export function deleteTaskItem(id: string) {
  return invoke<boolean>("delete_task_item", { id });
}

export function setReminderUiReady(ready: boolean, registrationId: string) {
  return invoke<void>("set_reminder_ui_ready", { ready, registrationId });
}
