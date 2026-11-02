use std::{
    collections::{HashSet, VecDeque},
    fs::{create_dir_all, remove_file, rename},
    path::{Path, PathBuf},
    sync::Mutex,
};

use duckdb::{AccessMode, Config, Connection};
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde::Serialize;
use specta::Type;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::puzzle_history;
use crate::{db::Puzzle, error::Error};

use tauri::AppHandle;

fn is_legacy_database(path: &Path) -> Result<bool, std::io::Error> {
    let mut header = [0; 16];
    std::io::Read::read_exact(&mut std::fs::File::open(path)?, &mut header)?;
    Ok(&header == b"SQLite format 3\0")
}

fn open_database(path: &Path) -> Result<Connection, Error> {
    if is_legacy_database(path)? {
        return Err(std::io::Error::other(
            "This puzzle database uses the old SQLite format. Download the latest DuckDB puzzle database.",
        ).into());
    }
    Ok(Connection::open_with_flags(
        path,
        Config::default().access_mode(AccessMode::ReadOnly)?,
    )?)
}

static PUZZLE_CACHE: Lazy<Mutex<PuzzleCache>> = Lazy::new(|| Mutex::new(PuzzleCache::new()));
static QUARANTINE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn quarantine_legacy_database(path: &Path) -> Result<PathBuf, Error> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let obsolete_dir = parent.join("obsolete");
    create_dir_all(&obsolete_dir)?;

    let filename = path
        .file_name()
        .ok_or_else(|| std::io::Error::other("Puzzle database has no filename"))?;
    let stem = filename.to_string_lossy();
    loop {
        let sequence = QUARANTINE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let destination =
            obsolete_dir.join(format!("{stem}.legacy-{}-{sequence}", std::process::id()));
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

#[derive(Debug)]
struct PuzzleCache {
    cache: VecDeque<Puzzle>,
    file: String,
    min_rating: u16,
    max_rating: u16,
    themes: Vec<String>,
    match_all_themes: bool,
    min_popularity: i32,
    solution_length: Option<String>,
    short_max_plies: i32,
    medium_max_plies: i32,
    color: String,
}

impl PuzzleCache {
    fn new() -> Self {
        Self {
            cache: VecDeque::new(),
            file: String::new(),
            min_rating: 0,
            max_rating: 0,
            themes: Vec::new(),
            match_all_themes: false,
            min_popularity: 0,
            solution_length: None,
            short_max_plies: 0,
            medium_max_plies: 0,
            color: "both".to_owned(),
        }
    }

    fn get_puzzles(
        &mut self,
        file: &str,
        min_rating: u16,
        max_rating: u16,
        themes: &[String],
        match_all_themes: bool,
        min_popularity: i32,
        solution_length: &Option<String>,
        short_max_plies: i32,
        medium_max_plies: i32,
        color: &str,
        seen: &HashSet<i32>,
    ) -> Result<(), Error> {
        if !self.cache.iter().any(|puzzle| !seen.contains(&puzzle.id))
            || self.min_rating != min_rating
            || self.max_rating != max_rating
            || self.themes != themes
            || self.match_all_themes != match_all_themes
            || self.min_popularity != min_popularity
            || self.solution_length != *solution_length
            || self.short_max_plies != short_max_plies
            || self.medium_max_plies != medium_max_plies
            || self.color != color
            || self.file != file
        {
            self.cache.clear();
            let db = open_database(Path::new(file))?;
            let (query, values) = puzzle_query(
                min_rating,
                max_rating,
                themes,
                match_all_themes,
                min_popularity,
                solution_length.as_deref(),
                short_max_plies,
                medium_max_plies,
                color,
            )?;
            let random_query = format!("{query} ORDER BY random() LIMIT 64");
            let mut statement = db.prepare(&random_query)?;
            let read_puzzle = read_puzzle;
            let rows =
                statement.query_map(duckdb::params_from_iter(values.clone()), read_puzzle)?;
            let mut selected = rows
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .filter(|puzzle| !seen.contains(&puzzle.id))
                .take(20)
                .collect::<VecDeque<_>>();

            if selected.len() < 20 {
                let mut statement = db.prepare(&query)?;
                let rows = statement.query_map(duckdb::params_from_iter(values), read_puzzle)?;
                let mut selected_ids = selected
                    .iter()
                    .map(|puzzle| puzzle.id)
                    .collect::<HashSet<_>>();
                for puzzle in rows {
                    let puzzle = puzzle?;
                    if !seen.contains(&puzzle.id) && selected_ids.insert(puzzle.id) {
                        selected.push_back(puzzle);
                        if selected.len() == 20 {
                            break;
                        }
                    }
                }
            }
            self.cache = selected;
            self.file = file.to_owned();
            self.min_rating = min_rating;
            self.max_rating = max_rating;
            self.themes = themes.to_vec();
            self.match_all_themes = match_all_themes;
            self.min_popularity = min_popularity;
            self.solution_length = solution_length.clone();
            self.short_max_plies = short_max_plies;
            self.medium_max_plies = medium_max_plies;
            self.color = color.to_owned();
        }

        Ok(())
    }

    fn get_next_puzzle(&mut self, seen: &HashSet<i32>) -> Option<Puzzle> {
        while let Some(puzzle) = self.cache.pop_front() {
            if !seen.contains(&puzzle.id) {
                return Some(puzzle);
            }
        }
        None
    }
}

fn read_puzzle(row: &duckdb::Row<'_>) -> duckdb::Result<Puzzle> {
    Ok(Puzzle {
        id: row.get(0)?,
        fen: row.get(1)?,
        moves: row.get(2)?,
        rating: row.get(3)?,
        rating_deviation: row.get(4)?,
        popularity: row.get(5)?,
        nb_plays: row.get(6)?,
    })
}

fn puzzle_query(
    min_rating: u16,
    max_rating: u16,
    themes: &[String],
    match_all_themes: bool,
    min_popularity: i32,
    solution_length: Option<&str>,
    short_max_plies: i32,
    medium_max_plies: i32,
    color: &str,
) -> Result<(String, Vec<duckdb::types::Value>), Error> {
    let mut query = String::from(
        "SELECT p.id, p.fen, p.moves, p.rating, p.rating_deviation, p.popularity, p.nb_plays
         FROM puzzles p WHERE p.rating BETWEEN ? AND ? AND p.popularity >= ?",
    );
    let mut values: Vec<duckdb::types::Value> = vec![
        i32::from(min_rating).into(),
        i32::from(max_rating).into(),
        min_popularity.into(),
    ];
    if !themes.is_empty() {
        let placeholders = std::iter::repeat_n("?", themes.len())
            .collect::<Vec<_>>()
            .join(", ");
        if match_all_themes {
            query.push_str(&format!(
                " AND (SELECT COUNT(DISTINCT t.name) FROM puzzle_themes pt
                   JOIN themes t ON t.id = pt.theme_id
                   WHERE pt.puzzle_id = p.id AND t.name IN ({placeholders})) = ?"
            ));
        } else {
            query.push_str(&format!(
                " AND EXISTS (SELECT 1 FROM puzzle_themes pt
                   JOIN themes t ON t.id = pt.theme_id
                   WHERE pt.puzzle_id = p.id AND t.name IN ({placeholders}))"
            ));
        }
        values.extend(themes.iter().cloned().map(Into::into));
        if match_all_themes {
            values.push((themes.len() as i32).into());
        }
    }

    match solution_length {
        Some("short") => {
            query.push_str(" AND array_length(string_split(p.moves, ' ')) <= ?");
            values.push(short_max_plies.into());
        }
        Some("medium") => {
            query.push_str(
                " AND array_length(string_split(p.moves, ' ')) > ?
                  AND array_length(string_split(p.moves, ' ')) <= ?",
            );
            values.push(short_max_plies.into());
            values.push(medium_max_plies.into());
        }
        Some("long") => {
            query.push_str(" AND array_length(string_split(p.moves, ' ')) > ?");
            values.push(medium_max_plies.into());
        }
        Some(_) | None => {}
    }

    match color {
        "white" => query.push_str(" AND split_part(p.fen, ' ', 2) = 'b'"),
        "black" => query.push_str(" AND split_part(p.fen, ' ', 2) = 'w'"),
        _ => {}
    }
    Ok((query, values))
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleSelection {
    themes: Vec<String>,
    match_all_themes: bool,
    min_popularity: i32,
    solution_length: Option<String>,
    short_max_plies: i32,
    medium_max_plies: i32,
    color: String,
}

