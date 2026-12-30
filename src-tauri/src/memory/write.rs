//! Evaluate candidates and keep the stored operation consistent with the returned decision.

use super::{
    MEMORY_POLICY_VERSION, Memory, MemoryCandidate, MemoryLifecycleDecision, MemoryRelation,
    MemoryWriteResult, NewMemory, operation, policy::*,
};
use crate::{database::Database, timestamp_ms};
use serde_json::json;
use uuid::Uuid;

impl From<MemoryCandidate> for NewMemory {
    fn from(candidate: MemoryCandidate) -> Self {
        let content = candidate.content.trim().to_owned();
        let created_at = candidate.occurred_at.unwrap_or_else(timestamp_ms);
        let kind = classify(&content);
        let (valid_from, valid_to) = temporal_validity(&content, created_at);
        let source = source_type(&candidate);
        Self {
            id: Uuid::new_v4().to_string(),
            content,
            created_at,
            valid_from,
            valid_to,
            kind: kind.to_owned(),
            importance: match kind {
                "relationship" => 0.75,
                "semantic" => 0.7,
                _ => 0.6,
            },
            confidence: candidate_confidence(&source),
            source_type: source,
            source_ref: candidate.source_ref,
        }
    }
}

pub fn write_candidate(
    database: &Database,
    candidate: MemoryCandidate,
) -> rusqlite::Result<MemoryWriteResult> {
    let mut draft = NewMemory::from(candidate);
    if !worth_remembering(&draft.content) {
        return record(database, draft, Outcome::LowValue, None, None);
    }

    expire(database, draft.created_at)?;
    let normalized = normalize(&draft.content);
    let key = revision_key(&normalized);
    let mut previous = None;
    // Check all rows for an exact duplicate before acting on the most recent
    // matching key. Each stored statement is normalized only once.
    for memory in database.list_active_memories()? {
        let text = normalize(&memory.content);
        if text == normalized {
            let id = memory.id.clone();
            return record(database, draft, Outcome::Duplicate, Some(memory), Some(id));
        }
        if previous.is_none()
            && memory.kind == draft.kind
            && key.is_some()
            && revision_key(&text) == key
        {
            previous = Some((memory, text));
        }
    }
    let Some((previous, previous_text)) = previous else {
        let memory = database.insert_memory(&draft)?;
        return record(database, draft, Outcome::Add, Some(memory), None);
    };

    let prior_id = Some(previous.id.clone());
    if source_reliability(Some(&draft.source_type))
        < source_reliability(previous.source_type.as_deref())
    {
        return record(
            database,
            draft,
            Outcome::WeakerSource,
            Some(previous),
            prior_id,
        );
    }

    // Stable facts can gain detail in place. Changed preferences need a new
    // record so old evidence remains inspectable but leaves active retrieval.
    let changed = has_change_signal(&draft.content);
    if !changed
        && !matches!(key, Some(RevisionKey::Preference { .. }))
        && normalized.contains(&previous_text)
    {
        draft.importance = draft.importance.max(previous.importance);
        draft.confidence = draft.confidence.max(previous.confidence);
        draft.valid_from = draft.valid_from.or(previous.valid_from);
        draft.valid_to = draft.valid_to.or(previous.valid_to);
        let memory = database.enrich_memory(&previous.id, &draft)?;
        return record(database, draft, Outcome::Enrich, Some(memory), prior_id);
    }

    let memory = database.supersede_memory(&previous.id, &draft, changed)?;
    record(database, draft, Outcome::Replace, Some(memory), prior_id)
}

enum Outcome {
    LowValue,
    Duplicate,
    WeakerSource,
    Add,
    Enrich,
    Replace,
}

// The inspector and the Agent consume the same operation, reason and provenance.
fn record(
    database: &Database,
    draft: NewMemory,
    outcome: Outcome,
    memory: Option<Memory>,
    related: Option<String>,
) -> rusqlite::Result<MemoryWriteResult> {
    let (action, label, reason) = match outcome {
        Outcome::LowValue => (
            "IGNORE",
            "low_value",
            "Candidate is not useful for future interactions",
        ),
        Outcome::Duplicate => (
            "IGNORE",
            "duplicate",
            "An equivalent active memory already exists",
        ),
        Outcome::WeakerSource => (
            "IGNORE",
            "lower_reliability_conflict",
            "A lower-reliability candidate cannot replace an established memory",
        ),
        Outcome::Add => (
            "ADD",
            "durable_candidate",
            "Candidate passed selective memory writing",
        ),
        Outcome::Enrich => (
            "UPDATE",
            "stable_fact_enrichment",
            "Existing stable memory was enriched",
        ),
        Outcome::Replace => (
            "SUPERSEDE",
            "same_slot_new_value",
            "New information replaced an active memory in the same slot",
        ),
    };
    let lifecycle = MemoryLifecycleDecision {
        operation: action.to_string(),
        memory_type: draft.kind,
        content: draft.content,
        metadata: json!({
            "sourceType": draft.source_type, "validFrom":draft.valid_from,
            "validTo":draft.valid_to, "policyVersion":MEMORY_POLICY_VERSION,
        }),
        related_memory_ids: related.into_iter().collect(),
        reason_label: label.to_string(),
    };
    database.insert_memory_operation(&operation(
        memory.as_ref().map(|m| m.id.clone()),
        action,
        draft.created_at,
        draft.source_ref,
        label,
        &lifecycle.related_memory_ids,
        lifecycle.metadata.clone(),
    ))?;
    Ok(MemoryWriteResult {
        decision: action.to_string(),
        reason: reason.to_string(),
        memory,
        lifecycle,
    })
}

pub(super) fn expire(database: &Database, now: i64) -> rusqlite::Result<()> {
    for id in database.expire_memories(now)? {
        database.insert_memory_operation(&operation(
            Some(id.clone()),
            "UPDATE",
            now,
            None,
            "validity_expired",
            &[id],
            json!({"status": "outdated", "policyVersion": MEMORY_POLICY_VERSION}),
        ))?;
    }
    Ok(())
}

pub fn consolidate(database: &Database, now: i64) -> rusqlite::Result<usize> {
    let active = database.list_active_memories()?;
    let mut canonical_by_content = std::collections::HashMap::<String, String>::new();
    let mut merged = 0;
    for memory in active.into_iter().rev() {
        let normalized = normalize(&memory.content);
        if let Some(canonical_id) = canonical_by_content.get(&normalized) {
            database.set_memory_status(&memory.id, "merged", now)?;
            database.insert_memory_relation(&MemoryRelation {
                source_id: memory.id.clone(),
                target_id: canonical_id.clone(),
                relation: "merged_into".to_string(),
                created_at: now,
            })?;
            database.insert_memory_operation(&operation(
                Some(memory.id.clone()),
                "CONSOLIDATE",
                now,
                None,
                "exact_duplicate_merge",
                std::slice::from_ref(canonical_id),
                json!({"mergedInto": canonical_id, "policyVersion": MEMORY_POLICY_VERSION}),
            ))?;
            merged += 1;
        } else {
            canonical_by_content.insert(normalized, memory.id);
        }
    }
    Ok(merged)
}
