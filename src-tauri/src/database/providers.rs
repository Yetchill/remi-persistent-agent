//! Persist selected models and the active provider. Credentials are stored separately.

use super::Database;
use crate::{
    provider::{ModelConfig, ProviderCatalog, ProviderConfig},
    timestamp_ms,
};
use rusqlite::{Result, params};

impl Database {
    pub fn load_provider_catalog(&self) -> Result<ProviderCatalog> {
        let connection = self.conn();
        let mut provider_statement = connection.prepare(
            "SELECT id, name, provider_type, base_url, enabled
             FROM providers ORDER BY created_at ASC, name ASC",
        )?;
        let provider_rows = provider_statement.query_map([], |row| {
            Ok(ProviderConfig {
                id: row.get(0)?,
                display_name: row.get(1)?,
                provider_type: row.get(2)?,
                base_url: row.get(3)?,
                enabled: row.get(4)?,
                credential_configured: false,
                models: Vec::new(),
            })
        })?;
        let mut providers: Vec<ProviderConfig> = provider_rows.collect::<Result<_>>()?;
        let mut model_statement = connection.prepare(
            "SELECT id, name, model_id, enabled FROM provider_models
             WHERE provider_id = ?1 ORDER BY rowid ASC",
        )?;
        for provider in &mut providers {
            provider.models = model_statement
                .query_map([&provider.id], |row| {
                    Ok(ModelConfig {
                        id: row.get(0)?,
                        display_name: row.get(1)?,
                        model_id: row.get(2)?,
                        enabled: row.get(3)?,
                    })
                })?
                .collect::<Result<_>>()?;
        }
        let (active_provider_id, active_model_id) = connection.query_row(
            "SELECT active_provider_id, active_model_id FROM provider_selection WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok(ProviderCatalog {
            providers,
            active_provider_id,
            active_model_id,
        })
    }

    pub fn save_provider(&self, provider: &ProviderConfig) -> Result<()> {
        let now = timestamp_ms();
        let mut connection = self.conn();
        let transaction = connection.transaction()?;
        transaction.execute(
            "INSERT INTO providers
             (id, name, provider_type, base_url, enabled, has_api_key, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?6)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name,
                 provider_type = excluded.provider_type, base_url = excluded.base_url,
                 enabled = excluded.enabled, updated_at = excluded.updated_at",
            params![
                provider.id,
                provider.display_name,
                provider.provider_type,
                provider.base_url,
                provider.enabled,
                now,
            ],
        )?;
        transaction.execute(
            "DELETE FROM provider_models WHERE provider_id = ?1",
            [&provider.id],
        )?;
        for model in &provider.models {
            transaction.execute(
                "INSERT INTO provider_models (id, provider_id, name, model_id, enabled)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    model.id,
                    provider.id,
                    model.display_name,
                    model.model_id,
                    model.enabled
                ],
            )?;
        }
        transaction.execute(
            "UPDATE provider_selection SET active_provider_id = NULL, active_model_id = NULL
             WHERE id = 1 AND active_provider_id = ?1 AND (
                 ?2 = 0 OR active_model_id NOT IN (
                     SELECT id FROM provider_models WHERE provider_id = ?1 AND enabled = 1
                 )
             )",
            params![provider.id, provider.enabled],
        )?;
        transaction.commit()
    }

    pub fn delete_provider(&self, provider_id: &str) -> Result<()> {
        let mut connection = self.conn();
        let transaction = connection.transaction()?;
        transaction.execute("DELETE FROM providers WHERE id = ?1", [provider_id])?;
        transaction.execute(
            "UPDATE provider_selection SET active_provider_id = NULL, active_model_id = NULL
             WHERE id = 1 AND active_provider_id = ?1",
            [provider_id],
        )?;
        transaction.commit()
    }

    pub fn set_active_model(&self, provider_id: &str, model_id: &str) -> Result<()> {
        self.conn().execute(
            "UPDATE provider_selection SET active_provider_id = ?1, active_model_id = ?2
             WHERE id = 1",
            params![provider_id, model_id],
        )?;
        Ok(())
    }
}