#[tauri::command]
#[specta::specta]
pub fn get_puzzle(
    app: AppHandle,
    file: String,
    min_rating: u16,
    max_rating: u16,
    filters: PuzzleSelection,
) -> Result<Puzzle, Error> {
    let history_path = puzzle_history::history_path(&app)?;
    let seen = puzzle_history::seen_puzzle_ids(&history_path, &file)?;
    let mut cache = PUZZLE_CACHE.lock().unwrap();
    cache.get_puzzles(
        &file,
        min_rating,
        max_rating,
        &filters.themes,
        filters.match_all_themes,
        filters.min_popularity,
        &filters.solution_length,
        filters.short_max_plies,
        filters.medium_max_plies,
        &filters.color,
        &seen,
    )?;
    cache.get_next_puzzle(&seen).ok_or(Error::NoPuzzles)
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleLengthRanges {
    short_max_plies: i32,
    medium_max_plies: i32,
}

#[tauri::command]
#[specta::specta]
pub fn get_puzzle_length_ranges(file: String) -> Result<PuzzleLengthRanges, Error> {
    let db = open_database(Path::new(&file))?;
    let (short_max_plies, medium_max_plies): (Option<i32>, Option<i32>) = db.query_row(
        "SELECT approx_quantile(array_length(string_split(moves, ' ')), 0.33),
                approx_quantile(array_length(string_split(moves, ' ')), 0.66)
         FROM puzzles",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok(PuzzleLengthRanges {
        short_max_plies: short_max_plies.unwrap_or(4).max(1),
        medium_max_plies: medium_max_plies
            .unwrap_or(8)
            .max(short_max_plies.unwrap_or(4).max(1)),
    })
}

