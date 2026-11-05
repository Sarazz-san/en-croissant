use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
};

use dashmap::mapref::entry::Entry;
use dashmap::DashMap;
use duckdb::{appender_params_from_iter, types::Value, Connection as DuckConnection};
use once_cell::sync::Lazy;
use rand::Rng;
use rusqlite::{Connection as SqliteConnection, OpenFlags};
use serde::Serialize;
use specta::Type;
use sysinfo::{DiskExt, System, SystemExt};
use tauri::AppHandle;
use tauri_specta::Event;

use crate::error::Error;

const BATCH_SIZE: usize = 10_000;
const SAMPLE_SIZE: usize = 8;
const REQUIRED_SPACE_MULTIPLIER: u64 = 2;

static CANCELLATIONS: Lazy<DashMap<String, Arc<AtomicBool>>> = Lazy::new(DashMap::new);
static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LegacyPuzzleConversionInfo {
    pub source_size_bytes: u64,
    pub estimated_required_bytes: u64,
    pub available_bytes: u64,
    pub target_path: String,
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleConversionSummary {
    pub target_path: String,
    pub puzzle_count: u64,
    pub theme_count: u64,
    pub puzzle_theme_count: u64,
}

#[derive(Clone, Debug, Serialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleConversionProgress {
    pub id: String,
    pub puzzles_converted: u64,
    pub puzzles_total: u64,
    pub finished: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PuzzleRow {
    id: i32,
    fen: String,
    moves: String,
    rating: i32,
    rating_deviation: i32,
    popularity: i32,
    nb_plays: i32,
}

impl PuzzleRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            fen: row.get(1)?,
            moves: row.get(2)?,
            rating: row.get(3)?,
            rating_deviation: row.get(4)?,
            popularity: row.get(5)?,
            nb_plays: row.get(6)?,
        })
    }

    fn values(&self) -> [Value; 7] {
        [
            Value::Int(self.id),
            Value::Text(self.fen.clone()),
            Value::Text(self.moves.clone()),
            Value::Int(self.rating),
            Value::Int(self.rating_deviation),
            Value::Int(self.popularity),
            Value::Int(self.nb_plays),
        ]
    }
}

fn legacy_target_path(source: &Path) -> Result<PathBuf, Error> {
    let obsolete = source
        .parent()
        .ok_or_else(|| conversion_error("The source file has no parent directory."))?;
    let database_directory = obsolete
        .parent()
        .ok_or_else(|| conversion_error("The source is not inside the obsolete folder."))?;
    if obsolete.file_name().map_or(true, |name| name != "obsolete") {
        return Err(conversion_error(
            "The source file must be inside the obsolete folder.",
        ));
    }
    let filename = source
        .file_name()
        .ok_or_else(|| conversion_error("The source file has no filename."))?
        .to_string_lossy();
    let (original_filename, quarantine_suffix) = filename
        .rsplit_once(".legacy-")
        .ok_or_else(|| conversion_error("The quarantined source filename is not recognized."))?;
    if quarantine_suffix.is_empty()
        || !quarantine_suffix
            .split('-')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
        || !original_filename.to_ascii_lowercase().ends_with(".duckdb")
    {
        return Err(conversion_error(
            "The quarantined source filename is not recognized.",
        ));
    }
    Ok(database_directory.join(original_filename))
}

fn available_space(path: &Path) -> Result<u64, Error> {
    let mut system = System::new();
    system.refresh_disks_list();
    system
        .disks()
        .iter()
        .filter(|disk| path.starts_with(disk.mount_point()))
        .max_by_key(|disk| disk.mount_point().components().count())
        .map(|disk| disk.available_space())
        .ok_or_else(|| conversion_error("Could not determine free space on the destination drive."))
}

fn required_space(source_size: u64) -> Result<u64, Error> {
    source_size
        .checked_mul(REQUIRED_SPACE_MULTIPLIER)
        .ok_or_else(|| conversion_error("The estimated conversion size is too large."))
}

fn check_available_space(source_size: u64, available: u64) -> Result<(), Error> {
    let required = required_space(source_size)?;
    if available < required {
        return Err(conversion_error(&format!(
            "Not enough free space. The conversion needs about {required} bytes, but only {available} bytes are available."
        )));
    }
    Ok(())
}

