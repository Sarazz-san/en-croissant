mod auth;
mod client;
mod credentials;
mod puzzle_api;
mod store;

pub use auth::{cancel_login, start_login};
pub use client::{get_account_status, revoke_token};
pub use puzzle_api::{get_next_puzzle, submit_puzzle_result};
pub use store::{
    discard_lichess_puzzle, get_lichess_reserve_settings, get_lichess_sync_status,
    get_next_reserved_puzzle, migrate_lichess_recent, record_lichess_puzzle_result,
    set_lichess_reserve_settings, sync_lichess_puzzles,
};

use std::sync::Arc;

use credentials::{CredentialStore, KeyringCredentialStore};
use tokio::sync::{Mutex, Semaphore};

pub(crate) const APP_CLIENT_ID: &str = "org.encroissant.app.lichess-puzzles";
pub(crate) const CREDENTIAL_SERVICE: &str = "org.encroissant.app.lichess";
pub(crate) const REQUEST_TIMEOUT_SECONDS: u64 = 20;

pub struct LichessState {
    pub(crate) credentials: Arc<dyn CredentialStore>,
    pub(crate) request_gate: Arc<Semaphore>,
    pub(crate) pending_login: Mutex<Option<auth::PendingLogin>>,
    pub(crate) store_root: std::sync::Mutex<Option<std::path::PathBuf>>,
}

impl Default for LichessState {
    fn default() -> Self {
        Self {
            credentials: Arc::new(KeyringCredentialStore),
            request_gate: Arc::new(Semaphore::new(1)),
            pending_login: Mutex::new(None),
            store_root: std::sync::Mutex::new(None),
        }
    }
}

impl LichessState {
    pub(crate) fn initialize_store(&self, root: std::path::PathBuf) {
        *self.store_root.lock().expect("store root mutex poisoned") = Some(root);
    }
}

#[cfg(test)]
impl LichessState {
    pub(crate) fn with_credentials(credentials: Arc<dyn CredentialStore>) -> Self {
        Self {
            credentials,
            request_gate: Arc::new(Semaphore::new(1)),
            pending_login: Mutex::new(None),
            store_root: std::sync::Mutex::new(None),
        }
    }
}

pub(crate) fn redact_sensitive(value: &str) -> String {
    let mut redacted = value.to_string();
    for key in [
        "access_token",
        "authorization",
        "code_verifier",
        "client_secret",
        "state",
        "code",
    ] {
        let lower = redacted.to_ascii_lowercase();
        if let Some(start) = lower.find(key) {
            let value_start = redacted[start..]
                .find('=')
                .map(|offset| start + offset + 1)
                .or_else(|| redacted[start..].find(':').map(|offset| start + offset + 1));
            if let Some(value_start) = value_start {
                let value_end = redacted[value_start..]
                    .find(['&', ',', '}'])
                    .map(|offset| value_start + offset)
                    .unwrap_or(redacted.len());
                redacted.replace_range(value_start..value_end, "[REDACTED]");
            }
        }
    }
    redacted
}

#[derive(Clone, Debug, serde::Serialize, specta::Type)]
pub struct LichessAccountStatus {
    pub connected: bool,
    pub username: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::redact_sensitive;

    #[test]
    fn never_exposes_authentication_secrets() {
        let log = redact_sensitive(
            "access_token=token-123 authorization=Bearer token-123 state=state-123 code_verifier=verifier-123",
        );
        assert!(!log.contains("token-123"));
        assert!(!log.contains("state-123"));
        assert!(!log.contains("verifier-123"));
        assert!(log.contains("[REDACTED]"));
    }

    #[test]
    fn test_state_can_use_an_in_memory_credential_store() {
        let store = std::sync::Arc::new(super::credentials::MemoryCredentialStore(
            std::sync::Mutex::new(None),
        ));
        let state = super::LichessState::with_credentials(store.clone());
        super::credentials::CredentialStore::save(store.as_ref(), "test-token").unwrap();
        assert_eq!(
            super::credentials::CredentialStore::load(store.as_ref()).unwrap(),
            Some("test-token".to_string())
        );
        assert_eq!(
            state.credentials.load().unwrap(),
            Some("test-token".to_string())
        );
    }
}