#[tauri::command]
#[specta::specta]
pub fn get_puzzle_by_id(file: String, puzzle_id: i32) -> Result<Puzzle, Error> {
    let db = open_database(Path::new(&file))?;
    db.query_row(
        "SELECT id, fen, moves, rating, rating_deviation, popularity, nb_plays
         FROM puzzles WHERE id = ?",
        [puzzle_id],
        read_puzzle,
    )
    .map_err(|error| {
        if matches!(error, duckdb::Error::QueryReturnedNoRows) {
            Error::NoPuzzles
        } else {
            error.into()
        }
    })
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleDatabaseInfo {
    title: String,
    description: String,
    puzzle_count: i32,
    storage_size: u64,
    path: String,
}

#[tauri::command]
#[specta::specta]
pub async fn get_puzzle_db_info(file: PathBuf) -> Result<Option<PuzzleDatabaseInfo>, Error> {
    database_info(file)
}

fn database_info(path: PathBuf) -> Result<Option<PuzzleDatabaseInfo>, Error> {
    match is_legacy_database(&path) {
        Ok(true) => {
            let quarantined = quarantine_legacy_database(&path)?;
            return Err(std::io::Error::other(format!(
                "LEGACY_PUZZLE_DATABASE|{}",
                quarantined.display()
            ))
            .into());
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
        Ok(false) => {}
    }
    let db = open_database(&path)?;
    let puzzle_count = db.query_row("SELECT COUNT(*) FROM puzzles", [], |row| row.get(0))?;

    let storage_size = path.metadata()?.len();
    let filename = path.file_name().expect("get filename").to_string_lossy();

    Ok(Some(PuzzleDatabaseInfo {
        title: filename.to_string(),
        description: "".to_string(),
        puzzle_count,
        storage_size,
        path: path.to_string_lossy().to_string(),
    }))
}

#[tauri::command]
#[specta::specta]
pub fn delete_puzzle_database(file: String) -> Result<(), Error> {
    let mut cache = PUZZLE_CACHE.lock().unwrap();
    match remove_file(&file) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    if cache.file == file {
        cache.cache.clear();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn get_puzzle_themes(file: String) -> Result<Vec<String>, Error> {
    let db = open_database(Path::new(&file))?;
    let mut statement = db.prepare("SELECT name FROM themes ORDER BY name")?;
    let result = statement
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub fn get_themes_for_puzzle(file: String, puzzle_id: i32) -> Result<Vec<String>, Error> {
    let db = open_database(Path::new(&file))?;
    let mut statement = db.prepare(
        "SELECT t.name FROM themes t JOIN puzzle_themes pt ON t.id = pt.theme_id
         WHERE pt.puzzle_id = ? ORDER BY t.name",
    )?;
    let result = statement
        .query_map([puzzle_id], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::puzzle_history;
    use std::time::Instant;

    #[test]
    fn legacy_database_is_moved_to_obsolete_without_overwriting_existing_files() {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("puzzles.db3");
        std::fs::write(&database, b"SQLite format 3\0old database contents").unwrap();

        let obsolete = directory.path().join("obsolete");
        create_dir_all(&obsolete).unwrap();
        let existing = obsolete.join("puzzles.db3.legacy-existing");
        std::fs::write(&existing, b"keep this file").unwrap();

        let result = database_info(database.clone());

        assert!(result.is_err());
        assert!(!database.exists());
        assert_eq!(std::fs::read(existing).unwrap(), b"keep this file");
        let quarantined = std::fs::read_dir(obsolete)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .find(|path| {
                !path
                    .to_string_lossy()
                    .ends_with("puzzles.db3.legacy-existing")
            })
            .unwrap();
        assert_eq!(
            std::fs::read(quarantined).unwrap(),
            b"SQLite format 3\0old database contents"
        );
    }

    #[test]
    fn legacy_database_quarantine_never_moves_the_separate_history_file() {
        let directory = tempfile::tempdir().unwrap();
        let puzzle_directory = directory.path().join("puzzles");
        let app_data_directory = directory.path().join("app-data");
        create_dir_all(&puzzle_directory).unwrap();
        create_dir_all(&app_data_directory).unwrap();

        let history_path = puzzle_history::history_file_in(&app_data_directory);
        puzzle_history::with_history(&history_path, |_, _| Ok(())).unwrap();
        let legacy_path = puzzle_directory.join("old-puzzles.db3");
        std::fs::write(&legacy_path, b"SQLite format 3\0old database contents").unwrap();

        assert!(database_info(legacy_path).is_err());
        assert!(history_path.exists());
        assert!(puzzle_history::attempt_count_for_test(&history_path).is_ok());
        assert_eq!(
            std::fs::read_dir(puzzle_directory.join("obsolete"))
                .unwrap()
                .count(),
            1
        );
    }

    fn fixture_puzzle(id: i32) -> Puzzle {
        Puzzle {
            id,
            fen: String::new(),
            moves: String::new(),
            rating: 1200,
            rating_deviation: 50,
            popularity: 80,
            nb_plays: 10,
        }
    }

    #[test]
    fn puzzle_cache_skips_seen_entries_and_returns_none_when_exhausted() {
        let mut cache = PuzzleCache::new();
        cache.cache.push_back(fixture_puzzle(10));
        cache.cache.push_back(fixture_puzzle(11));
        let seen = HashSet::from([10]);

        assert_eq!(cache.get_next_puzzle(&seen).unwrap().id, 11);
        assert!(cache.get_next_puzzle(&seen).is_none());
    }

    #[test]
    fn query_applies_theme_popularity_length_and_solver_color_filters() {
        let directory = tempfile::tempdir().unwrap();
        let database_path = directory.path().join("selection-fixture.duckdb");
        let database = Connection::open(&database_path).unwrap();
        database
            .execute_batch(
                "CREATE TABLE puzzles (
                    id INTEGER, fen VARCHAR, moves VARCHAR, rating INTEGER,
                    rating_deviation INTEGER, popularity INTEGER, nb_plays INTEGER
                 );
                 CREATE TABLE themes (id INTEGER, name VARCHAR);
                 CREATE TABLE puzzle_themes (puzzle_id INTEGER, theme_id INTEGER);
                 INSERT INTO themes VALUES (1, 'fork'), (2, 'pin');
                 INSERT INTO puzzles VALUES
                    (1, '8/8/8/8/8/8/8/K6k b - - 0 1', 'a1a2', 1200, 20, 90, 50),
                    (2, '8/8/8/8/8/8/8/K6k w - - 0 1', 'a1a2 b1b2', 1300, 20, 90, 50),
                    (3, '8/8/8/8/8/8/8/K6k b - - 0 1', 'a1a2 b1b2 c1c2 d1d2 e1e2', 1300, 20, 40, 50),
                    (4, '8/8/8/8/8/8/8/K6k b - - 0 1', 'a1a2 b1b2 c1c2 d1d2 e1e2 f1f2 g1g2 h1h2', 1300, 20, 90, 50);
                 INSERT INTO puzzle_themes VALUES (1, 1), (1, 2), (2, 1), (3, 1), (3, 2), (4, 2);",
            )
            .unwrap();
        drop(database);

        let selected_themes = vec!["fork".to_owned(), "pin".to_owned()];
        let (query, values) = puzzle_query(
            1000,
            1600,
            &selected_themes,
            true,
            75,
            Some("short"),
            2,
            5,
            "white",
        )
        .unwrap();
        let database = open_database(&database_path).unwrap();
        let mut statement = database.prepare(&query).unwrap();
        let rows = statement
            .query_map(duckdb::params_from_iter(values), |row| row.get::<_, i32>(0))
            .unwrap();
        let ids = rows.collect::<Result<Vec<_>, _>>().unwrap();
        assert_eq!(ids, vec![1]);

        let (query, values) = puzzle_query(
            1000,
            1600,
            &["fork".to_owned(), "pin".to_owned()],
            false,
            75,
            Some("medium"),
            1,
            3,
            "black",
        )
        .unwrap();
        let mut statement = database.prepare(&query).unwrap();
        let rows = statement
            .query_map(duckdb::params_from_iter(values), |row| row.get::<_, i32>(0))
            .unwrap();
        let ids = rows.collect::<Result<Vec<_>, _>>().unwrap();
        assert_eq!(ids, vec![2]);

        let length_ranges =
            get_puzzle_length_ranges(database_path.to_string_lossy().into_owned()).unwrap();
        assert_eq!(length_ranges.short_max_plies, 2);
        assert_eq!(length_ranges.medium_max_plies, 5);
    }

    #[test]
    fn selection_performance_on_5_7m_temporary_puzzles_with_fifty_thousand_seen_entries() {
        let directory = tempfile::tempdir().unwrap();
        let database_path = directory.path().join("synthetic-puzzles.duckdb");
        let database = Connection::open(&database_path).unwrap();
        database
            .execute_batch(
                "CREATE TABLE puzzles AS
                 SELECT i::INTEGER AS id,
                        '8/8/8/8/8/8/8/K6k w - - 0 1' AS fen,
                        'a1a2 b1b2' AS moves,
                        1200 AS rating,
                        50 AS rating_deviation,
                        80 AS popularity,
                        100 AS nb_plays
                 FROM range(0, 5700000) AS rows(i)",
            )
            .unwrap();
        drop(database);

        let path = directory.path().join("puzzle-history.sqlite3");
        puzzle_history::with_history(&path, |connection, _| {
            let transaction = connection
                .transaction()
                .map_err(puzzle_history::sqlite_error)?;
            for id in 0..50_000 {
                transaction
                    .execute(
                        "INSERT INTO attempts
                         (id, source_type, database_path, puzzle_id, rating, themes_json, player_color,
                          timestamp, result, time_spent_ms, hints_used, used_help, solution_shown,
                          second_chance, mode, custom_fen, custom_moves)
                         VALUES (?1, 'lichess', ?2, ?3, 1200, '[]', 'white',
                          '2026-01-01T00:00:00Z', 'solved', 10, 0, 0, 0, NULL, 'normal', NULL, NULL)",
                        rusqlite::params![
                            format!("attempt-{id}"),
                            database_path.to_string_lossy(),
                            id
                        ],
                    )
                    .map_err(puzzle_history::sqlite_error)?;
            }
            transaction.commit().map_err(puzzle_history::sqlite_error)
        })
        .unwrap();

        let history_started = Instant::now();
        let seen =
            puzzle_history::seen_puzzle_ids(&path, &database_path.to_string_lossy()).unwrap();
        let history_load = history_started.elapsed();
        assert_eq!(seen.len(), 50_000);

        let database = open_database(&database_path).unwrap();
        let before_started = Instant::now();
        let mut statement = database
            .prepare(
                "SELECT id, fen, moves, rating, rating_deviation, popularity, nb_plays
                 FROM puzzles WHERE rating BETWEEN ? AND ? ORDER BY random() LIMIT 20",
            )
            .unwrap();
        let before_rows = statement
            .query_map([0, 2000], read_puzzle)
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        let before = before_started.elapsed();
        assert_eq!(before_rows.len(), 20);

        let mut cache = PuzzleCache::new();
        let after_started = Instant::now();
        cache
            .get_puzzles(
                &database_path.to_string_lossy(),
                0,
                2000,
                &[],
                false,
                0,
                &None,
                4,
                8,
                "both",
                &seen,
            )
            .unwrap();
        let after = after_started.elapsed();
        let selected = cache.get_next_puzzle(&seen).unwrap();
        assert!(!seen.contains(&selected.id));
        assert_eq!(cache.cache.len(), 19);
        let after_total = history_load + after;
        eprintln!(
            "5.7M temporary puzzles / 50k seen — before random-20: {:?}; D1 random-64 + exclusion: {:?}",
            before, after_total
        );
        assert!(after_total.as_secs() < 10);
    }

    #[test]
    fn seen_puzzle_ids_are_scoped_to_the_originating_database() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("puzzle-history.sqlite3");
        puzzle_history::with_history(&path, |connection, _| {
            let transaction = connection
                .transaction()
                .map_err(puzzle_history::sqlite_error)?;
            for (id, database) in [(12, "one.duckdb"), (12, "two.duckdb")] {
                transaction
                    .execute(
                        "INSERT INTO attempts
                         (id, source_type, database_path, puzzle_id, rating, themes_json, player_color,
                          timestamp, result, time_spent_ms, hints_used, used_help, solution_shown,
                          second_chance, mode, custom_fen, custom_moves)
                         VALUES (?1, 'lichess', ?2, ?3, 1200, '[]', 'white',
                          '2026-01-01T00:00:00Z', 'solved', 10, 0, 0, 0, NULL, 'normal', NULL, NULL)",
                        rusqlite::params![format!("attempt-{database}"), database, id],
                    )
                    .map_err(puzzle_history::sqlite_error)?;
            }
            transaction.commit().map_err(puzzle_history::sqlite_error)
        })
        .unwrap();

        assert_eq!(
            puzzle_history::seen_puzzle_ids(&path, "one.duckdb").unwrap(),
            HashSet::from([12])
        );
        assert_eq!(
            puzzle_history::seen_puzzle_ids(&path, "other.duckdb")
                .unwrap()
                .len(),
            0
        );
    }
}
