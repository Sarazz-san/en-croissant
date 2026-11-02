use std::{
    collections::HashSet,
    fs::{create_dir_all, rename},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};

use once_cell::sync::Lazy;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};

use crate::error::Error;

const FORMAT_VERSION: u32 = 1;
const FILE_NAME: &str = "puzzle-history.sqlite3";
static HISTORY_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
static QUARANTINE_SEQUENCE: AtomicU64 = AtomicU64::new(0);
static SESSION_RESTORED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static VALIDATED_HISTORY_FILES: Lazy<Mutex<HashSet<PathBuf>>> =
    Lazy::new(|| Mutex::new(HashSet::new()));

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleAttempt {
    pub id: String,
    pub source_type: String,
    pub database: Option<String>,
    pub puzzle_id: Option<i32>,
    pub rating: Option<i32>,
    pub themes: Vec<String>,
    pub player_color: Option<String>,
    pub timestamp: String,
    pub result: String,
    pub time_spent_ms: u32,
    pub hints_used: u32,
    pub used_help: bool,
    pub solution_shown: bool,
    pub second_chance: Option<bool>,
    pub mode: String,
    pub custom_fen: Option<String>,
    pub custom_moves: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleSessionEntry {
    pub position: i32,
    pub id: String,
    pub database: String,
    pub puzzle_id: i32,
    pub rating: i32,
    pub themes: Vec<String>,
    pub player_color: String,
    pub completion: String,
    pub time_spent_ms: u32,
    pub hints_used: u32,
    pub solution_shown: bool,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleSessionState {
    pub entries: Vec<PuzzleSessionEntry>,
    pub current_position: Option<i32>,
    pub warning: Option<String>,
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NewPuzzleSessionEntry {
    pub id: String,
    pub database: String,
    pub puzzle_id: i32,
    pub rating: i32,
    pub themes: Vec<String>,
    pub player_color: String,
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FinishPuzzleInput {
    pub session_entry_id: String,
    pub result: String,
    pub time_spent_ms: u32,
    pub hints_used: u32,
    pub solution_shown: bool,
    pub timestamp: String,
}

#[derive(Debug, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleHistoryExport {
    pub version: u32,
    pub attempts: Vec<PuzzleAttempt>,
}

pub(crate) fn sqlite_error(error: rusqlite::Error) -> Error {
    Error::Sqlite(Box::new(error))
}

pub fn history_path(app: &AppHandle) -> Result<PathBuf, Error> {
    let directory = app.path().app_data_dir()?;
    create_dir_all(&directory)?;
    Ok(history_file_in(&directory))
}

pub(crate) fn history_file_in(directory: &Path) -> PathBuf {
    directory.join(FILE_NAME)
}

fn quarantine_corrupt_file(path: &Path) -> Result<PathBuf, Error> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let filename = path
        .file_name()
        .ok_or_else(|| std::io::Error::other("Puzzle history file has no filename"))?
        .to_string_lossy();
    loop {
        let sequence = QUARANTINE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let destination = parent.join(format!(
            "{filename}.corrupt-{}-{sequence}",
            std::process::id()
        ));
        if destination.exists() {
            continue;
        }
        match rename(path, &destination) {
            Ok(()) => return Ok(destination),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.into()),
        }
    }
}

fn create_schema(connection: &mut Connection) -> Result<(), Error> {
    let transaction = connection.transaction().map_err(sqlite_error)?;
    transaction
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS attempts (
                id TEXT PRIMARY KEY NOT NULL,
                source_type TEXT NOT NULL,
                database_path TEXT,
                puzzle_id INTEGER,
                rating INTEGER,
                themes_json TEXT NOT NULL,
                player_color TEXT,
                timestamp TEXT NOT NULL,
                result TEXT NOT NULL,
                time_spent_ms INTEGER NOT NULL,
                hints_used INTEGER NOT NULL,
                used_help INTEGER NOT NULL,
                solution_shown INTEGER NOT NULL,
                second_chance INTEGER,
                mode TEXT NOT NULL,
                custom_fen TEXT,
                custom_moves TEXT
            );
            CREATE INDEX IF NOT EXISTS attempts_database_puzzle
                ON attempts(database_path, puzzle_id);
            CREATE INDEX IF NOT EXISTS attempts_timestamp
                ON attempts(timestamp DESC);
            CREATE TABLE IF NOT EXISTS session_entries (
                position INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL UNIQUE,
                database_path TEXT NOT NULL,
                puzzle_id INTEGER NOT NULL,
                rating INTEGER NOT NULL,
                themes_json TEXT NOT NULL,
                player_color TEXT NOT NULL,
                completion TEXT NOT NULL DEFAULT 'incomplete',
                time_spent_ms INTEGER NOT NULL DEFAULT 0,
                hints_used INTEGER NOT NULL DEFAULT 0,
                solution_shown INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS session_database_puzzle
                ON session_entries(database_path, puzzle_id);
            CREATE TABLE IF NOT EXISTS session_metadata (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL
            );",
        )
        .map_err(sqlite_error)?;
    transaction
        .pragma_update(None, "user_version", FORMAT_VERSION)
        .map_err(sqlite_error)?;
    transaction.commit().map_err(sqlite_error)?;
    Ok(())
}

fn required_tables_exist(connection: &Connection) -> Result<bool, Error> {
    let count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
             WHERE type = 'table'
               AND name IN ('attempts', 'session_entries', 'session_metadata')",
            [],
            |row| row.get(0),
        )
        .map_err(sqlite_error)?;
    Ok(count == 3)
}

