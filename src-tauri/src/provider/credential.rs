//! Owner-only local API key storage. Codex authentication stays with the CLI.

use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

#[cfg(unix)]
use std::os::unix::{fs::OpenOptionsExt, fs::PermissionsExt};

const CREDENTIAL_FILE: &str = "providers.json";

pub(crate) trait CredentialBackend: Send + Sync {
    fn read(&self, provider_id: &str) -> Result<Option<String>, String>;
    fn write(&self, provider_id: &str, credential: &str) -> Result<(), String>;
    fn delete(&self, provider_id: &str) -> Result<(), String>;
}

struct FileCredentialBackend {
    directory: PathBuf,
    path: PathBuf,
    lock: Mutex<()>,
}

impl FileCredentialBackend {
    fn new(directory: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&directory)
            .map_err(|error| format!("Could not create the credential directory: {error}"))?;
        set_directory_permissions(&directory)?;
        Ok(Self {
            path: directory.join(CREDENTIAL_FILE),
            directory,
            lock: Mutex::new(()),
        })
    }

    fn read_all(&self) -> Result<HashMap<String, String>, String> {
        match fs::read_to_string(&self.path) {
            Ok(content) => serde_json::from_str(&content)
                .map_err(|error| format!("Could not parse the credential file: {error}")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
            Err(error) => Err(format!("Could not read the credential file: {error}")),
        }
    }

    fn persist(&self, values: &HashMap<String, String>) -> Result<(), String> {
        fs::create_dir_all(&self.directory)
            .map_err(|error| format!("Could not create the credential directory: {error}"))?;
        set_directory_permissions(&self.directory)?;
        let temporary_path = self.directory.join(".providers.json.tmp");
        let serialized = serde_json::to_vec(values)
            .map_err(|error| format!("Could not serialize the credential file: {error}"))?;
        let mut options = OpenOptions::new();
        options.create(true).truncate(true).write(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut file = options
            .open(&temporary_path)
            .map_err(|error| format!("Could not create the credential file: {error}"))?;
        file.write_all(&serialized)
            .and_then(|_| file.sync_all())
            .map_err(|error| format!("Could not persist the credential file: {error}"))?;
        fs::rename(&temporary_path, &self.path)
            .map_err(|error| format!("Could not replace the credential file: {error}"))?;
        set_file_permissions(&self.path)?;
        Ok(())
    }
}

impl CredentialBackend for FileCredentialBackend {
    fn read(&self, provider_id: &str) -> Result<Option<String>, String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "Credential file lock poisoned".to_string())?;
        Ok(self.read_all()?.get(provider_id).cloned())
    }

    fn write(&self, provider_id: &str, credential: &str) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "Credential file lock poisoned".to_string())?;
        let mut values = self.read_all()?;
        values.insert(provider_id.to_string(), credential.to_string());
        self.persist(&values)
    }

    fn delete(&self, provider_id: &str) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "Credential file lock poisoned".to_string())?;
        let mut values = self.read_all()?;
        if values.remove(provider_id).is_some() {
            self.persist(&values)?;
        }
        Ok(())
    }
}

#[cfg(unix)]
fn set_directory_permissions(path: &Path) -> Result<(), String> {
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
        .map_err(|error| format!("Could not secure the credential directory: {error}"))
}

#[cfg(not(unix))]
fn set_directory_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(unix)]
fn set_file_permissions(path: &Path) -> Result<(), String> {
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|error| format!("Could not secure the credential file: {error}"))
}

#[cfg(not(unix))]
fn set_file_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[derive(Clone)]
pub struct CredentialStore {
    backend: Arc<dyn CredentialBackend>,
}

impl CredentialStore {
    pub fn persistent(directory: PathBuf) -> Result<Self, String> {
        Ok(Self {
            backend: Arc::new(FileCredentialBackend::new(directory)?),
        })
    }

    #[cfg(test)]
    pub(crate) fn with_backend(backend: Arc<dyn CredentialBackend>) -> Self {
        Self { backend }
    }

    pub fn set(&self, provider_id: &str, credential: &str) -> Result<(), String> {
        self.validate_input(provider_id, credential)?;
        if self.has(provider_id)? {
            return Err("A credential is already configured; use Replace API Key".to_string());
        }
        self.write_and_verify(provider_id, credential)
    }

    pub fn has(&self, provider_id: &str) -> Result<bool, String> {
        self.validate_provider_id(provider_id)?;
        Ok(self.backend.read(provider_id)?.is_some())
    }

    pub fn replace(&self, provider_id: &str, credential: &str) -> Result<(), String> {
        self.validate_input(provider_id, credential)?;
        if !self.has(provider_id)? {
            return Err("No credential is configured; use Set API Key".to_string());
        }
        self.write_and_verify(provider_id, credential)
    }

    pub fn delete(&self, provider_id: &str) -> Result<(), String> {
        self.validate_provider_id(provider_id)?;
        self.backend.delete(provider_id)?;
        if self.backend.read(provider_id)?.is_some() {
            return Err("The credential file still contains the credential".to_string());
        }
        Ok(())
    }

    pub(crate) fn get_for_provider(&self, provider_id: &str) -> Result<Option<String>, String> {
        self.validate_provider_id(provider_id)?;
        self.backend.read(provider_id)
    }

    fn write_and_verify(&self, provider_id: &str, credential: &str) -> Result<(), String> {
        self.backend.write(provider_id, credential)?;
        let persisted = self
            .backend
            .read(provider_id)?
            .ok_or_else(|| "The credential file did not return the saved credential".to_string())?;
        if persisted != credential {
            return Err("The credential file did not verify the saved credential".to_string());
        }
        Ok(())
    }

    fn validate_input(&self, provider_id: &str, credential: &str) -> Result<(), String> {
        self.validate_provider_id(provider_id)?;
        if credential.trim().is_empty() {
            return Err("API Key cannot be empty".to_string());
        }
        Ok(())
    }

    fn validate_provider_id(&self, provider_id: &str) -> Result<(), String> {
        if provider_id.trim().is_empty() {
            return Err("Provider id is required".to_string());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_file_survives_restart_and_supports_replace_remove() {
        let directory = std::env::temp_dir().join(format!(
            "remi-credential-file-test-{}",
            uuid::Uuid::new_v4()
        ));
        let first = format!("temporary-{}", uuid::Uuid::new_v4());
        let replacement = format!("temporary-{}", uuid::Uuid::new_v4());

        let store = CredentialStore::persistent(directory.clone()).unwrap();
        store.set("provider", &first).unwrap();
        drop(store);

        let recreated = CredentialStore::persistent(directory.clone()).unwrap();
        assert_eq!(
            recreated.get_for_provider("provider").unwrap().as_deref(),
            Some(first.as_str())
        );
        recreated.replace("provider", &replacement).unwrap();
        drop(recreated);

        let restarted = CredentialStore::persistent(directory.clone()).unwrap();
        assert_eq!(
            restarted.get_for_provider("provider").unwrap().as_deref(),
            Some(replacement.as_str())
        );
        restarted.delete("provider").unwrap();
        assert!(!restarted.has("provider").unwrap());

        #[cfg(unix)]
        {
            assert_eq!(
                fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(directory.join(CREDENTIAL_FILE))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        let _ = fs::remove_dir_all(directory);
    }
}
