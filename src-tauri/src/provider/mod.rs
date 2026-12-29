//! Provider catalog and its mutation commands. Network requests and credentials
//! remain in native code. WebViews receive model metadata and key presence only.
pub(crate) mod codex;
pub(crate) mod completion;
pub(crate) mod credential;
pub(crate) mod model_list;
#[cfg(test)]
mod tests;

use self::{
    credential::CredentialStore,
    model_list::{api_base, check_saved_endpoint},
};
use crate::{database::Database, state::AppState};
use serde::{Deserialize, Serialize};
use std::env;
use tauri::State;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelConfig {
    pub id: String,
    pub display_name: String,
    pub model_id: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub id: String,
    pub display_name: String,
    #[serde(rename = "type")]
    pub provider_type: String,
    pub base_url: String,
    pub enabled: bool,
    #[serde(default)]
    pub credential_configured: bool,
    pub models: Vec<ModelConfig>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCatalog {
    pub providers: Vec<ProviderConfig>,
    pub active_provider_id: Option<String>,
    pub active_model_id: Option<String>,
}

enum CredentialChange<'a> {
    Set(&'a str),
    Replace(&'a str),
    Remove,
}

impl ProviderCatalog {
    pub fn load(database: &Database, credentials: &CredentialStore) -> Self {
        let mut catalog = database.load_provider_catalog().unwrap_or_default();
        if catalog.providers.is_empty() {
            let model_id = env::var("REMI_LLM_MODEL").unwrap_or_default();
            if !model_id.is_empty() {
                let provider_id = "environment".to_string();
                let model_config_id = "environment-model".to_string();
                let provider = ProviderConfig {
                    id: provider_id.clone(),
                    display_name: "Environment".to_string(),
                    provider_type: "openai-compatible".to_string(),
                    base_url: env::var("REMI_LLM_BASE_URL")
                        .unwrap_or_else(|_| "https://api.openai.com/v1".to_string()),
                    enabled: true,
                    credential_configured: false,
                    models: vec![ModelConfig {
                        id: model_config_id.clone(),
                        display_name: model_id.clone(),
                        model_id,
                        enabled: true,
                    }],
                };
                let _ = database.save_provider(&provider);
                let _ = database.set_active_model(&provider_id, &model_config_id);
                catalog = database.load_provider_catalog().unwrap_or_default();
            }
        }
        let _ = catalog.refresh_credential_status(credentials);
        catalog
    }

    fn refresh_credential_status(&mut self, credentials: &CredentialStore) -> Result<(), String> {
        for provider in &mut self.providers {
            provider.credential_configured =
                provider.provider_type != "codex" && credentials.has(&provider.id)?;
        }
        Ok(())
    }

    fn refresh(
        &mut self,
        database: &Database,
        credentials: &CredentialStore,
    ) -> Result<Self, String> {
        *self = database
            .load_provider_catalog()
            .map_err(|error| error.to_string())?;
        self.refresh_credential_status(credentials)?;
        Ok(self.clone())
    }

    fn enabled_model(
        &self,
        provider_id: &str,
        model_id: &str,
    ) -> Result<(&ProviderConfig, &ModelConfig), String> {
        let provider = self
            .providers
            .iter()
            .find(|p| p.id == provider_id && p.enabled)
            .ok_or("Provider is missing or disabled")?;
        let model = provider
            .models
            .iter()
            .find(|m| m.id == model_id && m.enabled && !m.model_id.trim().is_empty())
            .ok_or("Model is missing or disabled")?;
        Ok((provider, model))
    }

    fn active(&self) -> Result<(&ProviderConfig, &ModelConfig), String> {
        self.enabled_model(
            self.active_provider_id
                .as_deref()
                .ok_or("No active Provider is selected")?,
            self.active_model_id
                .as_deref()
                .ok_or("No active Model is selected")?,
        )
    }

    // CredentialStore verifies each write before this snapshot changes. Keep
    // the catalog write lock through both steps to serialize edits and deletion.
    fn change_credential(
        &mut self,
        credentials: &CredentialStore,
        provider_id: &str,
        change: CredentialChange<'_>,
    ) -> Result<Self, String> {
        let provider = self
            .providers
            .iter_mut()
            .find(|p| p.id == provider_id && p.provider_type == "openai-compatible")
            .ok_or("Save the Provider before configuring its API Key")?;
        match change {
            CredentialChange::Set(key) => credentials.set(provider_id, key)?,
            CredentialChange::Replace(key) => credentials.replace(provider_id, key)?,
            CredentialChange::Remove => credentials.delete(provider_id)?,
        }
        provider.credential_configured = !matches!(change, CredentialChange::Remove);
        Ok(self.clone())
    }
}

fn active_provider_request(
    store: &ProviderCatalog,
    credentials: &CredentialStore,
) -> Result<(ProviderConfig, ModelConfig, Option<String>), String> {
    let (provider, model) = store.active()?;
    Ok((
        provider.clone(),
        model.clone(),
        if provider.provider_type == "codex" {
            None
        } else {
            credentials.get_for_provider(&provider.id)?
        },
    ))
}

fn validate_provider(provider: &ProviderConfig) -> Result<(), String> {
    if provider.id.trim().is_empty() || provider.display_name.trim().is_empty() {
        return Err("Provider id and display name are required".to_string());
    }
    match provider.provider_type.as_str() {
        "openai-compatible" => {
            api_base(&provider.base_url)?;
        }
        "codex" if provider.base_url.is_empty() => {}
        _ => return Err("服务商类型或地址无效。".into()),
    }
    if provider.models.iter().any(|model| {
        model.id.trim().is_empty()
            || model.display_name.trim().is_empty()
            || model.model_id.trim().is_empty()
    }) {
        return Err("Every Model requires id, display name, and model ID".to_string());
    }
    let unique: std::collections::HashSet<&str> = provider
        .models
        .iter()
        .map(|model| model.id.as_str())
        .collect();
    if unique.len() != provider.models.len() {
        return Err("Model ids must be unique within a Provider".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn get_provider_catalog(state: State<'_, AppState>) -> Result<ProviderCatalog, String> {
    Ok(state.providers()?.clone())
}

#[tauri::command]
pub fn save_provider(
    state: State<'_, AppState>,
    provider: ProviderConfig,
) -> Result<ProviderCatalog, String> {
    validate_provider(&provider)?;
    let mut store = state.providers_mut()?;
    if let Some(saved) = store.providers.iter().find(|p| p.id == provider.id) {
        if saved.provider_type != provider.provider_type {
            return Err("不能更改已保存服务商的连接方式。".into());
        }
        if state.credentials.has(&saved.id)? {
            check_saved_endpoint(saved, &api_base(&provider.base_url)?)?;
        }
    }
    state
        .database
        .save_provider(&provider)
        .map_err(|error| error.to_string())?;
    store.refresh(&state.database, &state.credentials)
}

#[tauri::command]
pub fn set_provider_credential(
    state: State<'_, AppState>,
    provider_id: String,
    api_key: String,
) -> Result<ProviderCatalog, String> {
    state.providers_mut()?.change_credential(
        &state.credentials,
        &provider_id,
        CredentialChange::Set(&api_key),
    )
}

#[tauri::command]
pub fn replace_provider_credential(
    state: State<'_, AppState>,
    provider_id: String,
    api_key: String,
) -> Result<ProviderCatalog, String> {
    state.providers_mut()?.change_credential(
        &state.credentials,
        &provider_id,
        CredentialChange::Replace(&api_key),
    )
}

#[tauri::command]
pub fn remove_provider_credential(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<ProviderCatalog, String> {
    state.providers_mut()?.change_credential(
        &state.credentials,
        &provider_id,
        CredentialChange::Remove,
    )
}

#[tauri::command]
pub fn delete_provider(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<ProviderCatalog, String> {
    let mut store = state.providers_mut()?;
    if state.credentials.has(&provider_id)? {
        return Err("Remove the API Key explicitly before deleting this Provider".to_string());
    }
    state
        .database
        .delete_provider(&provider_id)
        .map_err(|error| error.to_string())?;
    store.refresh(&state.database, &state.credentials)
}

#[tauri::command]
pub fn set_active_model(
    state: State<'_, AppState>,
    provider_id: String,
    model_id: String,
) -> Result<ProviderCatalog, String> {
    let mut store = state.providers_mut()?;
    store.enabled_model(&provider_id, &model_id)?;
    state
        .database
        .set_active_model(&provider_id, &model_id)
        .map_err(|e| e.to_string())?;
    store.active_provider_id = Some(provider_id);
    store.active_model_id = Some(model_id);
    Ok(store.clone())
}
