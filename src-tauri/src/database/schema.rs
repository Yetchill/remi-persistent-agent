//! Upgrade existing databases and seed defaults in one transaction at startup.

use rusqlite::{Connection, Result, TransactionBehavior};

use crate::pet_pack::BUILTIN_PET_PACK_ID;

pub(super) fn initialize(connection: &mut Connection) -> Result<()> {
    connection.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")?;
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(include_str!("schema.sql"))?;
    // Existing profiles can predate these columns, even when the table already exists.
    ensure_columns(
        &tx,
        "memory_operations",
        &[
            ("source_event_id", "TEXT"),
            ("reason_label", "TEXT"),
            ("related_memory_ids_json", "TEXT"),
        ],
    )?;
    ensure_columns(&tx, "memories", &[("pinned", "INTEGER NOT NULL DEFAULT 0")])?;
    ensure_columns(
        &tx,
        "app_settings",
        &[
            (
                "agent_heartbeat_interval_seconds",
                "INTEGER NOT NULL DEFAULT 600",
            ),
            ("heartbeat_dev_mode", "INTEGER NOT NULL DEFAULT 0"),
            ("proactive_cooldown_minutes", "INTEGER NOT NULL DEFAULT 30"),
            (
                "max_proactive_messages_per_hour",
                "INTEGER NOT NULL DEFAULT 2",
            ),
            ("do_not_disturb", "INTEGER NOT NULL DEFAULT 0"),
            ("proactive_frequency", "TEXT NOT NULL DEFAULT 'normal'"),
            ("quiet_hours_enabled", "INTEGER NOT NULL DEFAULT 0"),
            ("quiet_hours_start", "TEXT NOT NULL DEFAULT '23:00'"),
            ("quiet_hours_end", "TEXT NOT NULL DEFAULT '08:00'"),
        ],
    )?;
    ensure_columns(
        &tx,
        "task_items",
        &[
            ("delivered_at", "INTEGER"),
            ("delivery_claimed_at", "INTEGER"),
        ],
    )?;

    tx.execute(
        "INSERT OR IGNORE INTO agent_metadata (key, value)
         VALUES ('soul_version', '1'), ('active_pet_pack_id', ?1)",
        [BUILTIN_PET_PACK_ID],
    )?;
    tx.execute_batch(
        "INSERT OR IGNORE INTO pet_state (id, energy, boredom, mood, activity, x, y, opacity)
         VALUES (1, 100.0, 0.0, 'neutral', 'idle', 0, 0, 1.0);
         INSERT OR IGNORE INTO conversations (id, created_at, updated_at) VALUES ('main', 0, 0);
         INSERT OR IGNORE INTO provider_selection (id) VALUES (1);
         INSERT OR IGNORE INTO app_settings
             (id, pet_name, pet_size, auto_wander, wander_interval_seconds,
              movement_speed, proactive_interaction, agent_heartbeat,
              agent_heartbeat_interval_seconds, heartbeat_dev_mode, proactive_cooldown_minutes,
              max_proactive_messages_per_hour, do_not_disturb, proactive_frequency,
              quiet_hours_enabled, quiet_hours_start, quiet_hours_end)
         VALUES (1, 'Remi', 'large', 0, 30, 'normal', 1, 1, 600, 0, 30, 2, 0,
                 'normal', 0, '23:00', '08:00');
         UPDATE app_settings SET agent_heartbeat_interval_seconds = 600
         WHERE agent_heartbeat_interval_seconds < 600 AND heartbeat_dev_mode = 0;",
    )?;
    migrate_once(
        &tx,
        "heartbeat_proactive_migration_v2",
        "UPDATE app_settings SET proactive_interaction = 1
         WHERE agent_heartbeat = 1 AND proactive_interaction = 0",
    )?;
    migrate_once(
        &tx,
        "heartbeat_interval_migration_v3",
        "UPDATE app_settings SET agent_heartbeat_interval_seconds = 600
         WHERE agent_heartbeat_interval_seconds = 1800 AND heartbeat_dev_mode = 0",
    )?;
    tx.commit()
}

fn migrate_once(tx: &Connection, key: &str, update: &str) -> Result<()> {
    if tx.execute(
        "INSERT OR IGNORE INTO agent_metadata (key,value) VALUES (?1,'applied')",
        [key],
    )? == 1
    {
        tx.execute(update, [])?;
    }
    Ok(())
}

fn ensure_columns(conn: &Connection, table: &str, columns: &[(&str, &str)]) -> Result<()> {
    let names = conn
        .prepare("SELECT name FROM pragma_table_info(?1)")?
        .query_map([table], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>>>()?;
    for &(column, definition) in columns {
        if !names.iter().any(|name| name == column) {
            conn.execute(
                &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
                [],
            )?;
        }
    }
    Ok(())
}
