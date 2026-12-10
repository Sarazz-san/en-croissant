use super::client::LichessClient;
use super::puzzle_api::{fetch_batch, submit_batch, LichessPuzzle, Solution};
use super::LichessState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_RESERVE: i32 = 200;
const DEFAULT_THRESHOLD: i32 = 50;
const MAX_RESERVE: i32 = 1000;
const MAX_BATCH: i32 = 50;

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LichessReserveSettings {
    pub target_size: i32,
    pub refill_threshold: i32,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LichessSyncStatus {
    pub reserve_count: i32,
    pub pending_count: i32,
    pub uncertain_count: i32,
    pub last_confirmed_rating: Option<f64>,
    pub last_sync_at: Option<String>,
    pub account: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct StoredPuzzle {
    puzzle: LichessPuzzle,
    angle: String,
    difficulty: String,
}

fn now() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .to_string()
}

fn account_file(root: &Path, account: &str) -> PathBuf {
    let safe: String = account.bytes().map(|byte| format!("{byte:02x}")).collect();
    root.join("lichess-puzzles").join(format!("{safe}.sqlite3"))
}

fn open(root: &Path, account: &str) -> Result<Connection, String> {
    let path = account_file(root, account);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let connection = match Connection::open(&path) {
        Ok(connection) => connection,
        Err(error) => return Err(error.to_string()),
    };
    if initialize(&connection).is_err() {
        drop(connection);
        let corrupt = path.with_extension(format!("corrupt-{}", now()));
        let _ = std::fs::rename(&path, corrupt);
        let connection = Connection::open(&path).map_err(|error| error.to_string())?;
        initialize(&connection)
            .map_err(|error| format!("store reset after corruption: {error}"))?;
        connection
            .execute(
                "INSERT OR REPLACE INTO metadata(key,value) VALUES('username',?1)",
                [account],
            )
            .map_err(|error| error.to_string())?;
        return Ok(connection);
    }
    connection
        .execute(
            "INSERT OR REPLACE INTO metadata(key,value) VALUES('username',?1)",
            [account],
        )
        .map_err(|error| error.to_string())?;
    Ok(connection)
}

fn initialize(connection: &Connection) -> Result<(), rusqlite::Error> {
    connection.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = FULL;
         CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT);
         CREATE TABLE IF NOT EXISTS reserve (
           id TEXT PRIMARY KEY, angle TEXT NOT NULL, difficulty TEXT NOT NULL,
           puzzle_json TEXT NOT NULL, added_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS outbox (
           id TEXT PRIMARY KEY, angle TEXT NOT NULL, win INTEGER NOT NULL,
           rated INTEGER NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS seen (
           id TEXT PRIMARY KEY, reason TEXT NOT NULL, created_at TEXT NOT NULL
         );
         PRAGMA user_version = 1;",
    )
}

fn root(state: &LichessState) -> Result<PathBuf, String> {
    state
        .store_root
        .lock()
        .map_err(|_| "store root mutex poisoned".to_string())?
        .clone()
        .ok_or_else(|| "LICHESS_STORE_NOT_INITIALIZED".to_string())
}

fn validate_settings(target: i32, threshold: i32) -> Result<(), String> {
    if !(1..=MAX_RESERVE).contains(&target) || threshold < 0 || threshold > target {
        return Err("INVALID_RESERVE_SETTINGS".to_string());
    }
    Ok(())
}

fn count(connection: &Connection, table: &str, state: Option<&str>) -> Result<i32, String> {
    match state {
        Some(state) => connection
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE state = ?1"),
                [state],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string()),
        None => connection
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .map_err(|error| error.to_string()),
    }
}

fn get_setting(connection: &Connection, key: &str, default: i32) -> Result<i32, String> {
    connection
        .query_row("SELECT value FROM metadata WHERE key = ?1", [key], |row| {
            row.get::<_, String>(0)
        })
        .optional()
        .map_err(|error| error.to_string())?
        .map(|value| value.parse().unwrap_or(default))
        .ok_or_else(|| default.to_string())
}

