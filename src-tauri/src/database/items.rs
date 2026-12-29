//! Notes, tasks and reminder claims. The reminder scheduler owns delivery timing.

use super::Database;
use crate::{
    items::{Note, TaskItem},
    timestamp_ms,
};
use rusqlite::{OptionalExtension, Result, Row, params};
use uuid::Uuid;

const TASK_COLUMNS: &str =
    "id, kind, title, due_at, status, delivered_at, delivery_claimed_at, created_at, updated_at";

fn note_content(text: &str) -> Result<String> {
    let content = text.trim();
    if content.is_empty() {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(content.chars().take(10_000).collect())
}

fn map_note(row: &Row<'_>) -> Result<Note> {
    Ok(Note {
        id: row.get(0)?,
        content: row.get(1)?,
        created_at: row.get(2)?,
        updated_at: row.get(3)?,
    })
}

fn map_task(row: &Row<'_>) -> Result<TaskItem> {
    Ok(TaskItem {
        id: row.get(0)?,
        kind: row.get(1)?,
        title: row.get(2)?,
        due_at: row.get(3)?,
        status: row.get(4)?,
        delivered_at: row.get(5)?,
        delivery_claimed_at: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

impl Database {
    pub fn create_note(&self, content: &str) -> Result<Note> {
        self.conn().query_row(
            "INSERT INTO notes (id, content, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?3) RETURNING id, content, created_at, updated_at",
            params![
                Uuid::new_v4().to_string(),
                note_content(content)?,
                timestamp_ms()
            ],
            map_note,
        )
    }

    pub fn search_notes(&self, query: &str, limit: usize) -> Result<Vec<Note>> {
        let connection = self.conn();
        let pattern = format!("%{}%", query.trim());
        let mut statement = connection.prepare(
            "SELECT id, content, created_at, updated_at FROM notes
             WHERE ?1 = '%%' OR content LIKE ?1 COLLATE NOCASE
             ORDER BY updated_at DESC LIMIT ?2",
        )?;
        statement
            .query_map(params![pattern, limit as i64], map_note)?
            .collect()
    }

    pub fn update_note(&self, id: &str, content: &str) -> Result<Note> {
        self.conn().query_row(
            "UPDATE notes SET content = ?1, updated_at = ?2 WHERE id = ?3
             RETURNING id, content, created_at, updated_at",
            params![note_content(content)?, timestamp_ms(), id],
            map_note,
        )
    }

    pub fn delete_note(&self, id: &str) -> Result<bool> {
        self.conn()
            .execute("DELETE FROM notes WHERE id = ?1", [id])
            .map(|changed| changed > 0)
    }

    pub fn create_task_item(
        &self,
        kind: &str,
        title: &str,
        due_at: Option<i64>,
    ) -> Result<TaskItem> {
        if !matches!(kind, "reminder" | "todo") || title.trim().is_empty() {
            return Err(rusqlite::Error::InvalidQuery);
        }
        self.conn().query_row(
            &format!(
                "INSERT INTO task_items (id, kind, title, due_at, status, created_at, updated_at)
              VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?5) RETURNING {TASK_COLUMNS}"
            ),
            params![
                Uuid::new_v4().to_string(),
                kind,
                title.trim().chars().take(2_000).collect::<String>(),
                due_at,
                timestamp_ms()
            ],
            map_task,
        )
    }

    pub fn list_task_items(
        &self,
        kind: Option<&str>,
        include_completed: bool,
    ) -> Result<Vec<TaskItem>> {
        if kind.is_some_and(|value| !matches!(value, "reminder" | "todo")) {
            return Err(rusqlite::Error::InvalidQuery);
        }
        let connection = self.conn();
        let mut statement = connection.prepare(&format!(
            "SELECT {TASK_COLUMNS}
             FROM task_items
             WHERE (?1 IS NULL OR kind = ?1)
               AND (?2 = 1 OR status = 'pending')
             ORDER BY CASE WHEN due_at IS NULL THEN 1 ELSE 0 END, due_at ASC, updated_at DESC
             LIMIT 100"
        ))?;
        statement
            .query_map(params![kind, include_completed], map_task)?
            .collect()
    }

    pub fn set_task_item_status(&self, id: &str, status: &str) -> Result<TaskItem> {
        if !matches!(status, "pending" | "done" | "cancelled") {
            return Err(rusqlite::Error::InvalidQuery);
        }
        self.conn().query_row(
            &format!(
                "UPDATE task_items
             SET status = ?1,
                 delivered_at = CASE WHEN ?1 = 'pending' THEN NULL ELSE delivered_at END,
                 delivery_claimed_at = NULL, updated_at = ?2
             WHERE id = ?3 RETURNING {TASK_COLUMNS}"
            ),
            params![status, timestamp_ms(), id],
            map_task,
        )
    }

    /// A crashed delivery is eligible only once its claim expires.
    pub fn next_reminder_at(&self, lease_ms: i64) -> Result<Option<i64>> {
        self.conn().query_row(
            "SELECT MIN(CASE WHEN delivery_claimed_at IS NULL THEN due_at
                       ELSE MAX(due_at, delivery_claimed_at + ?1) END)
             FROM task_items WHERE kind='reminder' AND status='pending' AND due_at IS NOT NULL",
            [lease_ms],
            |row| row.get(0),
        )
    }

    /// Select and claim in one statement so concurrent workers cannot both deliver.
    /// Both acknowledgement and release must match the returned claim timestamp.
    pub fn claim_next_due_reminder(&self, now: i64, stale_before: i64) -> Result<Option<TaskItem>> {
        self.conn()
            .query_row(
                &format!(
                    "UPDATE task_items SET delivery_claimed_at = ?1, updated_at = ?1
             WHERE id = (
                 SELECT id FROM task_items
                 WHERE kind = 'reminder' AND status = 'pending' AND due_at <= ?1
                   AND (delivery_claimed_at IS NULL OR delivery_claimed_at <= ?2)
                 ORDER BY due_at, created_at LIMIT 1
             ) RETURNING {TASK_COLUMNS}"
                ),
                params![now, stale_before],
                map_task,
            )
            .optional()
    }

    pub fn finish_reminder_delivery(
        &self,
        id: &str,
        delivery_token: i64,
        delivered_at: i64,
    ) -> Result<bool> {
        self.conn()
            .execute(
                "UPDATE task_items
                 SET status = 'done', delivered_at = ?1, delivery_claimed_at = NULL,
                     updated_at = ?1
                 WHERE id = ?2 AND status = 'pending' AND delivery_claimed_at = ?3",
                params![delivered_at, id, delivery_token],
            )
            .map(|changed| changed > 0)
    }

    /// Releases a lease only when this exact delivery attempt still owns it.
    pub fn release_reminder_delivery(&self, id: &str, delivery_token: i64) -> Result<bool> {
        self.conn()
            .execute(
                "UPDATE task_items
                 SET delivery_claimed_at = NULL, updated_at = ?1
                 WHERE id = ?2 AND status = 'pending' AND delivery_claimed_at = ?3",
                params![timestamp_ms(), id, delivery_token],
            )
            .map(|changed| changed > 0)
    }

    pub fn delete_task_item(&self, id: &str) -> Result<bool> {
        self.conn()
            .execute("DELETE FROM task_items WHERE id = ?1", [id])
            .map(|changed| changed > 0)
    }
}
