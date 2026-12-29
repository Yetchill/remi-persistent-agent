//! User-facing queries and edits. Manual corrections retain their own provenance.

use super::{
    MEMORY_POLICY_VERSION, Memory, MemoryDeleteResult, MemoryDetail, MemoryFilter,
    MemoryStatusCounts, MemoryViewerSnapshot, UserMemoryEdit, operation,
};
use crate::database::Database;
use serde_json::json;

pub fn archive(database: &Database, memory_id: &str, now: i64) -> Result<Memory, String> {
    change_status(
        database,
        memory_id,
        now,
        "archived",
        "ARCHIVE",
        "user_archive",
    )
}

pub fn restore(database: &Database, memory_id: &str, now: i64) -> Result<Memory, String> {
    change_status(
        database,
        memory_id,
        now,
        "active",
        "RESTORE",
        "user_restore",
    )
}

fn change_status(
    database: &Database,
    memory_id: &str,
    now: i64,
    status: &str,
    action: &str,
    reason: &str,
) -> Result<Memory, String> {
    let memory = database.get_memory(memory_id).map_err(|e| e.to_string())?;
    if memory.status == status {
        return Ok(memory);
    }
    if status == "active" && memory.status != "archived" {
        return Err("Only archived memories can be restored".to_string());
    }
    database
        .set_memory_status(memory_id, status, now)
        .map_err(|e| e.to_string())?;
    database
        .insert_memory_operation(&operation(
            Some(memory.id.clone()),
            action,
            now,
            None,
            reason,
            &[memory.id],
            json!({"status":status, "policyVersion":MEMORY_POLICY_VERSION}),
        ))
        .map_err(|e| e.to_string())?;
    database.get_memory(memory_id).map_err(|e| e.to_string())
}

fn validate_kind(kind: &str) -> Result<(), String> {
    if matches!(kind, "semantic" | "episodic" | "relationship") {
        Ok(())
    } else {
        Err(format!("Unsupported memory kind: {kind}"))
    }
}

fn validate_status(status: &str) -> Result<(), String> {
    if matches!(status, "active" | "outdated" | "archived" | "merged") {
        Ok(())
    } else {
        Err(format!("Unsupported memory status: {status}"))
    }
}

type NormalizedMemoryFilter = (Option<String>, Option<String>, Option<String>);

fn normalize_filter(filter: MemoryFilter) -> Result<NormalizedMemoryFilter, String> {
    if let Some(kind) = filter.kind.as_deref() {
        validate_kind(kind)?;
    }
    if let Some(status) = filter.status.as_deref() {
        validate_status(status)?;
    }
    let query = filter
        .query
        .map(|query| query.trim().to_string())
        .filter(|query| !query.is_empty());
    if query
        .as_ref()
        .is_some_and(|query| query.chars().count() > 500)
    {
        return Err("Memory search query must be 500 characters or fewer".to_string());
    }
    Ok((filter.kind, filter.status, query))
}

pub fn viewer_snapshot(
    database: &Database,
    filter: MemoryFilter,
    operation_limit: usize,
) -> Result<MemoryViewerSnapshot, String> {
    let (kind, status, query) = normalize_filter(filter)?;
    let (active, outdated, archived, merged) = database
        .memory_status_counts()
        .map_err(|error| error.to_string())?;
    Ok(MemoryViewerSnapshot {
        memories: database
            .search_memories(kind.as_deref(), status.as_deref(), query.as_deref())
            .map_err(|error| error.to_string())?,
        operations: database
            .list_memory_operations(operation_limit)
            .map_err(|error| error.to_string())?,
        counts: MemoryStatusCounts {
            active,
            outdated,
            archived,
            merged,
            total: active + outdated + archived + merged,
        },
        policy_version: MEMORY_POLICY_VERSION,
    })
}

