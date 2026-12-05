use std::sync::Arc;

use reqwest::{header, StatusCode};
use serde::Deserialize;
use tokio::sync::Semaphore;

use super::{LichessAccountStatus, REQUEST_TIMEOUT_SECONDS};

const DEFAULT_BASE_URL: &str = "https://lichess.org";
pub(crate) const USER_AGENT: &str = concat!(
    "En Croissant/",
    env!("CARGO_PKG_VERSION"),
    " (fork d'entrainement; https://github.com/franciscoBSalgueiro/en-croissant)"
);

#[derive(Clone)]
pub(crate) struct LichessClient {
    base_url: String,
    http: reqwest::Client,
    request_gate: Arc<Semaphore>,
    retry_delay: Arc<dyn Fn(u32) -> std::time::Duration + Send + Sync>,
}

impl LichessClient {
    pub(crate) fn new(
        base_url: impl Into<String>,
        request_gate: Arc<Semaphore>,
    ) -> Result<Self, String> {
        let mut headers = header::HeaderMap::new();
        headers.insert(
            header::USER_AGENT,
            header::HeaderValue::from_static(USER_AGENT),
        );
        let http = reqwest::Client::builder()
            .default_headers(headers)
            .timeout(std::time::Duration::from_secs(REQUEST_TIMEOUT_SECONDS))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            http,
            request_gate,
            retry_delay: Arc::new(|attempt| std::time::Duration::from_secs(60 * 2u64.pow(attempt))),
        })
    }

    pub(crate) async fn account(&self, token: &str) -> Result<LichessAccount, String> {
        self.get_json("/api/account", token).await
    }

    pub(crate) async fn get_json<T: for<'de> Deserialize<'de>>(
        &self,
        path: &str,
        token: &str,
    ) -> Result<T, String> {
        for attempt in 0..3 {
            let permit = self
                .request_gate
                .acquire()
                .await
                .map_err(|error| error.to_string())?;
            let response = self
                .http
                .get(format!("{}{}", self.base_url, path))
                .bearer_auth(token)
                .send()
                .await
                .map_err(|error| error.to_string())?;
            match response.status() {
                StatusCode::TOO_MANY_REQUESTS if attempt < 2 => {
                    drop(permit);
                    tokio::time::sleep((self.retry_delay)(attempt)).await;
                }
                StatusCode::UNAUTHORIZED => return Err("SESSION_EXPIRED".to_string()),
                StatusCode::TOO_MANY_REQUESTS => return Err("RATE_LIMITED".to_string()),
                status if !status.is_success() => return Err(format!("HTTP_{}", status.as_u16())),
                _ => {
                    return response
                        .json::<T>()
                        .await
                        .map_err(|error| error.to_string())
                }
            }
        }
        Err("RATE_LIMITED".to_string())
    }

    pub(crate) async fn post_json<T: for<'de> Deserialize<'de>, B: serde::Serialize>(
        &self,
        path: &str,
        token: &str,
        body: &B,
    ) -> Result<T, String> {
        let _permit = self
            .request_gate
            .acquire()
            .await
            .map_err(|error| error.to_string())?;
        let response = self
            .http
            .post(format!("{}{}", self.base_url, path))
            .bearer_auth(token)
            .json(body)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        match response.status() {
            StatusCode::UNAUTHORIZED => Err("SESSION_EXPIRED".to_string()),
            StatusCode::TOO_MANY_REQUESTS => Err("RATE_LIMITED".to_string()),
            status if !status.is_success() => Err(format!("HTTP_{}", status.as_u16())),
            _ => response
                .json::<T>()
                .await
                .map_err(|error| error.to_string()),
        }
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct LichessAccount {
    pub username: String,
}

#[tauri::command]
#[specta::specta]
pub async fn get_account_status(
    state: tauri::State<'_, crate::AppState>,
) -> Result<LichessAccountStatus, String> {
    let token = state.lichess.credentials.load()?;
    let Some(token) = token else {
        return Ok(LichessAccountStatus {
            connected: false,
            username: None,
        });
    };
    let client = LichessClient::new(DEFAULT_BASE_URL, state.lichess.request_gate.clone())?;
    match client.account(&token).await {
        Ok(account) => Ok(LichessAccountStatus {
            connected: true,
            username: Some(account.username),
        }),
        Err(error) if error == "SESSION_EXPIRED" => {
            state.lichess.credentials.delete()?;
            Ok(LichessAccountStatus {
                connected: false,
                username: None,
            })
        }
        Err(error) => Err(error),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn revoke_token(state: tauri::State<'_, crate::AppState>) -> Result<(), String> {
    let token = state.lichess.credentials.load()?;
    if let Some(token) = token {
        let client = LichessClient::new(DEFAULT_BASE_URL, state.lichess.request_gate.clone())?;
        let _permit = client
            .request_gate
            .acquire()
            .await
            .map_err(|error| error.to_string())?;
        let response = client
            .http
            .delete(format!("{}/api/token", client.base_url))
            .bearer_auth(token)
            .send()
            .await;
        if let Err(error) = response {
            log::debug!(
                "Lichess token revocation deferred: {}",
                super::redact_sensitive(&error.to_string())
            );
        }
    }
    state.lichess.credentials.delete()
}

#[cfg(test)]
mod tests {
    use super::{LichessAccount, LichessClient, USER_AGENT};
    use axum::{http::StatusCode, response::IntoResponse, routing::get, Json, Router};
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    #[test]
    fn user_agent_is_identifiable_without_credentials() {
        assert!(USER_AGENT.contains("En Croissant"));
        assert!(USER_AGENT.contains("fork d'entrainement"));
        assert!(!USER_AGENT.contains("Bearer"));
    }

    async fn fake_server(status: StatusCode) -> (String, tokio::task::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let router = Router::new().route(
            "/api/account",
            get(move || async move {
                if status.is_success() {
                    Json(serde_json::json!({ "username": "test-user" })).into_response()
                } else {
                    status.into_response()
                }
            }),
        );
        let task = tokio::spawn(async move {
            axum::Server::from_tcp(listener)
                .unwrap()
                .serve(router.into_make_service())
                .await
                .unwrap();
        });
        (format!("http://{address}"), task)
    }

    fn test_client(base_url: String) -> LichessClient {
        let mut client = LichessClient::new(base_url, Arc::new(Semaphore::new(1))).unwrap();
        client.retry_delay = Arc::new(|_| std::time::Duration::ZERO);
        client
    }

    #[tokio::test]
    async fn fake_server_covers_expired_rate_limited_and_server_error_responses() {
        for (status, expected) in [
            (StatusCode::UNAUTHORIZED, "SESSION_EXPIRED"),
            (StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"),
            (StatusCode::INTERNAL_SERVER_ERROR, "HTTP_500"),
        ] {
            let (base_url, task) = fake_server(status).await;
            let result: Result<LichessAccount, String> =
                test_client(base_url).account("test-token").await;
            assert_eq!(result.unwrap_err(), expected);
            task.abort();
        }
    }
}
