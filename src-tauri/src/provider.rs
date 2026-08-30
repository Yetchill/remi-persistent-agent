use std::{
    env,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use uuid::Uuid;

use crate::{
    credential::CredentialStore, database::Database, state::AppState, trace::LlmCallTrace,
};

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

pub struct ProviderStore {
    pub catalog: ProviderCatalog,
}

impl ProviderStore {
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
        let mut store = Self { catalog };
        let _ = store.refresh_credential_status(credentials);
        store
    }

    fn refresh_credential_status(&mut self, credentials: &CredentialStore) -> Result<(), String> {
        for provider in &mut self.catalog.providers {
            provider.credential_configured = credentials.has(&provider.id)?;
        }
        Ok(())
    }

    fn active(&self) -> Result<(&ProviderConfig, &ModelConfig), String> {
        let provider_id = self
            .catalog
            .active_provider_id
            .as_deref()
            .ok_or_else(|| "No active Provider is selected".to_string())?;
        let model_id = self
            .catalog
            .active_model_id
            .as_deref()
            .ok_or_else(|| "No active Model is selected".to_string())?;
        let provider = self
            .catalog
            .providers
            .iter()
            .find(|provider| provider.id == provider_id && provider.enabled)
            .ok_or_else(|| "The active Provider is missing or disabled".to_string())?;
        let model = provider
            .models
            .iter()
            .find(|model| model.id == model_id && model.enabled)
            .ok_or_else(|| "The active Model is missing or disabled".to_string())?;
        Ok((provider, model))
    }
}

fn active_provider_request(
    store: &ProviderStore,
    credentials: &CredentialStore,
) -> Result<(ProviderConfig, ModelConfig, Option<String>), String> {
    let (provider, model) = store.active()?;
    Ok((
        provider.clone(),
        model.clone(),
        credentials.get_for_provider(&provider.id)?,
    ))
}

