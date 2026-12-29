//! Storage for long-term memories, relations and operations. Policy lives in crate::memory.

use super::Database;
use crate::memory::{Memory, MemoryOperation, MemoryRelation, NewMemory};
use rusqlite::{Connection, Result, params};

const MEMORY_COLUMNS: &str =
    "id, kind, content, importance, confidence, status, created_at, updated_at,
        last_accessed_at, access_count, valid_from, valid_to, source_type, source_ref, pinned";

fn map_memory(row: &rusqlite::Row<'_>) -> Result<Memory> {
    Ok(Memory {
        id: row.get(0)?,
        kind: row.get(1)?,
        content: row.get(2)?,
        importance: row.get(3)?,
        confidence: row.get(4)?,
        status: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        last_accessed_at: row.get(8)?,
        access_count: row.get(9)?,
        valid_from: row.get(10)?,
        valid_to: row.get(11)?,
        source_type: row.get(12)?,
        source_ref: row.get(13)?,
        pinned: row.get(14)?,
    })
}

fn read_memory(conn: &Connection, id: &str) -> Result<Memory> {
    conn.query_row(
        &format!("SELECT {MEMORY_COLUMNS} FROM memories WHERE id = ?1"),
        [id],
        map_memory,
    )
}

fn write_operation(
    conn: &Connection,
    operation: &MemoryOperation,
    memory_id: Option<&str>,
) -> Result<()> {
    conn.execute(
        "INSERT INTO memory_operations
             (id, memory_id, operation, timestamp, source_event_id, reason_label,
              related_memory_ids_json, detail_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            operation.id,
            memory_id,
            operation.operation,
            operation.timestamp,
            operation.source_event_id,
            operation.reason_label,
            operation.related_memory_ids_json,
            operation.detail_json,
        ],
    )?;
    Ok(())
}

fn insert_memory(conn: &Connection, memory: &NewMemory) -> Result<Memory> {
    conn.query_row(
            &format!("INSERT INTO memories
             (id, kind, content, importance, confidence, status, created_at, updated_at,
              valid_from, valid_to, source_type, source_ref)
             VALUES (?1, ?2, ?3, ?4, ?5, 'active', ?6, ?6, ?7, ?8, ?9, ?10) RETURNING {MEMORY_COLUMNS}"),
            params![
                memory.id,
                memory.kind,
                memory.content,
                memory.importance,
                memory.confidence,
                memory.created_at,
                memory.valid_from,
                memory.valid_to,
                memory.source_type,
                memory.source_ref,
            ],
            map_memory,
        )
}

fn insert_relation(conn: &Connection, relation: &MemoryRelation) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO memory_relations
                 (source_id, target_id, relation, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![
            relation.source_id,
            relation.target_id,
            relation.relation,
            relation.created_at
        ],
    )?;
    Ok(())
}

impl Database {
    pub fn insert_memory(&self, memory: &NewMemory) -> Result<Memory> {
        insert_memory(&self.conn(), memory)
    }

