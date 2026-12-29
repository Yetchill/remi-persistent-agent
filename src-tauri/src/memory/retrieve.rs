//! Rank active memories for a user message or a proactive turn, then record the selection.

use super::{
    DAY_MS, MEMORY_POLICY_VERSION, Memory, operation,
    policy::{asks_for_user_name, normalize, source_reliability, states_user_name},
    write::expire,
};
use crate::database::Database;
use serde_json::json;
use std::collections::HashSet;

fn terms(text: &str) -> HashSet<String> {
    let lower = text.to_lowercase();
    let mut result: HashSet<String> = lower
        .split(|character: char| !character.is_alphanumeric())
        .filter(|term| !term.is_empty())
        .flat_map(|term| {
            let mut variants = vec![term.to_string()];
            if term.is_ascii() && term.len() > 3 && term.ends_with('s') {
                variants.push(term.trim_end_matches('s').to_string());
            }
            variants
        })
        .collect();
    let mut non_ascii_run = Vec::new();
    let flush_run = |run: &mut Vec<char>, terms: &mut HashSet<String>| {
        for pair in run.windows(2) {
            terms.insert(pair.iter().collect());
        }
        run.clear();
    };
    for character in lower.chars() {
        if character.is_alphanumeric() && !character.is_ascii() {
            non_ascii_run.push(character);
        } else {
            flush_run(&mut non_ascii_run, &mut result);
        }
    }
    flush_run(&mut non_ascii_run, &mut result);
    result
}

fn relevance(query_terms: &HashSet<String>, content: &str) -> f64 {
    let content_terms = terms(content);
    if query_terms.is_empty() || content_terms.is_empty() {
        return 0.0;
    }
    let overlap = query_terms.intersection(&content_terms).count() as f64;
    overlap / query_terms.len().max(1) as f64
}

pub fn retrieve(
    database: &Database,
    query: &str,
    limit: usize,
    now: i64,
) -> rusqlite::Result<Vec<Memory>> {
    expire(database, now)?;
    let normalized = normalize(query);
    let ambient = normalized == "agent_heartbeat";
    let identity = asks_for_user_name(&normalized);
    let query_terms = terms(&normalized);
    let mut scored: Vec<(f64, Memory)> = database
        .list_active_memories()?
        .into_iter()
        .filter_map(|memory| {
            // Heartbeat output is model-generated. Keep it inspectable in the
            // ledger, but never inject it later as evidence about the user.
            if memory.source_type.as_deref() == Some("heartbeat") {
                return None;
            }
            let reliability = source_reliability(memory.source_type.as_deref());
            if ambient && reliability < 0.8 {
                return None;
            }
            let text_relevance = if identity {
                // A model-generated name must never establish a user's identity.
                if !matches!(
                    memory.source_type.as_deref(),
                    Some("user_explicit" | "user_correction")
                ) || !states_user_name(&normalize(&memory.content))
                {
                    return None;
                }
                1.0
            } else if ambient {
                0.0
            } else {
                relevance(&query_terms, &memory.content)
            };
            if !ambient && text_relevance < 0.05 {
                return None;
            }
            let age_days = (now - memory.updated_at).max(0) as f64 / DAY_MS as f64;
            let recency = 1.0 / (1.0 + age_days / 30.0);
            let score = if ambient {
                0.3 * recency
                    + 0.3 * memory.importance
                    + 0.25 * memory.confidence
                    + 0.15 * reliability
            } else {
                0.5 * text_relevance
                    + 0.15 * recency
                    + 0.15 * memory.importance
                    + 0.1 * memory.confidence
                    + 0.1 * reliability
            };
            Some((score, memory))
        })
        .collect();
    scored.sort_by(|left, right| right.0.total_cmp(&left.0));
    let selected: Vec<Memory> = scored
        .into_iter()
        .take(limit.clamp(1, 8))
        .map(|(_, memory)| memory)
        .collect();
    let ids: Vec<String> = selected.iter().map(|memory| memory.id.clone()).collect();
    database.touch_memories(&ids, now)?;
    database.insert_memory_operation(&operation(
        None,
        "RETRIEVE",
        now,
        None,
        if ambient {
            "trusted_ambient_context"
        } else {
            "relevant_provenance_aware"
        },
        &ids,
        json!({"query": query, "memoryIds": ids, "policyVersion": MEMORY_POLICY_VERSION}),
    ))?;
    Ok(selected)
}