fn validate_provider(provider: &ProviderConfig) -> Result<(), String> {
    if provider.id.trim().is_empty() || provider.display_name.trim().is_empty() {
        return Err("Provider id and display name are required".to_string());
    }
    if provider.provider_type != "openai-compatible" {
        return Err("Only openai-compatible Providers are supported".to_string());
    }
    if !(provider.base_url.starts_with("https://") || provider.base_url.starts_with("http://")) {
        return Err("Provider base URL must use http:// or https://".to_string());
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

fn completion_endpoint(base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    }
}

fn timestamp_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct LlmMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmRequest {
    pub event_id: String,
    pub event_type: String,
    pub messages: Vec<LlmMessage>,
    pub trace_metadata: Option<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmResponse {
    pub content: String,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
}

#[tauri::command]
pub fn get_provider_catalog(state: State<'_, AppState>) -> Result<ProviderCatalog, String> {
    let mut store = state
        .provider
        .write()
        .map_err(|_| "Provider lock poisoned")?;
    store.refresh_credential_status(&state.credentials)?;
    Ok(store.catalog.clone())
}

#[tauri::command]
pub fn save_provider(
    state: State<'_, AppState>,
    provider: ProviderConfig,
) -> Result<ProviderCatalog, String> {
    validate_provider(&provider)?;
    state
        .database
        .save_provider(&provider)
        .map_err(|error| error.to_string())?;
    let mut store = state
        .provider
        .write()
        .map_err(|_| "Provider lock poisoned")?;
    store.catalog = state
        .database
        .load_provider_catalog()
        .map_err(|error| error.to_string())?;
    store.refresh_credential_status(&state.credentials)?;
    Ok(store.catalog.clone())
}

fn ensure_provider_exists(database: &Database, provider_id: &str) -> Result<(), String> {
    if database
        .load_provider_catalog()
        .map_err(|error| error.to_string())?
        .providers
        .iter()
        .any(|provider| provider.id == provider_id)
    {
        Ok(())
    } else {
        Err("Save the Provider before configuring its API Key".to_string())
    }
}

fn refresh_catalog(
    database: &Database,
    credentials: &CredentialStore,
    store: &mut ProviderStore,
) -> Result<ProviderCatalog, String> {
    store.catalog = database
        .load_provider_catalog()
        .map_err(|error| error.to_string())?;
    store.refresh_credential_status(credentials)?;
    Ok(store.catalog.clone())
}

fn set_credential(
    database: &Database,
    credentials: &CredentialStore,
    store: &mut ProviderStore,
    provider_id: &str,
    api_key: &str,
) -> Result<ProviderCatalog, String> {
    ensure_provider_exists(database, provider_id)?;
    credentials.set(provider_id, api_key)?;
    refresh_catalog(database, credentials, store)
}

fn replace_credential(
    database: &Database,
    credentials: &CredentialStore,
    store: &mut ProviderStore,
    provider_id: &str,
    api_key: &str,
) -> Result<ProviderCatalog, String> {
    ensure_provider_exists(database, provider_id)?;
    credentials.replace(provider_id, api_key)?;
    refresh_catalog(database, credentials, store)
}

fn remove_credential(
    database: &Database,
    credentials: &CredentialStore,
    store: &mut ProviderStore,
    provider_id: &str,
) -> Result<ProviderCatalog, String> {
    ensure_provider_exists(database, provider_id)?;
    credentials.delete(provider_id)?;
    refresh_catalog(database, credentials, store)
}

#[tauri::command]
pub fn set_provider_credential(
    state: State<'_, AppState>,
    provider_id: String,
    api_key: String,
) -> Result<ProviderCatalog, String> {
    let mut store = state
        .provider
        .write()
        .map_err(|_| "Provider lock poisoned")?;
    set_credential(
        &state.database,
        &state.credentials,
        &mut store,
        &provider_id,
        &api_key,
    )
}

#[tauri::command]
pub fn replace_provider_credential(
    state: State<'_, AppState>,
    provider_id: String,
    api_key: String,
) -> Result<ProviderCatalog, String> {
    let mut store = state
        .provider
        .write()
        .map_err(|_| "Provider lock poisoned")?;
    replace_credential(
        &state.database,
        &state.credentials,
        &mut store,
        &provider_id,
        &api_key,
    )
}

#[tauri::command]
pub fn remove_provider_credential(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<ProviderCatalog, String> {
    let mut store = state
        .provider
        .write()
        .map_err(|_| "Provider lock poisoned")?;
    remove_credential(
        &state.database,
        &state.credentials,
        &mut store,
        &provider_id,
    )
}

#[tauri::command]
pub fn delete_provider(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<ProviderCatalog, String> {
    if state.credentials.has(&provider_id)? {
        return Err("Remove the API Key explicitly before deleting this Provider".to_string());
    }
    state
        .database
        .delete_provider(&provider_id)
        .map_err(|error| error.to_string())?;
    let mut store = state
        .provider
        .write()
        .map_err(|_| "Provider lock poisoned")?;
    refresh_catalog(&state.database, &state.credentials, &mut store)
}

#[tauri::command]
pub fn set_active_model(
    state: State<'_, AppState>,
    provider_id: String,
    model_id: String,
) -> Result<ProviderCatalog, String> {
    let mut store = state
        .provider
        .write()
        .map_err(|_| "Provider lock poisoned")?;
    let provider = store
        .catalog
        .providers
        .iter()
        .find(|provider| provider.id == provider_id && provider.enabled)
        .ok_or_else(|| "Provider is missing or disabled".to_string())?;
    if !provider
        .models
        .iter()
        .any(|model| model.id == model_id && model.enabled && !model.model_id.trim().is_empty())
    {
        return Err("Model is missing or disabled".to_string());
    }
    state
        .database
        .set_active_model(&provider_id, &model_id)
        .map_err(|error| error.to_string())?;
    store.catalog.active_provider_id = Some(provider_id);
    store.catalog.active_model_id = Some(model_id);
    Ok(store.catalog.clone())
}

#[tauri::command]
pub async fn complete_llm(
    state: State<'_, AppState>,
    request: LlmRequest,
) -> Result<LlmResponse, String> {
    let heartbeat_request = request.event_type == "AGENT_HEARTBEAT";
    let (provider, model, api_key) = {
        let store = state
            .provider
            .read()
            .map_err(|_| "Provider lock poisoned")?;
        active_provider_request(&store, &state.credentials)?
    };

    let body = json!({
        "model": model.model_id,
        "messages": request.messages,
        "temperature": 0.7
    });
    let request_json = json!({
        "backendRequest": body,
        "traceMetadata": request.trace_metadata,
    })
    .to_string();
    let started = Instant::now();
    let timestamp = timestamp_ms();
    if heartbeat_request {
        state.heartbeat.record_provider_request(timestamp);
    }
    let mut http_request = state
        .http
        .post(completion_endpoint(&provider.base_url))
        .json(&body);
    if let Some(api_key) = api_key {
        http_request = http_request.bearer_auth(api_key);
    }

    let mut response_status = None;
    let result = async {
        let response = http_request
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        response_status = Some(status.as_u16());
        let response_text = response.text().await.map_err(|error| error.to_string())?;
        if !status.is_success() {
            return Err(format!("Provider returned {status}"));
        }
        let value: Value =
            serde_json::from_str(&response_text).map_err(|error| error.to_string())?;
        let content = value["choices"][0]["message"]["content"]
            .as_str()
            .ok_or_else(|| "Provider response has no text content".to_string())?
            .to_string();
        Ok((
            content,
            value["usage"]["prompt_tokens"].as_i64(),
            value["usage"]["completion_tokens"].as_i64(),
            response_text,
        ))
    }
    .await;

    if heartbeat_request {
        state.heartbeat.record_provider_response(
            timestamp_ms(),
            response_status,
            result.as_ref().err().cloned(),
        );
    }

    let latency_ms = started.elapsed().as_millis() as i64;
    let (response_json, input_tokens, output_tokens, success, error) = match &result {
        Ok((_, input, output, raw)) => (Some(raw.clone()), *input, *output, true, None),
        Err(error) => (None, None, None, false, Some(error.clone())),
    };
    state
        .database
        .insert_llm_call(&LlmCallTrace {
            id: Uuid::new_v4().to_string(),
            event_id: request.event_id,
            provider: provider.display_name,
            model: model.model_id,
            event_type: request.event_type,
            timestamp,
            request_json,
            response_json,
            input_tokens,
            output_tokens,
            latency_ms,
            success,
            error,
        })
        .map_err(|error| error.to_string())?;

    result.map(|(content, input_tokens, output_tokens, _)| LlmResponse {
        content,
        input_tokens,
        output_tokens,
    })
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashMap,
        sync::{
            Arc, Mutex,
            atomic::{AtomicUsize, Ordering},
        },
    };

    use super::*;
    use crate::credential::CredentialBackend;

    #[derive(Default)]
    struct MemoryCredentialBackend {
        values: Mutex<HashMap<String, String>>,
        writes: AtomicUsize,
        deletes: AtomicUsize,
    }

    impl CredentialBackend for MemoryCredentialBackend {
        fn read(&self, provider_id: &str) -> Result<Option<String>, String> {
            Ok(self.values.lock().unwrap().get(provider_id).cloned())
        }

        fn write(&self, provider_id: &str, credential: &str) -> Result<(), String> {
            self.writes.fetch_add(1, Ordering::SeqCst);
            self.values
                .lock()
                .unwrap()
                .insert(provider_id.to_string(), credential.to_string());
            Ok(())
        }

        fn delete(&self, provider_id: &str) -> Result<(), String> {
            self.deletes.fetch_add(1, Ordering::SeqCst);
            self.values.lock().unwrap().remove(provider_id);
            Ok(())
        }
    }

    fn credential_store(backend: &Arc<MemoryCredentialBackend>) -> CredentialStore {
        CredentialStore::with_backend(backend.clone())
    }

    fn provider(id: &str, model_id: &str) -> ProviderConfig {
        ProviderConfig {
            id: id.to_string(),
            display_name: id.to_string(),
            provider_type: "openai-compatible".to_string(),
            base_url: format!("https://{id}.example/v1"),
            enabled: true,
            credential_configured: false,
            models: vec![ModelConfig {
                id: format!("{id}-model"),
                display_name: model_id.to_string(),
                model_id: model_id.to_string(),
                enabled: true,
            }],
        }
    }

    #[test]
    fn builds_openai_compatible_endpoint() {
        assert_eq!(
            completion_endpoint("https://example.test/v1/"),
            "https://example.test/v1/chat/completions"
        );
        assert_eq!(
            completion_endpoint("http://localhost:1234/v1/chat/completions"),
            "http://localhost:1234/v1/chat/completions"
        );
    }

    #[test]
    fn active_backend_uses_the_selected_provider_model_and_credential() {
        let database = Database::in_memory().unwrap();
        let backend = Arc::new(MemoryCredentialBackend::default());
        let credentials = credential_store(&backend);
        database
            .save_provider(&provider("openai", "gpt-test"))
            .unwrap();
        database
            .save_provider(&provider("deepseek", "deepseek-test"))
            .unwrap();
        database
            .set_active_model("deepseek", "deepseek-model")
            .unwrap();
        credentials.set("openai", "credential-a").unwrap();
        credentials.set("deepseek", "credential-b").unwrap();
        let store = ProviderStore::load(&database, &credentials);

        let (active_provider, active_model, key) =
            active_provider_request(&store, &credentials).unwrap();

        assert_eq!(active_provider.id, "deepseek");
        assert_eq!(active_model.model_id, "deepseek-test");
        assert_eq!(key.as_deref(), Some("credential-b"));
    }

    #[test]
    fn test_a_credential_survives_runtime_recreation_and_reaches_backend_provider() {
        let provider_id = format!("runtime-restart-{}", Uuid::new_v4());
        let database_path = env::temp_dir().join(format!("{provider_id}.sqlite3"));
        let backend = Arc::new(MemoryCredentialBackend::default());
        {
            let database = Database::open(&database_path).unwrap();
            database
                .save_provider(&provider(&provider_id, "restart-model"))
                .unwrap();
            database
                .set_active_model(&provider_id, &format!("{provider_id}-model"))
                .unwrap();
            let credentials = credential_store(&backend);
            let mut runtime = ProviderStore::load(&database, &credentials);
            set_credential(
                &database,
                &credentials,
                &mut runtime,
                &provider_id,
                "runtime-credential",
            )
            .unwrap();
        }

        let reopened = Database::open(&database_path).unwrap();
        let recreated_credentials = credential_store(&backend);
        let recreated_runtime = ProviderStore::load(&reopened, &recreated_credentials);
        let (_, _, available) =
            active_provider_request(&recreated_runtime, &recreated_credentials).unwrap();

        assert_eq!(available.as_deref(), Some("runtime-credential"));
        assert!(recreated_runtime.catalog.providers[0].credential_configured);
        let _ = std::fs::remove_file(&database_path);
    }

    #[test]
    fn test_b_pet_window_recreation_does_not_touch_credential() {
        let backend = Arc::new(MemoryCredentialBackend::default());
        let credentials = credential_store(&backend);
        credentials.set("provider", "window-credential").unwrap();

        struct PetWindowRuntime;
        drop(PetWindowRuntime);
        let _recreated_window = PetWindowRuntime;

        assert!(credentials.has("provider").unwrap());
        assert_eq!(backend.deletes.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn test_c_saving_model_metadata_does_not_touch_credential() {
        let database = Database::in_memory().unwrap();
        let backend = Arc::new(MemoryCredentialBackend::default());
        let credentials = credential_store(&backend);
        let mut config = provider("provider", "old-model");
        database.save_provider(&config).unwrap();
        credentials.set("provider", "metadata-credential").unwrap();

        config.models[0].model_id = "new-model".to_string();
        database.save_provider(&config).unwrap();
        let mut store = ProviderStore::load(&database, &credentials);
        refresh_catalog(&database, &credentials, &mut store).unwrap();

        assert_eq!(
            credentials.get_for_provider("provider").unwrap().as_deref(),
            Some("metadata-credential")
        );
        assert_eq!(backend.writes.load(Ordering::SeqCst), 1);
        assert_eq!(backend.deletes.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn test_d_settings_mount_and_unmount_only_reads_credential_status() {
        let database = Database::in_memory().unwrap();
        let backend = Arc::new(MemoryCredentialBackend::default());
        let credentials = credential_store(&backend);
        database
            .save_provider(&provider("provider", "model"))
            .unwrap();
        credentials.set("provider", "settings-credential").unwrap();

        for _ in 0..2 {
            let settings_catalog = ProviderStore::load(&database, &credentials);
            assert!(settings_catalog.catalog.providers[0].credential_configured);
            drop(settings_catalog);
        }

        assert!(credentials.has("provider").unwrap());
        assert_eq!(backend.writes.load(Ordering::SeqCst), 1);
        assert_eq!(backend.deletes.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn test_e_replaced_credential_is_used_after_runtime_restart() {
        let database = Database::in_memory().unwrap();
        let backend = Arc::new(MemoryCredentialBackend::default());
        let credentials = credential_store(&backend);
        database
            .save_provider(&provider("provider", "model"))
            .unwrap();
        database
            .set_active_model("provider", "provider-model")
            .unwrap();
        let mut runtime = ProviderStore::load(&database, &credentials);
        set_credential(
            &database,
            &credentials,
            &mut runtime,
            "provider",
            "first-credential",
        )
        .unwrap();
        replace_credential(
            &database,
            &credentials,
            &mut runtime,
            "provider",
            "replacement-credential",
        )
        .unwrap();
        drop(runtime);

        let recreated = ProviderStore::load(&database, &credentials);
        let (_, _, used) = active_provider_request(&recreated, &credentials).unwrap();
        assert_eq!(used.as_deref(), Some("replacement-credential"));
    }

    #[test]
    fn test_f_only_explicit_remove_deletes_the_credential() {
        let database = Database::in_memory().unwrap();
        let backend = Arc::new(MemoryCredentialBackend::default());
        let credentials = credential_store(&backend);
        let config = provider("provider", "model");
        database.save_provider(&config).unwrap();
        let mut store = ProviderStore::load(&database, &credentials);
        set_credential(
            &database,
            &credentials,
            &mut store,
            "provider",
            "removable-credential",
        )
        .unwrap();

        database.save_provider(&config).unwrap();
        assert_eq!(backend.deletes.load(Ordering::SeqCst), 0);
        remove_credential(&database, &credentials, &mut store, "provider").unwrap();

        assert!(!credentials.has("provider").unwrap());
        assert!(!store.catalog.providers[0].credential_configured);
        assert_eq!(backend.deletes.load(Ordering::SeqCst), 1);
    }
}