    /// Replace the active fact and link its predecessor in the same transaction.
    pub(crate) fn supersede_memory(
        &self,
        previous: &str,
        draft: &NewMemory,
        contradicts: bool,
    ) -> Result<Memory> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let memory = insert_memory(&tx, draft)?;
        if tx.execute(
            "UPDATE memories SET status = 'outdated', updated_at = ?1 WHERE id = ?2 AND status = 'active'",
            params![draft.created_at, previous],
        )? == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        let mut relation = MemoryRelation {
            source_id: memory.id.clone(),
            target_id: previous.to_owned(),
            relation: "supersedes".to_owned(),
            created_at: draft.created_at,
        };
        insert_relation(&tx, &relation)?;
        if contradicts {
            relation.relation = "contradicts".into();
            insert_relation(&tx, &relation)?;
        }
        tx.commit()?;
        Ok(memory)
    }

    pub fn get_memory(&self, id: &str) -> Result<Memory> {
        read_memory(&self.conn(), id)
    }

    pub fn list_active_memories(&self) -> Result<Vec<Memory>> {
        // Keep the literal status so SQLite can use the active-memory index.
        let sql = format!(
            "SELECT {MEMORY_COLUMNS} FROM memories WHERE status = 'active' ORDER BY updated_at DESC"
        );
        self.conn()
            .prepare(&sql)?
            .query_map([], map_memory)?
            .collect()
    }

    pub fn list_memories(&self, kind: Option<&str>, status: Option<&str>) -> Result<Vec<Memory>> {
        self.search_memories(kind, status, None)
    }

    pub fn search_memories(
        &self,
        kind: Option<&str>,
        status: Option<&str>,
        query: Option<&str>,
    ) -> Result<Vec<Memory>> {
        let connection = self.conn();
        let mut statement = connection.prepare(&format!(
            "SELECT {MEMORY_COLUMNS} FROM memories
             WHERE (?1 IS NULL OR kind = ?1)
               AND (?2 IS NULL OR status = ?2)
               AND (?3 IS NULL OR instr(lower(content), lower(?3)) > 0)
             ORDER BY updated_at DESC, created_at DESC"
        ))?;
        statement
            .query_map(params![kind, status, query], map_memory)?
            .collect()
    }

    pub fn memory_status_counts(&self) -> Result<(i64, i64, i64, i64)> {
        self.conn().query_row(
            "SELECT count(*) FILTER (WHERE status = 'active'),
                    count(*) FILTER (WHERE status = 'outdated'),
                    count(*) FILTER (WHERE status = 'archived'),
                    count(*) FILTER (WHERE status = 'merged')
             FROM memories",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
    }

    pub(crate) fn enrich_memory(&self, id: &str, draft: &NewMemory) -> Result<Memory> {
        self.conn().query_row(
            &format!(
                "UPDATE memories SET content = ?1, kind = ?2, importance = ?3,
                    confidence = ?4, updated_at = ?5, valid_from = ?6, valid_to = ?7
                 WHERE id = ?8 RETURNING {MEMORY_COLUMNS}"
            ),
            params![
                draft.content,
                draft.kind,
                draft.importance,
                draft.confidence,
                draft.created_at,
                draft.valid_from,
                draft.valid_to,
                id
            ],
            map_memory,
        )
    }

    // User corrections intentionally use their own provenance instead of reusing the
    // source associated with the original lifecycle write.
    #[allow(clippy::too_many_arguments)]
    pub fn update_memory_as_user(
        &self,
        id: &str,
        content: &str,
        kind: &str,
        importance: f64,
        confidence: f64,
        timestamp: i64,
    ) -> Result<Memory> {
        self.conn().query_row(
            &format!(
                "UPDATE memories SET content = ?1, kind = ?2, importance = ?3,
                    confidence = ?4, updated_at = ?5, source_type = 'user_correction',
                    source_ref = 'memory-inspector'
                 WHERE id = ?6 RETURNING {MEMORY_COLUMNS}"
            ),
            params![content, kind, importance, confidence, timestamp, id],
            map_memory,
        )
    }

    pub fn set_memory_status(&self, id: &str, status: &str, timestamp: i64) -> Result<()> {
        self.conn().execute(
            "UPDATE memories SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![status, timestamp, id],
        )?;
        Ok(())
    }

    pub fn pin_memory(&self, id: &str, timestamp: i64) -> Result<Memory> {
        // Repeated pins leave the timestamp and importance untouched.
        let conn = self.conn();
        conn.execute(
            "UPDATE memories
             SET pinned = 1, importance = MIN(1.0, importance + 0.2), updated_at = ?1
             WHERE id = ?2 AND pinned = 0",
            params![timestamp, id],
        )?;
        read_memory(&conn, id)
    }

    pub fn expire_memories(&self, timestamp: i64) -> Result<Vec<String>> {
        self.conn()
            .prepare(
                "UPDATE memories SET status = 'outdated', updated_at = ?1
             WHERE status = 'active' AND valid_to <= ?1 RETURNING id",
            )?
            .query_map([timestamp], |row| row.get(0))?
            .collect()
    }

    pub fn insert_memory_relation(&self, relation: &MemoryRelation) -> Result<()> {
        insert_relation(&self.conn(), relation)
    }
    pub fn list_memory_relations(&self) -> Result<Vec<MemoryRelation>> {
        self.memory_relations(None)
    }

    pub fn list_memory_relations_for(&self, memory_id: &str) -> Result<Vec<MemoryRelation>> {
        self.memory_relations(Some(memory_id))
    }

    fn memory_relations(&self, memory_id: Option<&str>) -> Result<Vec<MemoryRelation>> {
        self.conn()
            .prepare(
                "SELECT source_id, target_id, relation, created_at
             FROM memory_relations
             WHERE ?1 IS NULL OR source_id = ?1 OR target_id = ?1
             ORDER BY created_at DESC",
            )?
            .query_map([memory_id], |row| {
                Ok(MemoryRelation {
                    source_id: row.get(0)?,
                    target_id: row.get(1)?,
                    relation: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })?
            .collect()
    }

    pub fn touch_memories(&self, ids: &[String], timestamp: i64) -> Result<()> {
        let mut connection = self.conn();
        let transaction = connection.transaction()?;
        for id in ids {
            transaction.execute(
                "UPDATE memories SET last_accessed_at = ?1, access_count = access_count + 1
                 WHERE id = ?2",
                params![timestamp, id],
            )?;
        }
        transaction.commit()
    }

    pub fn insert_memory_operation(&self, operation: &MemoryOperation) -> Result<()> {
        write_operation(&self.conn(), operation, operation.memory_id.as_deref())
    }

    pub fn list_memory_operations(&self, limit: usize) -> Result<Vec<MemoryOperation>> {
        self.memory_operations(None, limit)
    }

    pub fn list_memory_operations_for(
        &self,
        memory_id: &str,
        limit: usize,
    ) -> Result<Vec<MemoryOperation>> {
        self.memory_operations(Some(memory_id), limit)
    }

    fn memory_operations(
        &self,
        memory_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<MemoryOperation>> {
        let conn = self.conn();
        let mut query = conn.prepare(
            "SELECT id, memory_id, operation, timestamp, source_event_id, reason_label,
                    related_memory_ids_json, detail_json
             FROM memory_operations
             WHERE ?1 IS NULL OR memory_id = ?1 OR instr(related_memory_ids_json, json_quote(?1)) > 0
             ORDER BY timestamp DESC, rowid DESC LIMIT ?2",
        )?;
        query
            .query_map(params![memory_id, limit.clamp(1, 500) as i64], |row| {
                Ok(MemoryOperation {
                    id: row.get(0)?,
                    memory_id: row.get(1)?,
                    operation: row.get(2)?,
                    timestamp: row.get(3)?,
                    source_event_id: row.get(4)?,
                    reason_label: row.get(5)?,
                    related_memory_ids_json: row.get(6)?,
                    detail_json: row.get(7)?,
                })
            })?
            .collect()
    }

    /// Physically removes a memory and every relation/operation that refers to it,
    /// then writes a privacy-safe USER_DELETE trace that has no foreign-key link.
    pub fn delete_memory_completely(
        &self,
        memory_id: &str,
        delete_operation: &MemoryOperation,
    ) -> Result<(usize, usize)> {
        let mut connection = self.conn();
        let transaction = connection.transaction()?;
        let relations_deleted = transaction.execute(
            "DELETE FROM memory_relations WHERE source_id = ?1 OR target_id = ?1",
            [memory_id],
        )?;
        let operations_deleted = transaction.execute(
            "DELETE FROM memory_operations
             WHERE memory_id = ?1 OR instr(related_memory_ids_json, json_quote(?1)) > 0",
            [memory_id],
        )?;
        if transaction.execute("DELETE FROM memories WHERE id = ?1", [memory_id])? == 0 {
            // Returning before commit rolls back any relation and operation deletions.
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        write_operation(&transaction, delete_operation, None)?;
        transaction.commit()?;
        Ok((relations_deleted, operations_deleted))
    }
}
