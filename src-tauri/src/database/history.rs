//! Conversation, event and model-request history have independent retention rules.

use super::Database;
use crate::{
    trace::{ActionTrace, ActionTraceSummary, EventTrace, LlmCallTrace, RequestSummary},
    working_memory::WorkingMessage,
};
use rusqlite::{OptionalExtension, Result, Row, params};

impl Database {
    pub fn insert_event(&self, trace: &EventTrace) -> Result<()> {
        self.conn().execute(
            "INSERT OR REPLACE INTO agent_events
             (id, event_type, source, timestamp, payload_json) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                trace.id,
                trace.event_type,
                trace.source,
                trace.timestamp,
                trace.payload_json
            ],
        )?;
        Ok(())
    }

    pub fn insert_action(&self, trace: &ActionTrace) -> Result<()> {
        self.conn().execute(
            "INSERT OR REPLACE INTO agent_actions
             (id, event_id, action_type, timestamp, payload_json, success, error)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                trace.id,
                trace.event_id,
                trace.action_type,
                trace.timestamp,
                trace.payload_json,
                trace.success,
                trace.error,
            ],
        )?;
        Ok(())
    }

    pub fn get_last_heartbeat_action(&self) -> Result<Option<ActionTraceSummary>> {
        self.conn()
            .query_row(
                "SELECT a.action_type, a.timestamp, a.payload_json, a.success, a.error
                 FROM agent_actions a
                 JOIN agent_events e ON e.id = a.event_id
                 WHERE e.event_type = 'AGENT_HEARTBEAT'
                   AND a.action_type NOT LIKE 'heartbeat_%'
                 ORDER BY a.timestamp DESC, a.rowid DESC LIMIT 1",
                [],
                map_action,
            )
            .optional()
    }

    pub fn get_recent_proactive_speech_timestamps(&self, since: i64) -> Result<Vec<i64>> {
        let connection = self.conn();
        let mut statement = connection.prepare(
            "SELECT a.timestamp
             FROM agent_actions a
             JOIN agent_events e ON e.id = a.event_id
             WHERE e.event_type = 'AGENT_HEARTBEAT'
               AND a.action_type = 'speak'
               AND a.success = 1
               AND a.timestamp >= ?1
             ORDER BY a.timestamp ASC",
        )?;
        statement.query_map([since], |row| row.get(0))?.collect()
    }

    pub fn get_recent_skill_calls(&self, limit: usize) -> Result<Vec<ActionTraceSummary>> {
        self.get_recent_action_summaries("a.action_type LIKE 'skill:%'", limit)
    }

    pub fn get_recent_failures(&self, limit: usize) -> Result<Vec<ActionTraceSummary>> {
        self.get_recent_action_summaries("a.success = 0", limit)
    }

    fn get_recent_action_summaries(
        &self,
        condition: &str,
        limit: usize,
    ) -> Result<Vec<ActionTraceSummary>> {
        let connection = self.conn();
        let sql = format!(
            "SELECT a.action_type, a.timestamp, a.payload_json, a.success, a.error
             FROM agent_actions a
             WHERE {condition}
             ORDER BY a.timestamp DESC, a.rowid DESC LIMIT ?1"
        );
        let mut statement = connection.prepare(&sql)?;
        statement
            .query_map([limit.clamp(1, 50) as i64], map_action)?
            .collect()
    }

    pub fn insert_llm_call(&self, trace: &LlmCallTrace) -> Result<()> {
        self.conn().execute(
            "INSERT INTO llm_calls
             (id, event_id, provider, model, event_type, timestamp, request_json,
              response_json, input_tokens, output_tokens, latency_ms, success, error)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                trace.id,
                trace.event_id,
                trace.provider,
                trace.model,
                trace.event_type,
                trace.timestamp,
                trace.request_json,
                trace.response_json,
                trace.input_tokens,
                trace.output_tokens,
                trace.latency_ms,
                trace.success,
                trace.error,
            ],
        )?;
        Ok(())
    }

    pub fn request_summaries(&self) -> Result<Vec<RequestSummary>> {
        let connection = self.conn();
        let mut query = connection.prepare(
            "SELECT id, provider, model, event_type, timestamp, input_tokens, output_tokens, latency_ms,
                    success, error, request_json != '{}' OR response_json IS NOT NULL
             FROM llm_calls ORDER BY timestamp DESC, rowid DESC LIMIT 50"
        )?;
        query
            .query_map([], |row| {
                Ok(RequestSummary {
                    id: row.get(0)?,
                    provider: row.get(1)?,
                    model: row.get(2)?,
                    event_type: row.get(3)?,
                    timestamp: row.get(4)?,
                    input_tokens: row.get(5)?,
                    output_tokens: row.get(6)?,
                    latency_ms: row.get(7)?,
                    success: row.get(8)?,
                    error: row.get(9)?,
                    has_body: row.get(10)?,
                })
            })?
            .collect()
    }

    pub fn request_detail(&self, id: &str) -> Result<(String, Option<String>)> {
        self.conn().query_row(
            "SELECT request_json,response_json FROM llm_calls WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
    }

    pub fn clear_request_log(&self) -> Result<usize> {
        self.conn().execute("DELETE FROM llm_calls", [])
    }

    pub fn persist_message(&self, message: &WorkingMessage) -> Result<()> {
        let mut connection = self.conn();
        let transaction = connection.transaction()?;
        transaction.execute(
            "INSERT OR IGNORE INTO messages
             (id, conversation_id, role, content, timestamp) VALUES (?1, 'main', ?2, ?3, ?4)",
            params![message.id, message.role, message.content, message.timestamp],
        )?;
        transaction.execute(
            "UPDATE conversations SET updated_at = MAX(updated_at, ?1) WHERE id = 'main'",
            [message.timestamp],
        )?;
        transaction.commit()
    }

    pub fn get_recent_messages(&self, limit: usize) -> Result<Vec<WorkingMessage>> {
        let connection = self.conn();
        let mut statement = connection.prepare(
            "SELECT id, role, content, timestamp FROM (
                 SELECT rowid AS sequence, id, role, content, timestamp FROM messages
                 WHERE conversation_id = 'main' ORDER BY timestamp DESC, rowid DESC LIMIT ?1
             ) ORDER BY timestamp ASC, sequence ASC",
        )?;
        statement
            .query_map([limit as i64], |row| {
                Ok(WorkingMessage {
                    id: row.get(0)?,
                    role: row.get(1)?,
                    content: row.get(2)?,
                    timestamp: row.get(3)?,
                })
            })?
            .collect()
    }

    pub fn clear_current_conversation(&self, timestamp: i64) -> Result<usize> {
        let mut connection = self.conn();
        let transaction = connection.transaction()?;
        let deleted =
            transaction.execute("DELETE FROM messages WHERE conversation_id = 'main'", [])?;
        transaction.execute(
            "UPDATE conversations SET updated_at = ?1 WHERE id = 'main'",
            [timestamp],
        )?;
        transaction.commit()?;
        Ok(deleted)
    }

    pub fn runtime_counts(&self) -> Result<(i64, i64, i64, i64, i64)> {
        self.conn().query_row(
            "SELECT
                (SELECT COUNT(*) FROM memories WHERE status = 'active'),
                (SELECT COUNT(*) FROM memories WHERE status = 'active' AND kind = 'semantic'),
                (SELECT COUNT(*) FROM memories WHERE status = 'active' AND kind = 'episodic'),
                (SELECT COUNT(*) FROM memories WHERE status = 'active' AND kind = 'relationship'),
                (SELECT COUNT(*) FROM agent_events) + (SELECT COUNT(*) FROM agent_actions)",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
    }
}

fn map_action(row: &Row<'_>) -> Result<ActionTraceSummary> {
    Ok(ActionTraceSummary {
        action_type: row.get(0)?,
        timestamp: row.get(1)?,
        payload_json: row.get(2)?,
        success: row.get(3)?,
        reason: row.get(4)?,
    })
}