fn validate_source(path: &Path) -> Result<u64, Error> {
    let mut header = [0; 16];
    let mut file = fs::File::open(path)?;
    std::io::Read::read_exact(&mut file, &mut header)?;
    if &header != b"SQLite format 3\0" {
        return Err(conversion_error(
            "The source is not a SQLite puzzle database.",
        ));
    }
    Ok(file.metadata()?.len())
}

pub fn get_conversion_info(source: String) -> Result<LegacyPuzzleConversionInfo, Error> {
    let source = PathBuf::from(source);
    let source_size = validate_source(&source)?;
    let target = legacy_target_path(&source)?;
    if target.exists() {
        return Err(conversion_error(
            "A file already exists at the conversion destination. It was not overwritten.",
        ));
    }
    let estimated_required_bytes = required_space(source_size)?;
    let available_bytes = available_space(&target)?;
    check_available_space(source_size, available_bytes)?;
    Ok(LegacyPuzzleConversionInfo {
        source_size_bytes: source_size,
        estimated_required_bytes,
        available_bytes,
        target_path: target.to_string_lossy().into_owned(),
    })
}

struct TemporaryOutput {
    path: PathBuf,
    committed: bool,
}

impl TemporaryOutput {
    fn new(target: &Path) -> Result<Self, Error> {
        let parent = target
            .parent()
            .ok_or_else(|| conversion_error("The destination has no parent directory."))?;
        let name = target
            .file_name()
            .ok_or_else(|| conversion_error("The destination has no filename."))?
            .to_string_lossy();
        loop {
            let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
            let path = parent.join(format!(
                ".{name}.converting-{}-{sequence}.tmp",
                std::process::id()
            ));
            if !path.exists() {
                return Ok(Self {
                    path,
                    committed: false,
                });
            }
        }
    }

    fn commit(&mut self, target: &Path) -> Result<(), Error> {
        fs::rename(&self.path, target)?;
        self.committed = true;
        Ok(())
    }
}

impl Drop for TemporaryOutput {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.path);
            let mut wal = self.path.as_os_str().to_os_string();
            wal.push(".wal");
            let _ = fs::remove_file(PathBuf::from(wal));
        }
    }
}

fn conversion_error(message: &str) -> Error {
    Error::PuzzleConversion(message.to_owned())
}

fn check_cancelled(cancelled: &AtomicBool) -> Result<(), Error> {
    if cancelled.load(Ordering::Relaxed) {
        return Err(Error::PuzzleConversionCancelled);
    }
    Ok(())
}

fn source_table_count(connection: &SqliteConnection, table: &str) -> Result<u64, Error> {
    let query = match table {
        "puzzles" | "themes" | "puzzle_themes" => format!("SELECT COUNT(*) FROM {table}"),
        _ => return Err(conversion_error("Unexpected source table.")),
    };
    let count: i64 = connection.query_row(&query, [], |row| row.get(0))?;
    u64::try_from(count).map_err(|_| conversion_error("The source has an invalid row count."))
}

fn destination_table_count(connection: &DuckConnection, table: &str) -> Result<u64, Error> {
    let query = match table {
        "puzzles" | "themes" | "puzzle_themes" => format!("SELECT COUNT(*) FROM {table}"),
        _ => return Err(conversion_error("Unexpected destination table.")),
    };
    let count: i64 = connection.query_row(&query, [], |row| row.get(0))?;
    u64::try_from(count).map_err(|_| conversion_error("The destination has an invalid row count."))
}