fn write_setting(connection: &Connection, key: &str, value: i32) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO metadata(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![key, value.to_string()],
        )
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn stored_to_puzzle(raw: String) -> Result<StoredPuzzle, String> {
    serde_json::from_str(&raw).map_err(|error| format!("invalid stored puzzle: {error}"))
}

fn puzzle_matches_color(puzzle: &LichessPuzzle, color: Option<&str>) -> bool {
    color.is_none_or(|wanted| {
        let side_to_move = puzzle.fen.split_whitespace().nth(1);
        match wanted {
            "white" => side_to_move == Some("w"),
            "black" => side_to_move == Some("b"),
            _ => true,
        }
    })
}

fn state_for_account(state: &LichessState, account: &str) -> Result<Connection, String> {
    open(&root(state)?, account)
}

#[tauri::command]
#[specta::specta]
pub async fn get_next_reserved_puzzle(
    account: String,
    angle: String,
    difficulty: String,
    color: Option<String>,
    state: tauri::State<'_, crate::AppState>,
) -> Result<Option<LichessPuzzle>, String> {
    let connection = state_for_account(&state.lichess, &account)?;
    let mut statement = connection
        .prepare("SELECT puzzle_json FROM reserve WHERE angle = ?1 AND difficulty = ?2 ORDER BY added_at LIMIT 1")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![angle, difficulty], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    for row in rows {
        let stored = stored_to_puzzle(row.map_err(|error| error.to_string())?)?;
        if puzzle_matches_color(&stored.puzzle, color.as_deref()) {
            return Ok(Some(stored.puzzle));
        }
    }
    Ok(None)
}

