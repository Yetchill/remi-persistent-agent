use serde::{Deserialize, Serialize};
use tauri::State;

use crate::state::AppState;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub content: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    pub id: String,
    pub kind: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_at: Option<i64>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivered_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_claimed_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[tauri::command]
pub fn create_note(state: State<'_, AppState>, content: String) -> Result<Note, String> {
    state
        .database
        .create_note(&content)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn search_notes(
    state: State<'_, AppState>,
    query: String,
    limit: usize,
) -> Result<Vec<Note>, String> {
    state
        .database
        .search_notes(&query, limit.clamp(1, 50))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn update_note(
    state: State<'_, AppState>,
    id: String,
    content: String,
) -> Result<Note, String> {
    state
        .database
        .update_note(&id, &content)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn delete_note(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state
        .database
        .delete_note(&id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn create_task_item(
    reminders: State<'_, crate::reminder::ReminderState>,
    state: State<'_, AppState>,
    kind: String,
    title: String,
    due_at: Option<i64>,
) -> Result<TaskItem, String> {
    let item = state
        .database
        .create_task_item(&kind, &title, due_at)
        .map_err(|e| e.to_string())?;
    if kind == "reminder" {
        reminders.wake.notify();
    }
    Ok(item)
}

#[tauri::command]
pub fn list_task_items(
    state: State<'_, AppState>,
    kind: Option<String>,
    include_completed: bool,
) -> Result<Vec<TaskItem>, String> {
    state
        .database
        .list_task_items(kind.as_deref(), include_completed)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_task_item_status(
    state: State<'_, AppState>,
    id: String,
    status: String,
) -> Result<TaskItem, String> {
    state
        .database
        .set_task_item_status(&id, &status)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn delete_task_item(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state
        .database
        .delete_task_item(&id)
        .map_err(|error| error.to_string())
}