fn append_puzzles(
    source: &SqliteConnection,
    destination: &DuckConnection,
    total: u64,
    cancelled: &AtomicBool,
    progress: &mut impl FnMut(u64) -> Result<(), Error>,
) -> Result<Vec<PuzzleRow>, Error> {
    let mut sample = Vec::with_capacity(SAMPLE_SIZE);
    let mut seen = 0u64;
    let mut rng = rand::thread_rng();
    let mut statement = source.prepare(
        "SELECT id, fen, moves, rating, rating_deviation, popularity, nb_plays
         FROM puzzles ORDER BY id",
    )?;
    let mut rows = statement.query([])?;
    let mut appender = destination.appender("puzzles")?;
    while let Some(row) = rows.next()? {
        check_cancelled(cancelled)?;
        let puzzle = PuzzleRow::read(row)?;
        seen += 1;
        if sample.len() < SAMPLE_SIZE {
            sample.push(puzzle.clone());
        } else {
            let index = rng.gen_range(0..seen);
            if index < SAMPLE_SIZE as u64 {
                sample[index as usize] = puzzle.clone();
            }
        }
        appender.append_row(appender_params_from_iter(puzzle.values()))?;
        if seen % BATCH_SIZE as u64 == 0 {
            appender.flush()?;
            progress(seen)?;
        }
    }
    appender.flush()?;
    if seen % BATCH_SIZE as u64 != 0 || seen == 0 {
        progress(seen)?;
    }
    if seen != total {
        return Err(conversion_error(
            "The puzzle count changed during conversion.",
        ));
    }
    Ok(sample)
}

fn append_themes(
    source: &SqliteConnection,
    destination: &DuckConnection,
    cancelled: &AtomicBool,
) -> Result<(), Error> {
    let mut statement = source.prepare("SELECT id, name FROM themes ORDER BY id")?;
    let mut rows = statement.query([])?;
    let mut appender = destination.appender("themes")?;
    let mut count = 0u64;
    while let Some(row) = rows.next()? {
        check_cancelled(cancelled)?;
        let id: i32 = row.get(0)?;
        let name: String = row.get(1)?;
        appender.append_row(appender_params_from_iter([
            Value::Int(id),
            Value::Text(name),
        ]))?;
        count += 1;
        if count % BATCH_SIZE as u64 == 0 {
            appender.flush()?;
        }
    }
    appender.flush()?;
    Ok(())
}

fn append_puzzle_themes(
    source: &SqliteConnection,
    destination: &DuckConnection,
    cancelled: &AtomicBool,
) -> Result<(), Error> {
    let mut statement = source
        .prepare("SELECT puzzle_id, theme_id FROM puzzle_themes ORDER BY theme_id, puzzle_id")?;
    let mut rows = statement.query([])?;
    let mut appender = destination.appender("puzzle_themes")?;
    let mut count = 0u64;
    while let Some(row) = rows.next()? {
        check_cancelled(cancelled)?;
        let puzzle_id: i32 = row.get(0)?;
        let theme_id: i32 = row.get(1)?;
        appender.append_row(appender_params_from_iter([
            Value::Int(puzzle_id),
            Value::Int(theme_id),
        ]))?;
        count += 1;
        if count % BATCH_SIZE as u64 == 0 {
            appender.flush()?;
        }
    }
    appender.flush()?;
    Ok(())
}

fn verify_sample(
    source: &SqliteConnection,
    destination: &DuckConnection,
    sample: &[PuzzleRow],
) -> Result<(), Error> {
    for expected in sample {
        let from_source = source.query_row(
            "SELECT id, fen, moves, rating, rating_deviation, popularity, nb_plays
             FROM puzzles WHERE id = ?1",
            [expected.id],
            PuzzleRow::read,
        )?;
        let from_destination = destination.query_row(
            "SELECT id, fen, moves, rating, rating_deviation, popularity, nb_plays
             FROM puzzles WHERE id = ?1",
            [expected.id],
            |row| {
                Ok(PuzzleRow {
                    id: row.get(0)?,
                    fen: row.get(1)?,
                    moves: row.get(2)?,
                    rating: row.get(3)?,
                    rating_deviation: row.get(4)?,
                    popularity: row.get(5)?,
                    nb_plays: row.get(6)?,
                })
            },
        )?;
        if from_source != *expected || from_destination != *expected {
            return Err(conversion_error(
                "A sample puzzle did not match after conversion.",
            ));
        }
    }
    Ok(())
}

