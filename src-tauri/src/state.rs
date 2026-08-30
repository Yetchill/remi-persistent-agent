use std::{path::PathBuf, sync::RwLock};

use reqwest::Client;

use crate::{
    credential::CredentialStore, database::Database, heartbeat::HeartbeatState,
    provider::ProviderStore,
};

pub struct AppState {
    pub database: Database,
    pub provider: RwLock<ProviderStore>,
    pub credentials: CredentialStore,
    pub http: Client,
    pub soul_path: PathBuf,
    pub heartbeat: HeartbeatState,
}

impl AppState {
    pub fn new(database: Database, soul_path: PathBuf, credentials: CredentialStore) -> Self {
        let provider = ProviderStore::load(&database, &credentials);
        Self {
            database,
            provider: RwLock::new(provider),
            credentials,
            http: Client::new(),
            soul_path,
            heartbeat: HeartbeatState::new(),
        }
    }
}
