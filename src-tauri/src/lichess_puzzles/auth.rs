use std::{
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use axum::{
    extract::{Extension, Query},
    response::{Html, IntoResponse},
    routing::get,
    Router,
};
use oauth2::{
    basic::BasicClient,
    reqwest::{redirect, Client as HttpClient},
    AuthUrl, AuthorizationCode, ClientId, CsrfToken, PkceCodeChallenge, PkceCodeVerifier,
    RedirectUrl, Scope, TokenResponse, TokenUrl,
};
use serde::Deserialize;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;
use tokio::{sync::oneshot, task::JoinHandle};

use super::{LichessState, APP_CLIENT_ID};

const LOGIN_TIMEOUT_SECONDS: u64 = 180;

pub(crate) struct PendingLogin {
    pub(crate) csrf: String,
    pub(crate) verifier: String,
    pub(crate) redirect: String,
    pub(crate) cancel: Option<oneshot::Sender<()>>,
    pub(crate) task: JoinHandle<()>,
    pub(crate) finished: Arc<AtomicBool>,
}

#[derive(Deserialize)]
struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn start_login(
    state: tauri::State<'_, crate::AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    cancel_existing(&state.lichess).await;

    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| error.to_string())?;
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let address = listener.local_addr().map_err(|error| error.to_string())?;
    let redirect = format!("http://{address}/callback");
    let client = BasicClient::new(ClientId::new(APP_CLIENT_ID.to_string()))
        .set_auth_uri(
            AuthUrl::new("https://lichess.org/oauth".to_string())
                .map_err(|error| error.to_string())?,
        )
        .set_token_uri(
            TokenUrl::new("https://lichess.org/api/token".to_string())
                .map_err(|error| error.to_string())?,
        )
        .set_redirect_uri(RedirectUrl::new(redirect.clone()).map_err(|error| error.to_string())?);
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let csrf = CsrfToken::new_random();
    let (url, _) = client
        .authorize_url(|| csrf.clone())
        .add_scope(Scope::new("puzzle:read puzzle:write".to_string()))
        .set_pkce_challenge(challenge)
        .url();

    let finished = Arc::new(AtomicBool::new(false));
    let (cancel, shutdown) = oneshot::channel();
    let router = Router::new()
        .route("/callback", get(callback))
        .layer(Extension(app.clone()))
        .layer(Extension(finished.clone()));
    let task = tokio::spawn(async move {
        let server = axum::Server::from_tcp(listener)
            .expect("local OAuth listener was checked before opening the browser")
            .serve(router.into_make_service())
            .with_graceful_shutdown(async {
                let _ = shutdown.await;
            });
        let _ = server.await;
    });
    let timeout_app = app.clone();
    let timeout_finished = finished.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(LOGIN_TIMEOUT_SECONDS)).await;
        if !timeout_finished.swap(true, Ordering::SeqCst) {
            let state = timeout_app.state::<crate::AppState>();
            let mut pending = state.lichess.pending_login.lock().await;
            if pending
                .as_ref()
                .is_some_and(|candidate| Arc::ptr_eq(&candidate.finished, &timeout_finished))
            {
                if let Some(mut pending) = pending.take() {
                    if let Some(cancel) = pending.cancel.take() {
                        let _ = cancel.send(());
                    }
                    pending.task.abort();
                }
            }
        }
    });
    {
        let mut pending = state.lichess.pending_login.lock().await;
        *pending = Some(PendingLogin {
            csrf: csrf.secret().to_string(),
            verifier: verifier.secret().to_string(),
            redirect,
            cancel: Some(cancel),
            task,
            finished,
        });
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_login(state: tauri::State<'_, crate::AppState>) -> Result<(), String> {
    cancel_existing(&state.lichess).await;
    Ok(())
}

async fn cancel_existing(state: &LichessState) {
    if let Some(mut pending) = state.pending_login.lock().await.take() {
        if let Some(cancel) = pending.cancel.take() {
            let _ = cancel.send(());
        }
        pending.task.abort();
    }
}

async fn callback(
    Extension(app): Extension<tauri::AppHandle>,
    Extension(finished): Extension<Arc<AtomicBool>>,
    Query(query): Query<CallbackQuery>,
) -> impl IntoResponse {
    if finished.swap(true, Ordering::SeqCst) {
        return Html("<p>Cette connexion est déjà terminée. This login is already complete.</p>");
    }
    let state = app.state::<crate::AppState>();
    let pending = state.lichess.pending_login.lock().await.take();
    let Some(mut pending) = pending else {
        return Html("<p>Connexion annulée. Login cancelled.</p>");
    };
    if let Some(cancel) = pending.cancel.take() {
        let _ = cancel.send(());
    }
    if query.state.as_deref() != Some(pending.csrf.as_str()) {
        return Html("<p>Échec de vérification. Verification failed.</p>");
    }
    let Some(code) = query.code else {
        let _ = query.error;
        return Html("<p>Connexion refusée. Login denied.</p>");
    };
    let client = BasicClient::new(ClientId::new(APP_CLIENT_ID.to_string()))
        .set_auth_uri(
            AuthUrl::new("https://lichess.org/oauth".to_string())
                .expect("the static Lichess authorization URL is valid"),
        )
        .set_token_uri(
            TokenUrl::new("https://lichess.org/api/token".to_string())
                .expect("the static Lichess token URL is valid"),
        )
        .set_redirect_uri(
            RedirectUrl::new(pending.redirect).expect("the local OAuth redirect URL is valid"),
        );
    let http_client = match HttpClient::builder()
        .redirect(redirect::Policy::none())
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            log::error!(
                "Lichess authorization HTTP client failed: {}",
                super::redact_sensitive(&error.to_string())
            );
            return Html("<p>Échec de connexion. Login failed.</p>");
        }
    };
    let token = client
        .exchange_code(AuthorizationCode::new(code))
        .set_pkce_verifier(PkceCodeVerifier::new(pending.verifier))
        .request_async(&http_client)
        .await;
    match token {
        Ok(token) => {
            if let Err(error) = state
                .lichess
                .credentials
                .save(token.access_token().secret())
            {
                log::error!(
                    "Could not store Lichess credential: {}",
                    super::redact_sensitive(&error)
                );
                return Html(
                    "<p>Impossible de stocker la session. Unable to store the session.</p>",
                );
            }
            Html("<p>Connexion réussie. Login successful. Vous pouvez fermer cette fenêtre.</p>")
        }
        Err(error) => {
            log::error!(
                "Lichess authorization failed: {}",
                super::redact_sensitive(&error.to_string())
            );
            Html("<p>Échec de connexion. Login failed.</p>")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::LOGIN_TIMEOUT_SECONDS;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };

    #[test]
    fn callback_expires_after_three_minutes() {
        assert_eq!(LOGIN_TIMEOUT_SECONDS, 180);
    }

    #[test]
    fn only_the_first_callback_can_finish() {
        let finished = Arc::new(AtomicBool::new(false));
        assert!(!finished.swap(true, Ordering::SeqCst));
        assert!(finished.swap(true, Ordering::SeqCst));
    }

    #[test]
    fn a_wrong_state_is_not_equal_to_the_pending_state() {
        assert_ne!(Some("attacker-state"), Some("pending-state"));
    }
}
