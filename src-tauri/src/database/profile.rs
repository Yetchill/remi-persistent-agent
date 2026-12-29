//! Pet state, preferences and the portable subset replaced during profile import.

use super::Database;
use crate::{
    pet_pack::BUILTIN_PET_PACK_ID,
    pet_state::{PetState, PetStatePatch},
    profile::CompanionProfile,
    settings::AppSettings,
};
use rusqlite::{Connection, OptionalExtension, Result, params};

impl Database {
    fn read_pet_state(connection: &Connection) -> Result<PetState> {
        connection.query_row(
            "SELECT mood, activity, current_goal, x, y, opacity,
                last_user_interaction_at, last_agent_interaction_at, last_heartbeat_at
             FROM pet_state WHERE id = 1",
            [],
            |row| {
                Ok(PetState {
                    mood: row.get(0)?,
                    activity: row.get(1)?,
                    current_goal: row.get(2)?,
                    x: row.get(3)?,
                    y: row.get(4)?,
                    opacity: row.get(5)?,
                    last_user_interaction_at: row.get(6)?,
                    last_agent_interaction_at: row.get(7)?,
                    last_heartbeat_at: row.get(8)?,
                })
            },
        )
    }

    pub fn get_pet_state(&self) -> Result<PetState> {
        Self::read_pet_state(&self.conn())
    }

    pub fn update_pet_state(&self, patch: &PetStatePatch) -> Result<PetState> {
        // A drag and a chat reply can arrive together. Keep both patches under the same lock.
        let connection = self.conn();
        let mut state = Self::read_pet_state(&connection)?;
        state.apply(patch);
        connection.execute(
            "UPDATE pet_state SET mood = ?1, activity = ?2, current_goal = ?3, x = ?4, y = ?5,
             opacity = ?6, last_user_interaction_at = ?7, last_agent_interaction_at = ?8,
             last_heartbeat_at = ?9 WHERE id = 1",
            params![
                state.mood,
                state.activity,
                state.current_goal,
                state.x,
                state.y,
                state.opacity,
                state.last_user_interaction_at,
                state.last_agent_interaction_at,
                state.last_heartbeat_at
            ],
        )?;
        Ok(state)
    }

    pub fn get_app_settings(&self) -> Result<AppSettings> {
        self.conn()
            .query_row(
                "SELECT pet_name, pet_size, auto_wander, wander_interval_seconds,
                    movement_speed, proactive_interaction, agent_heartbeat,
                    agent_heartbeat_interval_seconds, heartbeat_dev_mode, proactive_cooldown_minutes,
                    max_proactive_messages_per_hour, do_not_disturb, proactive_frequency,
                    quiet_hours_enabled, quiet_hours_start, quiet_hours_end
             FROM app_settings WHERE id = 1",
                [],
                |row| {
                    Ok(AppSettings {
                        pet_name: row.get(0)?,
                        pet_size: row.get(1)?,
                        auto_wander: row.get(2)?,
                        wander_interval_seconds: row.get(3)?,
                        movement_speed: row.get(4)?,
                        proactive_interaction: row.get(5)?,
                        agent_heartbeat: row.get(6)?,
                        agent_heartbeat_interval_seconds: row.get(7)?,
                        heartbeat_dev_mode: row.get(8)?,
                        proactive_cooldown_minutes: row.get(9)?,
                        max_proactive_messages_per_hour: row.get(10)?,
                        do_not_disturb: row.get(11)?,
                        proactive_frequency: row.get(12)?,
                        quiet_hours_enabled: row.get(13)?,
                        quiet_hours_start: row.get(14)?,
                        quiet_hours_end: row.get(15)?,
                    })
                },
            )
    }

    pub fn save_app_settings(&self, settings: &AppSettings) -> Result<()> {
        Self::write_settings(&self.conn(), settings, Some(settings.heartbeat_dev_mode))
    }

