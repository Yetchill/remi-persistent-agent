use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

use super::*;
use super::{completion::completion_endpoint, credential::CredentialBackend};
use uuid::Uuid;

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
        completion_endpoint("https://example.test/v1/")
            .unwrap()
            .as_str(),
        "https://example.test/v1/chat/completions"
    );
    assert_eq!(
        completion_endpoint("http://localhost:1234/v1/chat/completions")
            .unwrap()
            .as_str(),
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
    let store = ProviderCatalog::load(&database, &credentials);

    let (active_provider, active_model, key) =
        active_provider_request(&store, &credentials).unwrap();

    assert_eq!(active_provider.id, "deepseek");
    assert_eq!(active_model.model_id, "deepseek-test");
    assert_eq!(key.as_deref(), Some("credential-b"));
}

#[test]
fn credential_survives_runtime_recreation_and_reaches_backend_provider() {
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
        let mut runtime = ProviderCatalog::load(&database, &credentials);
        runtime
            .change_credential(
                &credentials,
                &provider_id,
                CredentialChange::Set("runtime-credential"),
            )
            .unwrap();
    }

    let reopened = Database::open(&database_path).unwrap();
    let recreated_credentials = credential_store(&backend);
    let recreated_runtime = ProviderCatalog::load(&reopened, &recreated_credentials);
    let (_, _, available) =
        active_provider_request(&recreated_runtime, &recreated_credentials).unwrap();

    assert_eq!(available.as_deref(), Some("runtime-credential"));
    assert!(recreated_runtime.providers[0].credential_configured);
    let _ = std::fs::remove_file(&database_path);
}

#[test]
fn reloading_provider_catalog_preserves_saved_credentials() {
    let backend = Arc::new(MemoryCredentialBackend::default());
    let credentials = credential_store(&backend);
    credentials.set("provider", "window-credential").unwrap();

    let database = Database::in_memory().unwrap();
    database
        .save_provider(&provider("provider", "model"))
        .unwrap();
    for _ in 0..2 {
        let catalog = ProviderCatalog::load(&database, &credentials);
        assert!(catalog.providers[0].credential_configured);
    }

    assert!(credentials.has("provider").unwrap());
    assert_eq!(backend.deletes.load(Ordering::SeqCst), 0);
}

#[test]
fn saving_model_metadata_does_not_touch_credential() {
    let database = Database::in_memory().unwrap();
    let backend = Arc::new(MemoryCredentialBackend::default());
    let credentials = credential_store(&backend);
    let mut config = provider("provider", "old-model");
    database.save_provider(&config).unwrap();
    credentials.set("provider", "metadata-credential").unwrap();

    config.models[0].model_id = "new-model".to_string();
    database.save_provider(&config).unwrap();
    let mut store = ProviderCatalog::load(&database, &credentials);
    store.refresh(&database, &credentials).unwrap();

    assert_eq!(
        credentials.get_for_provider("provider").unwrap().as_deref(),
        Some("metadata-credential")
    );
    assert_eq!(backend.writes.load(Ordering::SeqCst), 1);
    assert_eq!(backend.deletes.load(Ordering::SeqCst), 0);
}

#[test]
fn settings_mount_and_unmount_only_reads_credential_status() {
    let database = Database::in_memory().unwrap();
    let backend = Arc::new(MemoryCredentialBackend::default());
    let credentials = credential_store(&backend);
    database
        .save_provider(&provider("provider", "model"))
        .unwrap();
    credentials.set("provider", "settings-credential").unwrap();

    for _ in 0..2 {
        let settings_catalog = ProviderCatalog::load(&database, &credentials);
        assert!(settings_catalog.providers[0].credential_configured);
        drop(settings_catalog);
    }

    assert!(credentials.has("provider").unwrap());
    assert_eq!(backend.writes.load(Ordering::SeqCst), 1);
    assert_eq!(backend.deletes.load(Ordering::SeqCst), 0);
}

#[test]
fn replaced_credential_is_used_after_runtime_restart() {
    let database = Database::in_memory().unwrap();
    let backend = Arc::new(MemoryCredentialBackend::default());
    let credentials = credential_store(&backend);
    database
        .save_provider(&provider("provider", "model"))
        .unwrap();
    database
        .set_active_model("provider", "provider-model")
        .unwrap();
    let mut runtime = ProviderCatalog::load(&database, &credentials);
    runtime
        .change_credential(
            &credentials,
            "provider",
            CredentialChange::Set("first-credential"),
        )
        .unwrap();
    runtime
        .change_credential(
            &credentials,
            "provider",
            CredentialChange::Replace("replacement-credential"),
        )
        .unwrap();
    drop(runtime);

    let recreated = ProviderCatalog::load(&database, &credentials);
    let (_, _, used) = active_provider_request(&recreated, &credentials).unwrap();
    assert_eq!(used.as_deref(), Some("replacement-credential"));
}

#[test]
fn only_explicit_remove_deletes_the_credential() {
    let database = Database::in_memory().unwrap();
    let backend = Arc::new(MemoryCredentialBackend::default());
    let credentials = credential_store(&backend);
    let config = provider("provider", "model");
    database.save_provider(&config).unwrap();
    let mut store = ProviderCatalog::load(&database, &credentials);
    store
        .change_credential(
            &credentials,
            "provider",
            CredentialChange::Set("removable-credential"),
        )
        .unwrap();

    database.save_provider(&config).unwrap();
    assert_eq!(backend.deletes.load(Ordering::SeqCst), 0);
    store
        .change_credential(&credentials, "provider", CredentialChange::Remove)
        .unwrap();

    assert!(!credentials.has("provider").unwrap());
    assert!(!store.providers[0].credential_configured);
    assert_eq!(backend.deletes.load(Ordering::SeqCst), 1);
}

#[test]
fn credential_changes_are_scoped_to_saved_api_providers() {
    let backend = Arc::new(MemoryCredentialBackend::default());
    let credentials = credential_store(&backend);
    let mut catalog = ProviderCatalog::default();
    let mut account = provider("account", "model");
    account.provider_type = "codex".into();
    account.base_url.clear();
    catalog.providers.push(account);
    for id in ["missing", "account"] {
        assert!(
            catalog
                .change_credential(&credentials, id, CredentialChange::Set("unused"))
                .is_err()
        );
    }
    assert_eq!(backend.writes.load(Ordering::SeqCst), 0);
}

#[test]
fn selection_rejects_disabled_providers_and_models() {
    let mut catalog = ProviderCatalog::default();
    catalog.providers.push(provider("example", "chat"));
    assert!(catalog.enabled_model("example", "example-model").is_ok());
    catalog.providers[0].models[0].enabled = false;
    assert!(catalog.enabled_model("example", "example-model").is_err());
    catalog.providers[0].enabled = false;
    catalog.providers[0].models[0].enabled = true;
    assert!(catalog.enabled_model("example", "example-model").is_err());
}