#[tauri::command]
#[specta::specta]
pub async fn record_lichess_puzzle_result(
    account: String,
    id: String,
    angle: String,
    win: bool,
    rated: bool,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    if id.is_empty() || account.is_empty() {
        return Err("INVALID_PUZZLE_RESULT".to_string());
    }
    let mut connection = state_for_account(&state.lichess, &account)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute("DELETE FROM reserve WHERE id = ?1", [&id])
        .map_err(|error| error.to_string())?;
    if rated {
        transaction
            .execute(
                "INSERT OR IGNORE INTO outbox(id,angle,win,rated,state,created_at) VALUES(?1,?2,?3,?4,'pending',?5)",
                params![id, angle, win as i32, rated as i32, now()],
            )
            .map_err(|error| error.to_string())?;
    } else {
        transaction
            .execute(
                "INSERT OR IGNORE INTO seen(id,reason,created_at) VALUES(?1,'helped',?2)",
                params![id, now()],
            )
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn discard_lichess_puzzle(
    account: String,
    id: String,
    reason: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    let mut connection = state_for_account(&state.lichess, &account)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute("DELETE FROM reserve WHERE id = ?1", [&id])
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "INSERT OR IGNORE INTO seen(id,reason,created_at) VALUES(?1,?2,?3)",
            params![id, reason, now()],
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn migrate_lichess_recent(
    account: String,
    ids: Vec<String>,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    let mut connection = state_for_account(&state.lichess, &account)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    for id in ids.into_iter().take(300) {
        transaction
            .execute(
                "INSERT OR IGNORE INTO seen(id,reason,created_at) VALUES(?1,'migrated',?2)",
                params![id, now()],
            )
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn get_lichess_sync_status(
    account: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<LichessSyncStatus, String> {
    let connection = state_for_account(&state.lichess, &account)?;
    Ok(LichessSyncStatus {
        reserve_count: count(&connection, "reserve", None)?,
        pending_count: count(&connection, "outbox", Some("pending"))?,
        uncertain_count: count(&connection, "outbox", Some("uncertain"))?,
        last_confirmed_rating: connection
            .query_row("SELECT value FROM metadata WHERE key='rating'", [], |row| {
                row.get::<_, String>(0)
            })
            .optional()
            .map_err(|error| error.to_string())?
            .and_then(|value| value.parse().ok()),
        last_sync_at: connection
            .query_row(
                "SELECT value FROM metadata WHERE key='last_sync_at'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?,
        account,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn get_lichess_reserve_settings(
    account: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<LichessReserveSettings, String> {
    let connection = state_for_account(&state.lichess, &account)?;
    Ok(LichessReserveSettings {
        target_size: get_setting(&connection, "target_size", DEFAULT_RESERVE)?,
        refill_threshold: get_setting(&connection, "refill_threshold", DEFAULT_THRESHOLD)?,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn set_lichess_reserve_settings(
    account: String,
    target_size: i32,
    refill_threshold: i32,
    state: tauri::State<'_, crate::AppState>,
) -> Result<LichessReserveSettings, String> {
    validate_settings(target_size, refill_threshold)?;
    let connection = state_for_account(&state.lichess, &account)?;
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    write_setting(&transaction, "target_size", target_size)?;
    write_setting(&transaction, "refill_threshold", refill_threshold)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(LichessReserveSettings {
        target_size,
        refill_threshold,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn sync_lichess_puzzles(
    account: String,
    angle: String,
    difficulty: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<LichessSyncStatus, String> {
    let token = state
        .lichess
        .credentials
        .load()?
        .ok_or_else(|| "NOT_CONNECTED".to_string())?;
    let client = LichessClient::new("https://lichess.org", state.lichess.request_gate.clone())?;
    let mut connection = state_for_account(&state.lichess, &account)?;
    let pending: Vec<(String, bool, bool)> = {
        let mut query = connection
            .prepare("SELECT id,win,rated FROM outbox WHERE state IN ('pending','uncertain') AND angle=?1 ORDER BY created_at")
            .map_err(|error| error.to_string())?;
        let rows = query
            .query_map([&angle], |row| {
                Ok((
                    row.get(0)?,
                    row.get::<_, i32>(1)? != 0,
                    row.get::<_, i32>(2)? != 0,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    if !pending.is_empty() {
        for chunk in pending.chunks(MAX_BATCH as usize) {
            let response = submit_batch(
                &client,
                &token,
                &angle,
                chunk
                    .iter()
                    .map(|(id, win, rated)| Solution {
                        id: id.clone(),
                        win: *win,
                        rated: *rated,
                    })
                    .collect(),
            )
            .await?;
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            for (id, _, _) in chunk {
                transaction
                    .execute("DELETE FROM outbox WHERE id=?1", [id])
                    .map_err(|error| error.to_string())?;
            }
            if let Some(rating) = response.glicko.and_then(|glicko| glicko.rating) {
                transaction
                    .execute("INSERT INTO metadata(key,value) VALUES('rating',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [rating.to_string()])
                    .map_err(|error| error.to_string())?;
            }
            transaction
                .execute("INSERT INTO metadata(key,value) VALUES('last_sync_at',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [now()])
                .map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| error.to_string())?;
        }
    }
    let settings = LichessReserveSettings {
        target_size: get_setting(&connection, "target_size", DEFAULT_RESERVE)?,
        refill_threshold: get_setting(&connection, "refill_threshold", DEFAULT_THRESHOLD)?,
    };
    let current = count(&connection, "reserve", None)?;
    if current < settings.refill_threshold {
        let amount = (settings.target_size - current).min(MAX_BATCH).max(0) as usize;
        if amount > 0 {
            let puzzles = fetch_batch(&client, &token, &angle, amount, &difficulty).await?;
            let transaction = connection
                .transaction()
                .map_err(|error| error.to_string())?;
            for puzzle in puzzles {
                let stored = serde_json::to_string(&StoredPuzzle {
                    puzzle: puzzle.clone(),
                    angle: angle.clone(),
                    difficulty: difficulty.clone(),
                })
                .map_err(|error| error.to_string())?;
                transaction.execute("INSERT OR IGNORE INTO reserve(id,angle,difficulty,puzzle_json,added_at) SELECT ?1,?2,?3,?4,?5 WHERE NOT EXISTS (SELECT 1 FROM seen WHERE id=?1) AND NOT EXISTS (SELECT 1 FROM outbox WHERE id=?1)", params![puzzle.id, angle, difficulty, stored, now()]).map_err(|error| error.to_string())?;
            }
            transaction.commit().map_err(|error| error.to_string())?;
        }
    }
    get_lichess_sync_status(account, state).await
}

#[cfg(test)]
mod tests {
    use super::{account_file, initialize, open, puzzle_matches_color, StoredPuzzle};
    use rusqlite::Connection;
    use std::fs;

    #[test]
    fn store_schema_is_transactional_and_persistent() {
        let connection = Connection::open_in_memory().unwrap();
        initialize(&connection).unwrap();
        connection
            .execute(
                "INSERT INTO seen(id,reason,created_at) VALUES('p1','abandoned','now')",
                [],
            )
            .unwrap();
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM seen", [], |row| row.get::<_, i32>(0))
                .unwrap(),
            1
        );
    }

    #[test]
    fn stored_puzzle_round_trips() {
        let value = StoredPuzzle {
            puzzle: super::LichessPuzzle {
                id: "x".into(),
                local_id: 1,
                fen: "fen".into(),
                moves: vec![],
                rating: 1,
                themes: vec![],
            },
            angle: "mix".into(),
            difficulty: "normal".into(),
        };
        let json = serde_json::to_string(&value).unwrap();
        assert_eq!(
            serde_json::from_str::<StoredPuzzle>(&json)
                .unwrap()
                .puzzle
                .id,
            "x"
        );
    }

    #[test]
    fn accounts_are_separate_and_corruption_is_quarantined() {
        let directory = tempfile::tempdir().unwrap();
        let alice = open(directory.path(), "alice").unwrap();
        alice
            .execute(
                "INSERT INTO seen(id,reason,created_at) VALUES('p1','migrated','now')",
                [],
            )
            .unwrap();
        drop(alice);
        let bob = open(directory.path(), "bob").unwrap();
        assert_eq!(
            bob.query_row("SELECT COUNT(*) FROM seen", [], |row| row.get::<_, i32>(0))
                .unwrap(),
            0
        );
        drop(bob);

        let broken = account_file(directory.path(), "broken");
        fs::create_dir_all(broken.parent().unwrap()).unwrap();
        fs::write(&broken, b"not sqlite").unwrap();
        let repaired = open(directory.path(), "broken").unwrap();
        assert_eq!(
            repaired
                .query_row("PRAGMA user_version", [], |row| row.get::<_, i32>(0))
                .unwrap(),
            1
        );
        assert!(fs::read_dir(broken.parent().unwrap())
            .unwrap()
            .any(|entry| {
                entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .contains("corrupt-")
            }));
    }

    #[test]
    fn duplicate_seen_insert_is_idempotent_and_transaction_rolls_back() {
        let connection = Connection::open_in_memory().unwrap();
        initialize(&connection).unwrap();
        connection
            .execute(
                "INSERT INTO seen(id,reason,created_at) VALUES('p1','migrated','now')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT OR IGNORE INTO seen(id,reason,created_at) VALUES('p1','abandoned','later')",
                [],
            )
            .unwrap();
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM seen", [], |row| row.get::<_, i32>(0))
                .unwrap(),
            1
        );
        {
            let transaction = connection.unchecked_transaction().unwrap();
            transaction
                .execute(
                    "INSERT INTO seen(id,reason,created_at) VALUES('p2','migrated','now')",
                    [],
                )
                .unwrap();
        }
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM seen WHERE id='p2'", [], |row| row
                    .get::<_, i32>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn reserve_color_filter_uses_the_side_to_move() {
        let puzzle = super::LichessPuzzle {
            id: "x".into(),
            local_id: 1,
            fen: "8/8/8/8/8/8/8/8 w - - 0 1".into(),
            moves: vec![],
            rating: 1,
            themes: vec![],
        };
        assert!(puzzle_matches_color(&puzzle, None));
        assert!(puzzle_matches_color(&puzzle, Some("white")));
        assert!(!puzzle_matches_color(&puzzle, Some("black")));
    }
}