pub(crate) fn convert_file(
    source_path: &Path,
    target_path: &Path,
    cancelled: &AtomicBool,
    mut progress: impl FnMut(u64, u64) -> Result<(), Error>,
) -> Result<PuzzleConversionSummary, Error> {
    check_cancelled(cancelled)?;
    let source_size = validate_source(source_path)?;
    let available = available_space(target_path)?;
    check_available_space(source_size, available)?;
    if target_path.exists() {
        return Err(conversion_error(
            "A file already exists at the conversion destination. It was not overwritten.",
        ));
    }
    let source = SqliteConnection::open_with_flags(source_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    for (table, first_column, second_column) in [
        ("puzzles", "id", "fen"),
        ("themes", "id", "name"),
        ("puzzle_themes", "puzzle_id", "theme_id"),
    ] {
        let query = format!("SELECT {first_column}, {second_column} FROM {table} LIMIT 0");
        source.prepare(&query).map_err(|error| {
            conversion_error(&format!(
                "The source table {table} does not have the expected schema: {error}"
            ))
        })?;
    }
    let puzzle_count = source_table_count(&source, "puzzles")?;
    let theme_count = source_table_count(&source, "themes")?;
    let puzzle_theme_count = source_table_count(&source, "puzzle_themes")?;
    let mut temporary = TemporaryOutput::new(target_path)?;
    let destination = DuckConnection::open(&temporary.path)?;
    destination.execute_batch(
        "CREATE TABLE puzzles (
            id INTEGER NOT NULL,
            fen VARCHAR NOT NULL,
            moves VARCHAR NOT NULL,
            rating INTEGER NOT NULL,
            rating_deviation INTEGER NOT NULL,
            popularity INTEGER NOT NULL,
            nb_plays INTEGER NOT NULL
         );
         CREATE TABLE themes (
            id INTEGER NOT NULL,
            name VARCHAR NOT NULL
         );
         CREATE TABLE puzzle_themes (
            puzzle_id INTEGER NOT NULL,
            theme_id INTEGER NOT NULL
         );",
    )?;

    progress(0, puzzle_count)?;
    let sample = append_puzzles(
        &source,
        &destination,
        puzzle_count,
        cancelled,
        &mut |count| progress(count, puzzle_count),
    )?;
    append_themes(&source, &destination, cancelled)?;
    append_puzzle_themes(&source, &destination, cancelled)?;
    check_cancelled(cancelled)?;

    for (table, expected) in [
        ("puzzles", puzzle_count),
        ("themes", theme_count),
        ("puzzle_themes", puzzle_theme_count),
    ] {
        if destination_table_count(&destination, table)? != expected {
            return Err(conversion_error(&format!(
                "The converted {table} table has a different row count."
            )));
        }
    }
    verify_sample(&source, &destination, &sample)?;

    destination.execute_batch(
        "CREATE INDEX puzzles_id_idx ON puzzles(id);
         CREATE INDEX puzzle_themes_puzzle_id_idx ON puzzle_themes(puzzle_id);",
    )?;
    if destination_table_count(&destination, "puzzles")? != puzzle_count
        || destination_table_count(&destination, "themes")? != theme_count
        || destination_table_count(&destination, "puzzle_themes")? != puzzle_theme_count
    {
        return Err(conversion_error(
            "The converted database failed its final row-count check.",
        ));
    }
    drop(destination);
    drop(source);
    check_cancelled(cancelled)?;
    temporary.commit(target_path)?;
    Ok(PuzzleConversionSummary {
        target_path: target_path.to_string_lossy().into_owned(),
        puzzle_count,
        theme_count,
        puzzle_theme_count,
    })
}

#[tauri::command]
#[specta::specta]
pub fn get_legacy_puzzle_conversion_info(
    source: String,
) -> Result<LegacyPuzzleConversionInfo, Error> {
    get_conversion_info(source)
}