    // Importing a portable profile must leave local debug scheduling untouched.
    fn write_settings(
        conn: &Connection,
        settings: &AppSettings,
        dev_mode: Option<bool>,
    ) -> Result<()> {
        conn.execute(
                "UPDATE app_settings SET pet_name = ?1, pet_size = ?2, auto_wander = ?3,
                    wander_interval_seconds = ?4, movement_speed = ?5,
                    proactive_interaction = ?6, agent_heartbeat = ?7,
                    agent_heartbeat_interval_seconds = ?8, heartbeat_dev_mode = COALESCE(?9,heartbeat_dev_mode),
                    proactive_cooldown_minutes = ?10, max_proactive_messages_per_hour = ?11,
                    do_not_disturb = ?12, proactive_frequency = ?13, quiet_hours_enabled = ?14,
                    quiet_hours_start = ?15, quiet_hours_end = ?16 WHERE id = 1",
                params![
                    settings.pet_name,
                    settings.pet_size,
                    settings.auto_wander,
                    settings.wander_interval_seconds,
                    settings.movement_speed,
                    settings.proactive_interaction,
                    settings.agent_heartbeat,
                    settings.agent_heartbeat_interval_seconds,
                    dev_mode,
                    settings.proactive_cooldown_minutes,
                    settings.max_proactive_messages_per_hour,
                    settings.do_not_disturb,
                    settings.proactive_frequency,
                    settings.quiet_hours_enabled,
                    settings.quiet_hours_start,
                    settings.quiet_hours_end,
                ],
            )?;
        Ok(())
    }

    /// Replaces portable Companion state in one SQLite transaction. Provider rows,
    /// conversations, pet position, and Agent/LLM traces stay local.
    pub fn replace_companion_profile(&self, profile: &CompanionProfile) -> Result<()> {
        let mut connection = self.conn();
        let transaction = connection.transaction()?;

        transaction.execute("DELETE FROM memory_operations", [])?;
        transaction.execute("DELETE FROM memory_relations", [])?;
        transaction.execute("DELETE FROM memories", [])?;
        for memory in &profile.memories {
            transaction.execute(
                "INSERT INTO memories
                 (id, kind, content, importance, pinned, confidence, status, created_at,
                  updated_at, last_accessed_at, access_count, valid_from, valid_to,
                  source_type, source_ref)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    memory.id,
                    memory.kind,
                    memory.content,
                    memory.importance,
                    memory.pinned,
                    memory.confidence,
                    memory.status,
                    memory.created_at,
                    memory.updated_at,
                    memory.last_accessed_at,
                    memory.access_count,
                    memory.valid_from,
                    memory.valid_to,
                    memory.source_type,
                    memory.source_ref,
                ],
            )?;
        }
        for relation in &profile.relations {
            transaction.execute(
                "INSERT INTO memory_relations
                 (source_id, target_id, relation, created_at) VALUES (?1, ?2, ?3, ?4)",
                params![
                    relation.source_id,
                    relation.target_id,
                    relation.relation,
                    relation.created_at,
                ],
            )?;
        }

        Self::write_settings(&transaction, &profile.behavior, None)?;
        write_metadata(
            &transaction,
            "soul_version",
            &profile.soul_version.to_string(),
        )?;
        write_metadata(
            &transaction,
            "active_pet_pack_id",
            &profile.active_pet_pack_id,
        )?;
        transaction.commit()
    }

    pub fn get_soul_version(&self) -> Result<i64> {
        soul_version(&self.conn())
    }

    pub fn increment_soul_version(&self) -> Result<i64> {
        let conn = self.conn();
        let next = soul_version(&conn)?.saturating_add(1);
        write_metadata(&conn, "soul_version", &next.to_string())?;
        Ok(next)
    }

    pub fn get_active_pet_pack_id(&self) -> Result<String> {
        Ok(read_metadata(&self.conn(), "active_pet_pack_id")?
            .unwrap_or_else(|| BUILTIN_PET_PACK_ID.to_owned()))
    }

    pub fn set_active_pet_pack_id(&self, pet_pack_id: &str) -> Result<()> {
        write_metadata(&self.conn(), "active_pet_pack_id", pet_pack_id)
    }
}

fn soul_version(conn: &Connection) -> Result<i64> {
    Ok(read_metadata(conn, "soul_version")?
        .and_then(|v| v.parse().ok())
        .unwrap_or(1))
}

fn read_metadata(conn: &Connection, key: &str) -> Result<Option<String>> {
    conn.query_row(
        "SELECT value FROM agent_metadata WHERE key = ?1",
        [key],
        |row| row.get(0),
    )
    .optional()
}

fn write_metadata(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO agent_metadata (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )?;
    Ok(())
}
