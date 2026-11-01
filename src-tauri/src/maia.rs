use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};

use rand::Rng;
use serde::{Deserialize, Serialize};
use shakmaty::{uci::UciMove, Chess, Position};
use specta::Type;

use crate::{
    engine::{BaseEngine, EngineLog, EngineOption},
    error::Error,
};

const LEVELS: [u16; 9] = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900];
const MIN_POLICY: f64 = 0.001;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MaiaVariety {
    Weak,
    Normal,
    Strong,
}

impl MaiaVariety {
    fn exponent(self) -> f64 {
        match self {
            Self::Weak => 2.0,
            Self::Normal => 1.0,
            Self::Strong => 0.7,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MaiaConfig {
    pub engine_path: String,
    pub weights_path: String,
    #[serde(default)]
    pub options: Vec<EngineOption>,
    pub variety: MaiaVariety,
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MaiaWeights {
    pub directory: String,
    pub levels: Vec<u16>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PolicyMove {
    pub uci: String,
    pub prior: f64,
}

pub fn default_weights_directory() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let path = PathBuf::from(home).join("Dev").join("maia");
    path.is_dir().then_some(path)
}

pub fn list_weights(directory: Option<String>) -> Result<MaiaWeights, Error> {
    let directory = directory
        .map(PathBuf::from)
        .or_else(default_weights_directory)
        .unwrap_or_default();

    if directory.as_os_str().is_empty() {
        return Ok(MaiaWeights {
            directory: String::new(),
            levels: Vec::new(),
        });
    }

    if !directory.is_dir() {
        return Err(Error::Maia(format!(
            "The Maia weights folder does not exist: {}",
            directory.display()
        )));
    }

    let levels = LEVELS
        .into_iter()
        .filter(|level| directory.join(format!("maia-{level}.pb.gz")).is_file())
        .collect();

    Ok(MaiaWeights {
        directory: directory.to_string_lossy().into_owned(),
        levels,
    })
}

pub async fn start_engine(config: &MaiaConfig) -> Result<BaseEngine, Error> {
    let engine_path = Path::new(&config.engine_path);
    if !engine_path.is_file() {
        return Err(Error::Maia(format!(
            "The lc0 executable was not found: {}",
            engine_path.display()
        )));
    }

    let weights_path = Path::new(&config.weights_path);
    let mut weights = File::open(weights_path).map_err(|error| {
        Error::Maia(format!(
            "The selected Maia weights file cannot be opened ({}): {error}",
            weights_path.display()
        ))
    })?;
    let mut first_byte = [0; 1];
    weights.read_exact(&mut first_byte).map_err(|error| {
        Error::Maia(format!(
            "The selected Maia weights file is empty or unreadable ({}): {error}",
            weights_path.display()
        ))
    })?;

    let mut engine = BaseEngine::spawn(engine_path.to_path_buf()).await?;
    tokio::time::timeout(Duration::from_secs(30), engine.init_uci())
        .await
        .map_err(|_| {
            Error::Maia("lc0 did not complete its UCI startup within 30 seconds".into())
        })??;

    let logs = engine.get_logs();
    if !is_lc0(&logs) {
        return Err(Error::Maia(
            "The selected executable did not identify itself as lc0.".into(),
        ));
    }
    if !has_option(&logs, "WeightsFile") || !has_option(&logs, "VerboseMoveStats") {
        return Err(Error::Maia(
            "This lc0 build must support the WeightsFile and VerboseMoveStats UCI options.".into(),
        ));
    }

    for option in &config.options {
        if option.name != "WeightsFile"
            && option.name != "VerboseMoveStats"
            && has_option(&logs, &option.name)
        {
            engine.set_option(&option.name, &option.value).await?;
        }
    }
    engine
        .set_option("WeightsFile", weights_path.to_string_lossy())
        .await?;
    engine.set_option("VerboseMoveStats", "true").await?;
    engine.send("isready").await?;
    tokio::time::timeout(Duration::from_secs(60), engine.wait_for("readyok"))
        .await
        .map_err(|_| Error::Maia("lc0 did not load the Maia weights within 60 seconds".into()))??;

    Ok(engine)
}

fn is_lc0(logs: &[EngineLog]) -> bool {
    logs.iter().any(|entry| {
        let EngineLog::Engine(line) = entry else {
            return false;
        };
        let Some(name) = line.strip_prefix("id name ") else {
            return false;
        };
        let name = name.to_ascii_lowercase();
        name.contains("lc0") || name.contains("leela chess zero")
    })
}

fn has_option(logs: &[EngineLog], option: &str) -> bool {
    let prefix = format!("option name {option} ");
    logs.iter()
        .any(|entry| matches!(entry, EngineLog::Engine(line) if line.starts_with(&prefix)))
}

pub fn parse_policy(lines: &[String], position: &Chess) -> Result<Vec<PolicyMove>, Error> {
    let mut moves = HashMap::new();
    for line in lines {
        let Some(stats) = line.strip_prefix("info string ") else {
            continue;
        };
        let tokens: Vec<_> = stats.split_whitespace().collect();
        let Some(prior) = parse_prior(&tokens) else {
            continue;
        };
        let Some(uci) = tokens.iter().find_map(|token| {
            let token = token.trim_end_matches(':');
            let parsed = UciMove::from_ascii(token.as_bytes()).ok()?;
            parsed.to_move(position).ok()?;
            Some(parsed.to_string())
        }) else {
            continue;
        };
        moves.insert(uci.clone(), PolicyMove { uci, prior });
    }

    let legal_moves = position.legal_moves().len();
    if moves.len() != legal_moves {
        return Err(Error::Maia(format!(
            "lc0 reported policy for {} of {legal_moves} legal moves.",
            moves.len()
        )));
    }

    let total: f64 = moves.values().map(|candidate| candidate.prior).sum();
    if !(0.95..=1.05).contains(&total) {
        return Err(Error::Maia(format!(
            "lc0 policy probabilities sum to {:.2}%, outside the expected range.",
            total * 100.0
        )));
    }

    Ok(moves.into_values().collect())
}

fn parse_prior(tokens: &[&str]) -> Option<f64> {
    for (index, token) in tokens.iter().enumerate() {
        let prior = token
            .trim_start_matches('(')
            .strip_prefix("P:")
            .filter(|value| !value.is_empty())
            .or_else(|| {
                (token.trim_start_matches('(') == "P:")
                    .then(|| tokens.get(index + 1).copied())
                    .flatten()
            });
        if let Some(prior) = prior {
            let percent = prior
                .trim_end_matches(')')
                .trim_end_matches('%')
                .parse::<f64>()
                .ok()?;
            if !percent.is_finite() || !(0.0..=100.1).contains(&percent) {
                return None;
            }
            return Some(percent / 100.0);
        }
    }
    None
}

pub fn choose_move(
    moves: &[PolicyMove],
    variety: MaiaVariety,
    rng: &mut impl Rng,
) -> Result<String, Error> {
    if moves.is_empty() {
        return Err(Error::Maia(
            "lc0 returned no legal move probabilities.".into(),
        ));
    }
    if moves.len() == 1 {
        return Ok(moves[0].uci.clone());
    }

    let exponent = variety.exponent();
    let weighted: Vec<_> = moves
        .iter()
        .filter(|candidate| candidate.prior >= MIN_POLICY)
        .map(|candidate| (candidate, candidate.prior.powf(exponent)))
        .collect();
    let total: f64 = weighted.iter().map(|(_, weight)| weight).sum();
    if !total.is_finite() || total <= 0.0 {
        return Err(Error::Maia(
            "lc0 returned no usable Maia move probabilities.".into(),
        ));
    }

    let mut draw = rng.gen_range(0.0..total);
    for (candidate, weight) in weighted {
        if draw < weight {
            return Ok(candidate.uci.clone());
        }
        draw -= weight;
    }
    Err(Error::Maia(
        "Could not sample a Maia move from the policy.".into(),
    ))
}

pub async fn choose_engine_move(
    engine: &mut BaseEngine,
    initial_fen: &str,
    moves: &[String],
    position: &Chess,
    variety: MaiaVariety,
) -> Result<String, Error> {
    engine.set_position(initial_fen, moves).await?;
    let log_start = engine.get_logs().len();
    engine.send("go nodes 1").await?;
    engine.wait_for_bestmove().await?;
    let lines = engine
        .get_logs()
        .into_iter()
        .skip(log_start)
        .filter_map(|entry| match entry {
            EngineLog::Engine(line) => Some(line),
            EngineLog::Gui(_) => None,
        })
        .collect::<Vec<_>>();
    let policy = parse_policy(&lines, position)?;
    choose_move(&policy, variety, &mut rand::thread_rng())
}

#[tauri::command]
#[specta::specta]
pub fn get_maia_weights(directory: Option<String>) -> Result<MaiaWeights, Error> {
    list_weights(directory)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use rand::{rngs::StdRng, SeedableRng};
    use shakmaty::{uci::UciMove, Chess, Position};

    use super::{choose_move, list_weights, parse_policy, parse_prior, MaiaVariety, PolicyMove};

    fn starting_policy() -> Vec<PolicyMove> {
        let position = Chess::default();
        position
            .legal_moves()
            .into_iter()
            .enumerate()
            .map(|(index, mv)| PolicyMove {
                uci: UciMove::from_move(mv, shakmaty::CastlingMode::Standard).to_string(),
                prior: if index == 0 { 0.50 } else { 0.50 / 19.0 },
            })
            .collect()
    }

    #[test]
    fn parses_lc0_verbose_move_stats_and_requires_every_legal_move() {
        let position = Chess::default();
        let lines = starting_policy()
            .iter()
            .map(|candidate| format!("info string {} (P: 5.00%)", candidate.uci))
            .collect::<Vec<_>>();
        let result = parse_policy(&lines, &position).unwrap();
        assert_eq!(result.len(), position.legal_moves().len());
        assert!(parse_policy(&lines[..lines.len() - 1], &position).is_err());
    }

    #[test]
    fn accepts_both_lc0_prior_spacing_formats() {
        assert_eq!(parse_prior(&["(P:", "50.12%)"]), Some(0.5012));
        assert_eq!(parse_prior(&["(P:50.12%)"]), Some(0.5012));
    }

    #[test]
    fn variety_changes_policy_distribution_and_is_seedable() {
        let moves = starting_policy();
        let mut counts = [0; 3];
        for (index, variety) in [MaiaVariety::Weak, MaiaVariety::Normal, MaiaVariety::Strong]
            .into_iter()
            .enumerate()
        {
            let mut rng = StdRng::seed_from_u64(42);
            for _ in 0..10_000 {
                let selected = choose_move(&moves, variety, &mut rng).unwrap();
                if selected == moves[0].uci {
                    counts[index] += 1;
                }
            }
        }
        assert!(counts[0] > counts[1]);
        assert!(counts[1] > counts[2]);
    }

    #[test]
    fn one_legal_move_is_returned_and_empty_policy_is_an_error() {
        let sole_move = PolicyMove {
            uci: starting_policy()[0].uci.clone(),
            prior: 1.0,
        };
        assert_eq!(
            choose_move(
                &[sole_move.clone()],
                MaiaVariety::Strong,
                &mut StdRng::seed_from_u64(7)
            )
            .unwrap(),
            sole_move.uci
        );
        assert!(choose_move(&[], MaiaVariety::Normal, &mut StdRng::seed_from_u64(7)).is_err());
    }

    #[test]
    fn ignores_extremely_unlikely_moves_at_every_variety_level() {
        let moves = [
            PolicyMove {
                uci: "e2e4".into(),
                prior: 0.9995,
            },
            PolicyMove {
                uci: "a2a3".into(),
                prior: 0.0005,
            },
        ];
        for variety in [MaiaVariety::Weak, MaiaVariety::Normal, MaiaVariety::Strong] {
            assert_eq!(
                choose_move(&moves, variety, &mut StdRng::seed_from_u64(7)).unwrap(),
                "e2e4"
            );
        }
    }

    #[test]
    fn lists_only_existing_supported_networks() {
        let directory = tempfile::tempdir().unwrap();
        for name in ["maia-1100.pb.gz", "maia-1900.pb.gz", "maia-1200.pb.gz.bak"] {
            fs::write(directory.path().join(name), [1]).unwrap();
        }
        let weights = list_weights(Some(directory.path().to_string_lossy().into_owned())).unwrap();
        assert_eq!(weights.levels, [1100, 1900]);
        assert_eq!(
            weights.directory,
            directory.path().to_string_lossy().into_owned()
        );
    }
}