#[tauri::command]
#[specta::specta]
pub async fn convert_legacy_puzzle_database(
    app: AppHandle,
    source: String,
    conversion_id: String,
) -> Result<PuzzleConversionSummary, Error> {
    if conversion_id.is_empty() {
        return Err(conversion_error("A conversion ID is required."));
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    let target = legacy_target_path(Path::new(&source))?;
    match CANCELLATIONS.entry(conversion_id.clone()) {
        Entry::Occupied(_) => {
            return Err(conversion_error(
                "A conversion with this ID is already running.",
            ));
        }
        Entry::Vacant(entry) => {
            entry.insert(Arc::clone(&cancelled));
        }
    }
    let app_for_worker = app.clone();
    let progress_id = conversion_id.clone();
    let task = tauri::async_runtime::spawn_blocking(move || {
        convert_file(
            Path::new(&source),
            &target,
            &cancelled,
            |puzzles_converted, puzzles_total| {
                PuzzleConversionProgress {
                    id: progress_id.clone(),
                    puzzles_converted,
                    puzzles_total,
                    finished: false,
                }
                .emit(&app_for_worker)?;
                Ok(())
            },
        )
    });
    let result = match task.await {
        Ok(result) => result,
        Err(error) => Err(conversion_error(&format!(
            "Conversion worker failed: {error}"
        ))),
    };
    CANCELLATIONS.remove(&conversion_id);
    let summary = result?;
    PuzzleConversionProgress {
        id: conversion_id,
        puzzles_converted: summary.puzzle_count,
        puzzles_total: summary.puzzle_count,
        finished: true,
    }
    .emit(&app)?;
    Ok(summary)
}

#[tauri::command]
#[specta::specta]
pub fn cancel_legacy_puzzle_conversion(conversion_id: String) -> Result<(), Error> {
    if let Some(cancelled) = CANCELLATIONS.get(&conversion_id) {
        cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_legacy_fixture(path: &Path) -> SqliteConnection {
        let connection = SqliteConnection::open(path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE puzzles (
                    id INTEGER PRIMARY KEY,
                    fen TEXT,
                    moves TEXT,
                    rating INTEGER,
                    rating_deviation INTEGER,
                    popularity INTEGER,
                    nb_plays INTEGER
                 );
                 CREATE TABLE themes (id INTEGER PRIMARY KEY, name TEXT);
                 CREATE TABLE puzzle_themes (
                    puzzle_id INTEGER NOT NULL,
                    theme_id INTEGER NOT NULL,
                    PRIMARY KEY(theme_id, puzzle_id)
                 );
                 INSERT INTO puzzles VALUES
                    (1, 'fen-1', 'a1a2', 1200, 20, 90, 50),
                    (2, 'fen-2', 'b1b2', 1300, 30, 80, 40),
                    (3, 'fen-3', 'c1c2', 1400, 40, 70, 30);
                 INSERT INTO themes VALUES (1, 'fork'), (2, 'pin');
                 INSERT INTO puzzle_themes VALUES (1, 1), (1, 2), (2, 1), (3, 2);",
            )
            .unwrap();
        connection
    }

    #[test]
    fn converts_legacy_schema_and_checks_all_counts_and_sample_rows() {
        let directory = tempfile::tempdir().unwrap();
        let obsolete = directory.path().join("obsolete");
        fs::create_dir_all(&obsolete).unwrap();
        let source = obsolete.join("sample.duckdb.legacy-123-0");
        let _fixture = create_legacy_fixture(&source);
        let target = directory.path().join("sample.duckdb");
        let cancelled = AtomicBool::new(false);
        let mut last_progress = (0, 0);

        let summary = convert_file(&source, &target, &cancelled, |done, total| {
            last_progress = (done, total);
            Ok(())
        })
        .unwrap();

        assert_eq!(summary.puzzle_count, 3);
        assert_eq!(summary.theme_count, 2);
        assert_eq!(summary.puzzle_theme_count, 4);
        assert_eq!(last_progress, (3, 3));
        assert!(source.exists());
        let destination = DuckConnection::open_with_flags(
            &target,
            duckdb::Config::default()
                .access_mode(duckdb::AccessMode::ReadOnly)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            destination
                .query_row("SELECT COUNT(*) FROM puzzles", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            3
        );
        assert_eq!(
            destination
                .query_row("SELECT COUNT(*) FROM puzzle_themes", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            4
        );
        let indexes: i64 = destination
            .query_row(
                "SELECT COUNT(*) FROM duckdb_indexes() WHERE index_name IN
                 ('puzzles_id_idx', 'puzzle_themes_puzzle_id_idx')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(indexes, 2);
    }

    #[test]
    fn cancellation_and_mid_conversion_error_remove_temporary_output_and_keep_source() {
        let directory = tempfile::tempdir().unwrap();
        let source_directory = directory.path().join("obsolete");
        fs::create_dir_all(&source_directory).unwrap();
        let source = source_directory.join("sample.duckdb.legacy-123-0");
        let _fixture = create_legacy_fixture(&source);
        let target = directory.path().join("sample.duckdb");

        let cancelled = AtomicBool::new(true);
        assert!(matches!(
            convert_file(&source, &target, &cancelled, |_, _| Ok(())),
            Err(Error::PuzzleConversionCancelled)
        ));
        assert!(!target.exists());

        let cancelled = AtomicBool::new(false);
        let result = convert_file(&source, &target, &cancelled, |_, _| {
            Err(conversion_error("simulated failure"))
        });
        assert!(result.is_err());
        assert!(!target.exists());
        assert!(source.exists());
        assert_eq!(
            fs::read_dir(directory.path())
                .unwrap()
                .filter_map(Result::ok)
                .filter(|entry| entry.file_name().to_string_lossy().contains(".converting-"))
                .count(),
            0
        );

        let cancelled = AtomicBool::new(false);
        let result = convert_file(&source, &target, &cancelled, |_, _| {
            cancelled.store(true, Ordering::Relaxed);
            Ok(())
        });
        assert!(matches!(result, Err(Error::PuzzleConversionCancelled)));
        assert!(!target.exists());
        assert!(source.exists());
    }

    #[test]
    fn refuses_conversion_when_the_available_space_estimate_is_too_small() {
        assert!(check_available_space(100, 199).is_err());
        assert!(check_available_space(100, 200).is_ok());
    }

    #[test]
    fn resolves_quarantined_filename_and_refuses_to_overwrite_existing_data() {
        let directory = tempfile::tempdir().unwrap();
        let obsolete = directory.path().join("obsolete");
        fs::create_dir_all(&obsolete).unwrap();
        let source = obsolete.join("Lichess Puzzles 2026.duckdb.legacy-88048-0");
        let _fixture = create_legacy_fixture(&source);
        let target = directory.path().join("Lichess Puzzles 2026.duckdb");
        fs::write(&target, b"existing database").unwrap();
        assert_eq!(legacy_target_path(&source).unwrap(), target);
        let cancelled = AtomicBool::new(false);
        assert!(convert_file(&source, &target, &cancelled, |_, _| Ok(())).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"existing database");
    }

    #[test]
    #[ignore = "read-only conversion of the actual user database into a disposable temp directory"]
    fn converts_actual_user_database_read_only_and_checks_selection_queries() {
        let source = PathBuf::from(
            std::env::var("PUZZLE_LEGACY_READONLY_TEST_SOURCE")
                .expect("set the source path explicitly for this opt-in test"),
        );
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("converted-puzzles.duckdb");
        let cancelled = AtomicBool::new(false);
        let started = std::time::Instant::now();
        let summary =
            convert_file(&source, &target, &cancelled, |_, _| Ok(())).expect("conversion");
        let elapsed = started.elapsed();
        let size = fs::metadata(&target).unwrap().len();
        let database = DuckConnection::open_with_flags(
            &target,
            duckdb::Config::default()
                .access_mode(duckdb::AccessMode::ReadOnly)
                .unwrap(),
        )
        .unwrap();
        let selected: i32 = database
            .query_row(
                "SELECT p.id
                 FROM puzzles p
                 JOIN puzzle_themes pt ON pt.puzzle_id = p.id
                 JOIN themes t ON t.id = pt.theme_id
                 WHERE p.rating BETWEEN 1000 AND 1600
                   AND p.popularity >= 0
                   AND t.name IN ('fork', 'pin')
                 ORDER BY random()
                 LIMIT 1",
                [],
                |row| row.get(0),
            )
            .expect("lot-one puzzle filters should match the converted data");
        println!(
            "Read-only source conversion: puzzles={}, themes={}, links={}, size={} bytes, elapsed={elapsed:?}, selection query returned puzzle {selected:?}",
            summary.puzzle_count, summary.theme_count, summary.puzzle_theme_count, size
        );
        drop(database);
        drop(directory);
        assert!(
            !target.exists(),
            "temporary conversion output must be removed"
        );
    }
}
