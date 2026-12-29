//! Long-term memory commands. The conversation window lives in working_memory.rs.

mod inspect;
mod policy;
mod retrieve;
#[cfg(test)]
mod tests;
mod types;
mod write;

pub use inspect::{archive, delete, detail, pin, restore, user_edit, viewer_snapshot};
pub use retrieve::retrieve;
pub use types::*;
pub use write::{consolidate, write_candidate};

use crate::{state::AppState, timestamp_ms};
use serde_json::{Value, json};
use tauri::State;
use uuid::Uuid;

const MEMORY_POLICY_VERSION: &str = "evolving-memory-v1";
const DAY_MS: i64 = 86_400_000;

fn operation(
    memory_id: Option<String>,
    operation: &str,
    timestamp: i64,
    source_event_id: Option<String>,
    reason_label: &str,
    related_memory_ids: &[String],
    detail: Value,
) -> MemoryOperation {
    MemoryOperation {
        id: Uuid::new_v4().to_string(),
        memory_id,
        operation: operation.to_string(),
        timestamp,
        source_event_id,
        reason_label: Some(reason_label.to_string()),
        related_memory_ids_json: Some(json!(related_memory_ids).to_string()),
        detail_json: Some(detail.to_string()),
    }
}

#[tauri::command]
pub fn write_memory(
    state: State<'_, AppState>,
    candidate: MemoryCandidate,
) -> Result<MemoryWriteResult, String> {
    write_candidate(&state.database, candidate).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn retrieve_memories(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<Memory>, String> {
    retrieve(&state.database, &query, limit.unwrap_or(6), timestamp_ms())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_memory_viewer(
    state: State<'_, AppState>,
    filter: Option<MemoryFilter>,
    operation_limit: Option<usize>,
) -> Result<MemoryViewerSnapshot, String> {
    viewer_snapshot(
        &state.database,
        filter.unwrap_or_default(),
        operation_limit.unwrap_or(100),
    )
}

#[tauri::command]
pub fn get_memory_detail(
    state: State<'_, AppState>,
    memory_id: String,
) -> Result<MemoryDetail, String> {
    detail(&state.database, &memory_id)
}

#[tauri::command]
pub fn consolidate_memories(state: State<'_, AppState>) -> Result<usize, String> {
    consolidate(&state.database, timestamp_ms()).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn archive_memory(state: State<'_, AppState>, memory_id: String) -> Result<Memory, String> {
    archive(&state.database, &memory_id, timestamp_ms())
}

#[tauri::command]
pub fn edit_memory(
    state: State<'_, AppState>,
    memory_id: String,
    edit: UserMemoryEdit,
) -> Result<Memory, String> {
    user_edit(&state.database, &memory_id, edit, timestamp_ms())
}

#[tauri::command]
pub fn restore_memory(state: State<'_, AppState>, memory_id: String) -> Result<Memory, String> {
    restore(&state.database, &memory_id, timestamp_ms())
}

#[tauri::command]
pub fn delete_memory(
    state: State<'_, AppState>,
    memory_id: String,
) -> Result<MemoryDeleteResult, String> {
    delete(&state.database, &memory_id, timestamp_ms())
}

#[tauri::command]
pub fn pin_memory(state: State<'_, AppState>, memory_id: String) -> Result<Memory, String> {
    pin(&state.database, &memory_id, timestamp_ms())
}

#[tauri::command]
pub fn get_relationship_summary(state: State<'_, AppState>) -> Result<String, String> {
    let summary = state
        .database
        .list_active_memories()
        .map_err(|error| error.to_string())?
        .into_iter()
        .filter(|memory| memory.kind == "relationship")
        .take(3)
        .map(|memory| memory.content)
        .collect::<Vec<_>>()
        .join("; ");
    Ok(summary)
}