pub fn detail(database: &Database, memory_id: &str) -> Result<MemoryDetail, String> {
    Ok(MemoryDetail {
        memory: database
            .get_memory(memory_id)
            .map_err(|error| error.to_string())?,
        relations: database
            .list_memory_relations_for(memory_id)
            .map_err(|error| error.to_string())?,
        operations: database
            .list_memory_operations_for(memory_id, 100)
            .map_err(|error| error.to_string())?,
    })
}

fn edit_snapshot(memory: &Memory) -> serde_json::Value {
    json!({
        "content":memory.content, "kind":memory.kind,
        "importance":memory.importance, "confidence":memory.confidence,
        "sourceType":memory.source_type, "sourceRef":memory.source_ref,
    })
}

pub fn user_edit(
    database: &Database,
    memory_id: &str,
    edit: UserMemoryEdit,
    now: i64,
) -> Result<Memory, String> {
    let previous = database
        .get_memory(memory_id)
        .map_err(|error| error.to_string())?;
    let content = edit.content.trim().to_string();
    if content.is_empty() || content.chars().count() > 2_000 {
        return Err("Memory content must contain 1 to 2000 characters".to_string());
    }
    let kind = edit.kind.unwrap_or_else(|| previous.kind.clone());
    validate_kind(&kind)?;
    let importance = edit.importance.unwrap_or(previous.importance);
    let confidence = edit.confidence.unwrap_or(previous.confidence);
    if !importance.is_finite() || !(0.0..=1.0).contains(&importance) {
        return Err("Memory importance must be between 0 and 1".to_string());
    }
    if !confidence.is_finite() || !(0.0..=1.0).contains(&confidence) {
        return Err("Memory confidence must be between 0 and 1".to_string());
    }

    let memory = database
        .update_memory_as_user(memory_id, &content, &kind, importance, confidence, now)
        .map_err(|error| error.to_string())?;
    database
        .insert_memory_operation(&operation(
            Some(memory_id.to_string()),
            "USER_EDIT",
            now,
            None,
            "user_correction",
            &[memory_id.to_string()],
            json!({
                "before": edit_snapshot(&previous),
                "after": edit_snapshot(&memory),
                "policyVersion": MEMORY_POLICY_VERSION,
            }),
        ))
        .map_err(|error| error.to_string())?;
    Ok(memory)
}

pub fn pin(database: &Database, memory_id: &str, now: i64) -> Result<Memory, String> {
    let previous = database
        .get_memory(memory_id)
        .map_err(|error| error.to_string())?;
    if previous.pinned {
        return Ok(previous);
    }
    let memory = database
        .pin_memory(memory_id, now)
        .map_err(|error| error.to_string())?;
    database
        .insert_memory_operation(&operation(
            Some(memory_id.to_string()),
            "PIN",
            now,
            None,
            "user_pin",
            &[memory_id.to_string()],
            json!({
                "importanceBefore": previous.importance,
                "importanceAfter": memory.importance,
                "policyVersion": MEMORY_POLICY_VERSION,
            }),
        ))
        .map_err(|error| error.to_string())?;
    Ok(memory)
}

pub fn delete(
    database: &Database,
    memory_id: &str,
    now: i64,
) -> Result<MemoryDeleteResult, String> {
    let memory = database
        .get_memory(memory_id)
        .map_err(|error| error.to_string())?;
    // Do not retain deleted user content in the audit row. The opaque id and
    // structural counts are enough to prove the user action occurred.
    let delete_operation = operation(
        None,
        "USER_DELETE",
        now,
        None,
        "user_delete",
        &[],
        json!({
            "deletedMemoryId": memory_id,
            "kind": memory.kind,
            "status": memory.status,
            "policyVersion": MEMORY_POLICY_VERSION,
        }),
    );
    let (relations_deleted, operations_deleted) = database
        .delete_memory_completely(memory_id, &delete_operation)
        .map_err(|error| error.to_string())?;
    Ok(MemoryDeleteResult {
        deleted_id: memory_id.to_string(),
        relations_deleted,
        operations_deleted,
    })
}