fn is_database_corruption(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(code, _)
            if matches!(
                code.code,
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
            )
    )
}

fn open_configured_connection(path: &Path) -> Result<Connection, rusqlite::Error> {
    let connection = Connection::open(path)?;
    connection.busy_timeout(std::time::Duration::from_secs(5))?;
    connection.pragma_update(None, "synchronous", "FULL")?;
    Ok(connection)
}

fn open_history(path: &Path) -> Result<(Connection, bool), Error> {
    let mut recovered = false;
    let mut connection = match open_configured_connection(path) {
        Ok(connection) => connection,
        Err(error) if path.exists() && is_database_corruption(&error) => {
            quarantine_corrupt_file(path)?;
            recovered = true;
            open_configured_connection(path).map_err(sqlite_error)?
        }
        Err(error) => return Err(sqlite_error(error)),
    };

    let version =
        match connection.pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0)) {
            Ok(version) => version,
            Err(error) if path.exists() && is_database_corruption(&error) => {
                drop(connection);
                quarantine_corrupt_file(path)?;
                recovered = true;
                connection = open_configured_connection(path).map_err(sqlite_error)?;
                0
            }
            Err(error) => return Err(sqlite_error(error)),
        };

    if version > FORMAT_VERSION {
        return Err(Error::UnsupportedPuzzleHistoryVersion(version));
    }
    if version == 0 && required_tables_exist(&connection)? {
        drop(connection);
        quarantine_corrupt_file(path)?;
        recovered = true;
        connection = Connection::open(path).map_err(sqlite_error)?;
    }
    if version == FORMAT_VERSION && !required_tables_exist(&connection)? {
        drop(connection);
        quarantine_corrupt_file(path)?;
        recovered = true;
        connection = Connection::open(path).map_err(sqlite_error)?;
    }
    let needs_integrity_check = !VALIDATED_HISTORY_FILES.lock().unwrap().contains(path);
    if needs_integrity_check && !recovered {
        let integrity =
            connection.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0));
        match integrity {
            Ok(integrity) if integrity == "ok" => {}
            Ok(_) => {
                drop(connection);
                quarantine_corrupt_file(path)?;
                recovered = true;
                connection = open_configured_connection(path).map_err(sqlite_error)?;
            }
            Err(error) if is_database_corruption(&error) => {
                drop(connection);
                quarantine_corrupt_file(path)?;
                recovered = true;
                connection = open_configured_connection(path).map_err(sqlite_error)?;
            }
            Err(error) => return Err(sqlite_error(error)),
        }
    }
    if version != FORMAT_VERSION || recovered {
        create_schema(&mut connection)?;
    }
    VALIDATED_HISTORY_FILES
        .lock()
        .unwrap()
        .insert(path.to_path_buf());
    Ok((connection, recovered))
}

