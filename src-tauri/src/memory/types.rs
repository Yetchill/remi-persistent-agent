//! Public data exchanged by the Agent, inspector and SQLite storage.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub id: String,
    pub kind: String,
    pub content: String,
    pub importance: f64,
    pub confidence: f64,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_accessed_at: Option<i64>,
    pub access_count: i64,
    pub valid_from: Option<i64>,
    pub valid_to: Option<i64>,
    pub source_type: Option<String>,
    pub source_ref: Option<String>,
    pub pinned: bool,
}

pub struct NewMemory {
    pub id: String,
    pub kind: String,
    pub content: String,
    pub importance: f64,
    pub confidence: f64,
    pub created_at: i64,
    pub valid_from: Option<i64>,
    pub valid_to: Option<i64>,
    pub source_type: String,
    pub source_ref: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryRelation {
    pub source_id: String,
    pub target_id: String,
    pub relation: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryOperation {
    pub id: String,
    pub memory_id: Option<String>,
    pub operation: String,
    pub timestamp: i64,
    pub source_event_id: Option<String>,
    pub reason_label: Option<String>,
    pub related_memory_ids_json: Option<String>,
    pub detail_json: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCandidate {
    pub content: String,
    pub source_ref: Option<String>,
    pub source_type: Option<String>,
    pub occurred_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryLifecycleDecision {
    pub operation: String,
    pub memory_type: String,
    pub content: String,
    pub metadata: Value,
    pub related_memory_ids: Vec<String>,
    pub reason_label: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryWriteResult {
    pub decision: String,
    pub reason: String,
    pub memory: Option<Memory>,
    pub lifecycle: MemoryLifecycleDecision,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryFilter {
    pub kind: Option<String>,
    pub status: Option<String>,
    pub query: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStatusCounts {
    pub active: i64,
    pub outdated: i64,
    pub archived: i64,
    pub merged: i64,
    pub total: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryViewerSnapshot {
    pub memories: Vec<Memory>,
    pub operations: Vec<MemoryOperation>,
    pub counts: MemoryStatusCounts,
    pub policy_version: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryDetail {
    pub memory: Memory,
    pub relations: Vec<MemoryRelation>,
    pub operations: Vec<MemoryOperation>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserMemoryEdit {
    pub content: String,
    pub kind: Option<String>,
    pub importance: Option<f64>,
    pub confidence: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryDeleteResult {
    pub deleted_id: String,
    pub relations_deleted: usize,
    pub operations_deleted: usize,
}
