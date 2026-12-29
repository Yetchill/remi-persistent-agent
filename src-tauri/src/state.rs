use std::{
    path::PathBuf,
    sync::{RwLock, RwLockReadGuard, RwLockWriteGuard, atomic::AtomicBool},
};

use reqwest::Client;

use crate::{
    database::Database,
    heartbeat::HeartbeatState,
    provider::{ProviderCatalog, credential::CredentialStore},
};

pub struct AppState {
    pub database: Database,
    provider: RwLock<ProviderCatalog>,
    pub credentials: CredentialStore,
    pub http: Client,
    pub soul_path: PathBuf,
    pub heartbeat: HeartbeatState,
    pub log_bodies: AtomicBool,
}

impl AppState {
    pub fn providers(&self) -> Result<RwLockReadGuard<'_, ProviderCatalog>, String> {
        self.provider
            .read()
            .map_err(|_| "Provider lock poisoned".into())
    }

    pub fn providers_mut(&self) -> Result<RwLockWriteGuard<'_, ProviderCatalog>, String> {
        self.provider
            .write()
            .map_err(|_| "Provider lock poisoned".into())
    }

    pub fn new(database: Database, soul_path: PathBuf, credentials: CredentialStore) -> Self {
        let provider = ProviderCatalog::load(&database, &credentials);
        Self {
            database,
            provider: RwLock::new(provider),
            credentials,
            http: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("HTTP client initialization failed"),
            soul_path,
            heartbeat: HeartbeatState::new(),
            log_bodies: AtomicBool::new(false),
        }
    }
}