pub(crate) fn with_history<T>(
    path: &Path,
    operation: impl FnOnce(&mut Connection, bool) -> Result<T, Error>,
) -> Result<T, Error> {
    let _guard = HISTORY_LOCK.lock().unwrap();
    let (mut connection, recovered) = open_history(path)?;
    operation(&mut connection, recovered)
}

fn decode_themes(value: &str, index: usize) -> rusqlite::Result<Vec<String>> {
    serde_json::from_str(value).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

fn read_session_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<PuzzleSessionEntry> {
    let themes: String = row.get(5)?;
    Ok(PuzzleSessionEntry {
        position: row.get(0)?,
        id: row.get(1)?,
        database: row.get(2)?,
        puzzle_id: row.get(3)?,
        rating: row.get(4)?,
        themes: decode_themes(&themes, 5)?,
        player_color: row.get(6)?,
        completion: row.get(7)?,
        time_spent_ms: row.get(8)?,
        hints_used: row.get(9)?,
        solution_shown: row.get(10)?,
    })
}

fn get_session_state(
    connection: &Connection,
    recovered: bool,
) -> Result<PuzzleSessionState, Error> {
    let mut statement = connection
        .prepare(
            "SELECT position, id, database_path, puzzle_id, rating, themes_json, player_color,
                    completion, time_spent_ms, hints_used, solution_shown
             FROM session_entries ORDER BY position",
        )
        .map_err(sqlite_error)?;
    let entries = statement
        .query_map([], read_session_entry)
        .map_err(sqlite_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sqlite_error)?;
    let current_position = connection
        .query_row(
            "SELECT value FROM session_metadata WHERE key = 'current_position'",
            [],
            |row| {
                let value: String = row.get(0)?;
                value.parse::<i32>().map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })
            },
        )
        .optional()
        .map_err(sqlite_error)?;
    Ok(PuzzleSessionState {
        entries,
        current_position,
        warning: recovered.then(|| "PUZZLE_HISTORY_RECOVERED".to_owned()),
    })
}

#[tauri::command]
#[specta::specta]
pub fn load_puzzle_session(app: AppHandle) -> Result<PuzzleSessionState, Error> {
    let path = history_path(&app)?;
    with_history(&path, |connection, recovered| {
        if !SESSION_RESTORED.swap(true, Ordering::SeqCst) {
            connection
                .execute(
                    "UPDATE session_entries SET time_spent_ms = 0 WHERE completion = 'incomplete'",
                    [],
                )
                .map_err(sqlite_error)?;
        }
        get_session_state(connection, recovered)
    })
}

#[tauri::command]
#[specta::specta]
pub fn add_puzzle_to_session(
    app: AppHandle,
    entry: NewPuzzleSessionEntry,
) -> Result<PuzzleSessionState, Error> {
    if !matches!(entry.player_color.as_str(), "white" | "black") {
        return Err(std::io::Error::other("Invalid puzzle player color").into());
    }
    let path = history_path(&app)?;
    with_history(&path, |connection, recovered| {
        let themes = serde_json::to_string(&entry.themes)
            .map_err(|error| Error::Io(Box::new(std::io::Error::other(error))))?;
        connection
            .execute(
                "INSERT OR IGNORE INTO session_entries
                    (id, database_path, puzzle_id, rating, themes_json, player_color)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    entry.id,
                    entry.database,
                    entry.puzzle_id,
                    entry.rating,
                    themes,
                    entry.player_color
                ],
            )
            .map_err(sqlite_error)?;
        let position: i32 = connection
            .query_row(
                "SELECT position FROM session_entries WHERE id = ?1",
                [&entry.id],
                |row| row.get(0),
            )
            .map_err(sqlite_error)?;
        connection
            .execute(
                "INSERT INTO session_metadata(key, value) VALUES ('current_position', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [position.to_string()],
            )
            .map_err(sqlite_error)?;
        get_session_state(connection, recovered)
    })
}

