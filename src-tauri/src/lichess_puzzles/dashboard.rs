use std::collections::BTreeMap;

use super::client::LichessClient;

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct PuzzlePerformance {
    pub first_wins: i32,
    pub nb: i32,
    pub performance: i32,
    pub puzzle_rating_avg: i32,
    pub replay_wins: i32,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct PuzzleThemeStats {
    pub results: PuzzlePerformance,
    pub theme: String,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct PuzzleDashboard {
    pub days: i32,
    pub global: PuzzlePerformance,
    pub themes: BTreeMap<String, PuzzleThemeStats>,
}

#[tauri::command]
#[specta::specta]
pub async fn get_dashboard(
    days: i32,
    state: tauri::State<'_, crate::AppState>,
) -> Result<PuzzleDashboard, String> {
    if !(1..=365).contains(&days) {
        return Err("INVALID_DAYS".to_string());
    }
    let token = state
        .lichess
        .credentials
        .load()?
        .ok_or_else(|| "NOT_CONNECTED".to_string())?;
    let client = LichessClient::new("https://lichess.org", state.lichess.request_gate.clone())?;
    match client
        .get_json::<PuzzleDashboard>(&format!("/api/puzzle/dashboard/{days}"), &token)
        .await
    {
        Ok(dashboard) => Ok(dashboard),
        Err(error) if error == "SESSION_EXPIRED" => {
            state.lichess.credentials.delete()?;
            Err(error)
        }
        Err(error) => Err(error),
    }
}