#[tauri::command]
#[specta::specta]
pub fn select_puzzle_session_entry(
    app: AppHandle,
    position: i32,
) -> Result<PuzzleSessionState, Error> {
    let path = history_path(&app)?;
    with_history(&path, |connection, recovered| {
        select_session_position(connection, position)?;
        get_session_state(connection, recovered)
    })
}

fn select_session_position(connection: &Connection, position: i32) -> Result<(), Error> {
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM session_entries WHERE position = ?1)",
            [position],
            |row| row.get(0),
        )
        .map_err(sqlite_error)?;
    if exists {
        connection
            .execute(
                "INSERT INTO session_metadata(key, value) VALUES ('current_position', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [position.to_string()],
            )
            .map_err(sqlite_error)?;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn update_puzzle_session_progress(
    app: AppHandle,
    session_entry_id: String,
    time_spent_ms: u32,
    hints_used: u32,
) -> Result<(), Error> {
    let path = history_path(&app)?;
    with_history(&path, |connection, _| {
        connection
            .execute(
                "UPDATE session_entries SET time_spent_ms = ?2, hints_used = ?3 WHERE id = ?1",
                params![session_entry_id, time_spent_ms, hints_used],
            )
            .map_err(sqlite_error)?;
        Ok(())
    })
}

fn insert_attempt(transaction: &Transaction<'_>, attempt: &PuzzleAttempt) -> Result<bool, Error> {
    if attempt.id.trim().is_empty()
        || !matches!(attempt.result.as_str(), "solved" | "failed" | "abandoned")
        || attempt.mode.trim().is_empty()
    {
        return Err(std::io::Error::other("Invalid puzzle history entry").into());
    }
    let themes = serde_json::to_string(&attempt.themes)
        .map_err(|error| Error::Io(Box::new(std::io::Error::other(error))))?;
    let inserted = transaction
        .execute(
            "INSERT OR IGNORE INTO attempts
                (id, source_type, database_path, puzzle_id, rating, themes_json, player_color,
                 timestamp, result, time_spent_ms, hints_used, used_help, solution_shown,
                 second_chance, mode, custom_fen, custom_moves)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                attempt.id,
                attempt.source_type,
                attempt.database,
                attempt.puzzle_id,
                attempt.rating,
                themes,
                attempt.player_color,
                attempt.timestamp,
                attempt.result,
                attempt.time_spent_ms,
                attempt.hints_used,
                attempt.used_help,
                attempt.solution_shown,
                attempt.second_chance,
                attempt.mode,
                attempt.custom_fen,
                attempt.custom_moves,
            ],
        )
        .map_err(sqlite_error)?;
    Ok(inserted > 0)
}

#[tauri::command]
#[specta::specta]
pub fn finish_puzzle_session_entry(
    app: AppHandle,
    input: FinishPuzzleInput,
) -> Result<PuzzleSessionState, Error> {
    if !matches!(input.result.as_str(), "solved" | "failed" | "abandoned") {
        return Err(std::io::Error::other("Invalid puzzle result").into());
    }
    let path = history_path(&app)?;
    with_history(&path, |connection, recovered| {
        let transaction = connection.transaction().map_err(sqlite_error)?;
        let row: Option<PuzzleSessionEntry> = transaction
            .query_row(
                "SELECT position, id, database_path, puzzle_id, rating, themes_json, player_color,
                        completion, time_spent_ms, hints_used, solution_shown
                 FROM session_entries WHERE id = ?1",
                [&input.session_entry_id],
                read_session_entry,
            )
            .optional()
            .map_err(sqlite_error)?;
        if let Some(entry) = row {
            if entry.completion == "incomplete" {
                let attempt = PuzzleAttempt {
                    id: entry.id.clone(),
                    source_type: "lichess".to_owned(),
                    database: Some(entry.database.clone()),
                    puzzle_id: Some(entry.puzzle_id),
                    rating: Some(entry.rating),
                    themes: entry.themes.clone(),
                    player_color: Some(entry.player_color.clone()),
                    timestamp: input.timestamp,
                    result: input.result.clone(),
                    time_spent_ms: input.time_spent_ms,
                    hints_used: input.hints_used,
                    used_help: input.result == "solved" && input.hints_used > 0,
                    solution_shown: input.solution_shown,
                    second_chance: None,
                    mode: "normal".to_owned(),
                    custom_fen: None,
                    custom_moves: None,
                };
                insert_attempt(&transaction, &attempt)?;
                transaction
                    .execute(
                        "UPDATE session_entries
                         SET completion = ?2, time_spent_ms = ?3, hints_used = ?4,
                             solution_shown = ?5
                         WHERE id = ?1",
                        params![
                            input.session_entry_id,
                            input.result,
                            input.time_spent_ms,
                            input.hints_used,
                            input.solution_shown
                        ],
                    )
                    .map_err(sqlite_error)?;
            }
        }
        transaction.commit().map_err(sqlite_error)?;
        get_session_state(connection, recovered)
    })
}

#[tauri::command]
#[specta::specta]
pub fn clear_puzzle_session(app: AppHandle) -> Result<(), Error> {
    let path = history_path(&app)?;
    with_history(&path, |connection, _| clear_session(connection))
}

fn clear_session(connection: &mut Connection) -> Result<(), Error> {
    let transaction = connection.transaction().map_err(sqlite_error)?;
    transaction
        .execute_batch("DELETE FROM session_entries; DELETE FROM session_metadata;")
        .map_err(sqlite_error)?;
    transaction.commit().map_err(sqlite_error)
}

fn read_attempt(row: &rusqlite::Row<'_>) -> rusqlite::Result<PuzzleAttempt> {
    let themes: String = row.get(5)?;
    Ok(PuzzleAttempt {
        id: row.get(0)?,
        source_type: row.get(1)?,
        database: row.get(2)?,
        puzzle_id: row.get(3)?,
        rating: row.get(4)?,
        themes: decode_themes(&themes, 5)?,
        player_color: row.get(6)?,
        timestamp: row.get(7)?,
        result: row.get(8)?,
        time_spent_ms: row.get(9)?,
        hints_used: row.get(10)?,
        used_help: row.get(11)?,
        solution_shown: row.get(12)?,
        second_chance: row.get(13)?,
        mode: row.get(14)?,
        custom_fen: row.get(15)?,
        custom_moves: row.get(16)?,
    })
}

const ATTEMPT_COLUMNS: &str =
    "id, source_type, database_path, puzzle_id, rating, themes_json, player_color,
     timestamp, result, time_spent_ms, hints_used, used_help, solution_shown,
     second_chance, mode, custom_fen, custom_moves";

fn read_all_attempts(connection: &Connection) -> Result<Vec<PuzzleAttempt>, Error> {
    let mut statement = connection
        .prepare(&format!(
            "SELECT {ATTEMPT_COLUMNS} FROM attempts ORDER BY timestamp, id"
        ))
        .map_err(sqlite_error)?;
    let rows = statement
        .query_map([], read_attempt)
        .map_err(sqlite_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sqlite_error)?;
    Ok(rows)
}

#[tauri::command]
#[specta::specta]
pub fn export_puzzle_history(app: AppHandle) -> Result<PuzzleHistoryExport, Error> {
    let path = history_path(&app)?;
    with_history(&path, |connection, _| {
        Ok(PuzzleHistoryExport {
            version: FORMAT_VERSION,
            attempts: read_all_attempts(connection)?,
        })
    })
}

#[tauri::command]
#[specta::specta]
pub fn import_puzzle_history(app: AppHandle, history: PuzzleHistoryExport) -> Result<u32, Error> {
    if history.version != FORMAT_VERSION {
        return Err(Error::UnsupportedPuzzleHistoryVersion(history.version));
    }
    let path = history_path(&app)?;
    with_history(&path, |connection, _| {
        import_attempts(connection, &history.attempts)
    })
}

fn import_attempts(connection: &mut Connection, attempts: &[PuzzleAttempt]) -> Result<u32, Error> {
    let transaction = connection.transaction().map_err(sqlite_error)?;
    let mut inserted = 0;
    for attempt in attempts {
        if insert_attempt(&transaction, attempt)? {
            inserted += 1;
        }
    }
    transaction.commit().map_err(sqlite_error)?;
    Ok(inserted as u32)
}

#[tauri::command]
#[specta::specta]
pub fn reset_puzzle_history(app: AppHandle) -> Result<(), Error> {
    let path = history_path(&app)?;
    with_history(&path, |connection, _| {
        let transaction = connection.transaction().map_err(sqlite_error)?;
        transaction
            .execute_batch(
                "DELETE FROM attempts; DELETE FROM session_entries; DELETE FROM session_metadata;",
            )
            .map_err(sqlite_error)?;
        transaction.commit().map_err(sqlite_error)?;
        Ok(())
    })
}

pub fn seen_puzzle_ids(
    path: &Path,
    database: &str,
) -> Result<std::collections::HashSet<i32>, Error> {
    with_history(path, |connection, _| {
        let mut statement = connection
            .prepare(
                "SELECT puzzle_id FROM attempts
                 WHERE puzzle_id IS NOT NULL AND database_path = ?1
                 UNION
                 SELECT puzzle_id FROM session_entries WHERE database_path = ?1",
            )
            .map_err(sqlite_error)?;
        let ids = statement
            .query_map([database], |row| row.get(0))
            .map_err(sqlite_error)?
            .collect::<Result<std::collections::HashSet<_>, _>>()
            .map_err(sqlite_error)?;
        Ok(ids)
    })
}

#[cfg(test)]
pub fn attempt_count_for_test(path: &Path) -> Result<i64, Error> {
    with_history(path, |connection, _| {
        connection
            .query_row("SELECT COUNT(*) FROM attempts", [], |row| row.get(0))
            .map_err(sqlite_error)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::Arc, thread};

    fn test_path(directory: &tempfile::TempDir) -> PathBuf {
        history_file_in(directory.path())
    }

    fn make_attempt(id: impl Into<String>) -> PuzzleAttempt {
        PuzzleAttempt {
            id: id.into(),
            source_type: "lichess".to_owned(),
            database: Some("fixture.duckdb".to_owned()),
            puzzle_id: Some(12),
            rating: Some(1200),
            themes: vec!["fork".to_owned()],
            player_color: Some("white".to_owned()),
            timestamp: "1970-01-01T00:00:00.010Z".to_owned(),
            result: "solved".to_owned(),
            time_spent_ms: 500,
            hints_used: 1,
            used_help: true,
            solution_shown: false,
            second_chance: None,
            mode: "normal".to_owned(),
            custom_fen: None,
            custom_moves: None,
        }
    }

    #[test]
    fn initializes_versioned_history_and_reads_empty_state() {
        let directory = tempfile::tempdir().unwrap();
        let path = test_path(&directory);
        let (connection, recovered) = open_history(&path).unwrap();
        assert!(!recovered);
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))
                .unwrap(),
            FORMAT_VERSION
        );
        assert_eq!(
            get_session_state(&connection, false).unwrap().entries.len(),
            0
        );
    }

    #[test]
    fn quarantines_corrupt_file_and_preserves_its_contents() {
        let directory = tempfile::tempdir().unwrap();
        let path = test_path(&directory);
        let contents = b"not a sqlite database";
        std::fs::write(&path, contents).unwrap();

        let (_, recovered) = open_history(&path).unwrap();

        assert!(recovered);
        assert!(path.exists());
        let preserved = std::fs::read_dir(directory.path())
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .find(|candidate| candidate != &path)
            .unwrap();
        assert_eq!(std::fs::read(preserved).unwrap(), contents);
    }

    #[test]
    fn rejects_unknown_format_versions_without_replacing_the_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = test_path(&directory);
        let connection = Connection::open(&path).unwrap();
        connection
            .pragma_update(None, "user_version", FORMAT_VERSION + 1)
            .unwrap();
        drop(connection);

        assert!(matches!(
            open_history(&path),
            Err(Error::UnsupportedPuzzleHistoryVersion(_))
        ));
        let connection = Connection::open(&path).unwrap();
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))
                .unwrap(),
            FORMAT_VERSION + 1
        );
    }

    #[test]
    fn concurrent_attempt_writes_are_serialized_and_export_import_deduplicates() {
        let directory = tempfile::tempdir().unwrap();
        let path = Arc::new(test_path(&directory));
        let mut workers = Vec::new();
        for index in 0..8 {
            let path = Arc::clone(&path);
            workers.push(thread::spawn(move || {
                with_history(&path, |connection, _| {
                    let transaction = connection.transaction().map_err(sqlite_error)?;
                    for item in 0..100 {
                        insert_attempt(&transaction, &make_attempt(format!("{index}-{item}")))?;
                    }
                    transaction.commit().map_err(sqlite_error)
                })
                .unwrap();
            }));
        }
        for worker in workers {
            worker.join().unwrap();
        }
        let attempts = with_history(&path, |connection, _| read_all_attempts(connection)).unwrap();
        assert_eq!(attempts.len(), 800);

        let duplicate_export = vec![attempts[0].clone(), attempts[0].clone()];
        let inserted = with_history(&path, |connection, _| {
            import_attempts(connection, &duplicate_export)
        })
        .unwrap();
        assert_eq!(inserted, 0);
        assert_eq!(attempt_count_for_test(&path).unwrap(), 800);
    }

    #[test]
    fn clearing_the_session_keeps_the_durable_attempt_journal() {
        let directory = tempfile::tempdir().unwrap();
        let path = test_path(&directory);
        with_history(&path, |connection, _| {
            let transaction = connection.transaction().map_err(sqlite_error)?;
            insert_attempt(&transaction, &make_attempt("attempt-1"))?;
            transaction
                .execute(
                    "INSERT INTO session_entries
                     (id, database_path, puzzle_id, rating, themes_json, player_color)
                     VALUES ('session-1', 'fixture.duckdb', 12, 1200, '[]', 'white')",
                    [],
                )
                .map_err(sqlite_error)?;
            transaction.commit().map_err(sqlite_error)
        })
        .unwrap();

        with_history(&path, |connection, _| clear_session(connection)).unwrap();

        assert_eq!(attempt_count_for_test(&path).unwrap(), 1);
        let session = with_history(&path, |connection, recovered| {
            get_session_state(connection, recovered)
        })
        .unwrap();
        assert!(session.entries.is_empty());
    }

    #[test]
    fn rolling_back_a_write_keeps_the_journal_atomic() {
        let directory = tempfile::tempdir().unwrap();
        let path = test_path(&directory);
        let write_result: Result<(), Error> = with_history(&path, |connection, _| {
            let transaction = connection.transaction().map_err(sqlite_error)?;
            insert_attempt(&transaction, &make_attempt("partial"))?;
            Err(std::io::Error::other("simulated interruption").into())
        });
        assert!(write_result.is_err());
        assert_eq!(attempt_count_for_test(&path).unwrap(), 0);
    }

    #[test]
    fn selecting_a_session_entry_does_not_create_an_attempt_even_if_its_database_is_missing() {
        let directory = tempfile::tempdir().unwrap();
        let path = test_path(&directory);
        with_history(&path, |connection, _| {
            connection
                .execute(
                    "INSERT INTO session_entries
                     (id, database_path, puzzle_id, rating, themes_json, player_color)
                     VALUES ('session-1', 'missing.duckdb', 12, 1200, '[]', 'white')",
                    [],
                )
                .map_err(sqlite_error)?;
            select_session_position(connection, 1)?;
            Ok(())
        })
        .unwrap();

        assert_eq!(attempt_count_for_test(&path).unwrap(), 0);
        let session = with_history(&path, |connection, recovered| {
            get_session_state(connection, recovered)
        })
        .unwrap();
        assert_eq!(session.current_position, Some(1));
        assert_eq!(session.entries[0].database, "missing.duckdb");
    }

    #[test]
    fn history_file_is_placed_in_its_own_data_directory() {
        let directory = tempfile::tempdir().unwrap();
        let app_data = directory.path().join("app-data");
        let puzzle_data = directory.path().join("puzzles");
        assert_eq!(history_file_in(&app_data), app_data.join(FILE_NAME));
        assert_ne!(
            history_file_in(&app_data).parent(),
            Some(puzzle_data.as_path())
        );
    }
}
