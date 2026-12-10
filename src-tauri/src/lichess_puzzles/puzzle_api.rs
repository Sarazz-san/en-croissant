use std::ops::ControlFlow;
use std::str::FromStr;

use pgn_reader::{RawTag, Reader, SanPlus, Visitor};
use serde::{Deserialize, Serialize};
use shakmaty::{fen::Fen, uci::UciMove, CastlingMode, Chess, Position};

use super::client::LichessClient;

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LichessPuzzleGame {
    #[serde(default)]
    pub clock: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub perf: Option<LichessPuzzlePerf>,
    #[serde(default)]
    pub pgn: Option<String>,
    #[serde(default)]
    pub players: Vec<LichessPuzzlePlayer>,
    #[serde(default)]
    pub rated: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
pub struct LichessPuzzlePerf {
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LichessPuzzlePlayer {
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub rating: Option<i32>,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LichessPuzzleData {
    pub id: String,
    pub initial_ply: u32,
    pub plays: i32,
    pub rating: i32,
    #[serde(default)]
    pub fen: Option<String>,
    #[serde(default)]
    pub last_move: Option<String>,
    pub solution: Vec<String>,
    #[serde(default)]
    pub themes: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
pub struct PuzzleAndGame {
    pub game: LichessPuzzleGame,
    pub puzzle: LichessPuzzleData,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
pub struct LichessPuzzle {
    pub id: String,
    pub local_id: i32,
    pub fen: String,
    pub moves: Vec<String>,
    pub rating: i32,
    pub themes: Vec<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LichessSubmitResult {
    pub rating: Option<f64>,
    pub rating_diff: Option<i32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SolveResponse {
    #[serde(default)]
    pub(crate) glicko: Option<Glicko>,
    #[serde(default)]
    pub(crate) rounds: Vec<Round>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Glicko {
    #[serde(default)]
    pub(crate) rating: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Round {
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) rating_diff: Option<i32>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct SolveRequest {
    solutions: Vec<Solution>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Solution {
    pub(crate) id: String,
    pub(crate) win: bool,
    pub(crate) rated: bool,
}

pub(crate) async fn fetch_batch(
    client: &LichessClient,
    token: &str,
    angle: &str,
    nb: usize,
    difficulty: &str,
) -> Result<Vec<LichessPuzzle>, String> {
    let path = format!(
        "/api/puzzle/batch/{}?nb={nb}&difficulty={difficulty}",
        encode_query(angle)
    );
    let response: BatchResponse = client.get_json(&path, token).await?;
    response.puzzles.into_iter().map(adapt_puzzle).collect()
}

pub(crate) async fn submit_batch(
    client: &LichessClient,
    token: &str,
    angle: &str,
    solutions: Vec<Solution>,
) -> Result<SolveResponse, String> {
    let path = format!("/api/puzzle/batch/{}?nb=0", encode_query(angle));
    client
        .post_json(&path, token, &SolveRequest { solutions })
        .await
}

#[derive(Deserialize)]
struct BatchResponse {
    #[serde(default)]
    puzzles: Vec<PuzzleAndGame>,
}

#[tauri::command]
#[specta::specta]
pub async fn get_next_puzzle(
    angle: Option<String>,
    difficulty: Option<String>,
    color: Option<String>,
    state: tauri::State<'_, crate::AppState>,
) -> Result<LichessPuzzle, String> {
    let token = state
        .lichess
        .credentials
        .load()?
        .ok_or_else(|| "NOT_CONNECTED".to_string())?;
    let client = LichessClient::new("https://lichess.org", state.lichess.request_gate.clone())?;
    let mut path = "/api/puzzle/next".to_string();
    let mut query = Vec::new();
    if let Some(angle) = angle.filter(|value| !value.is_empty()) {
        query.push(format!("angle={}", encode_query(&angle)));
    }
    if let Some(difficulty) = difficulty.filter(|value| !value.is_empty()) {
        if !matches!(
            difficulty.as_str(),
            "easiest" | "easier" | "normal" | "harder" | "hardest"
        ) {
            return Err("INVALID_DIFFICULTY".to_string());
        }
        query.push(format!("difficulty={difficulty}"));
    }
    if let Some(color) = color.filter(|value| !value.is_empty()) {
        if !matches!(color.as_str(), "white" | "black") {
            return Err("INVALID_COLOR".to_string());
        }
        query.push(format!("color={color}"));
    }
    if !query.is_empty() {
        path.push('?');
        path.push_str(&query.join("&"));
    }
    let response: PuzzleAndGame = client.get_json(&path, &token).await.map_err(|error| {
        if error == "SESSION_EXPIRED" {
            let credentials = state.lichess.credentials.clone();
            tokio::spawn(async move {
                let _ = credentials.delete();
            });
        }
        error
    })?;
    adapt_puzzle(response)
}

#[tauri::command]
#[specta::specta]
pub async fn submit_puzzle_result(
    id: String,
    win: bool,
    state: tauri::State<'_, crate::AppState>,
) -> Result<LichessSubmitResult, String> {
    if id.is_empty() {
        return Err("INVALID_PUZZLE_ID".to_string());
    }
    let token = state
        .lichess
        .credentials
        .load()?
        .ok_or_else(|| "NOT_CONNECTED".to_string())?;
    let client = LichessClient::new("https://lichess.org", state.lichess.request_gate.clone())?;
    let response: SolveResponse = client
        .post_json(
            "/api/puzzle/batch/mix?nb=0",
            &token,
            &SolveRequest {
                solutions: vec![Solution {
                    id: id.clone(),
                    win,
                    rated: true,
                }],
            },
        )
        .await?;
    let rating_diff = response
        .rounds
        .iter()
        .find(|round| round.id == id)
        .and_then(|round| round.rating_diff);
    Ok(LichessSubmitResult {
        rating: response.glicko.and_then(|glicko| glicko.rating),
        rating_diff,
    })
}

pub(crate) fn adapt_puzzle(response: PuzzleAndGame) -> Result<LichessPuzzle, String> {
    let pgn = response
        .game
        .pgn
        .as_deref()
        .ok_or_else(|| "PUZZLE_MISSING_PGN".to_string())?;
    let last_move = response
        .puzzle
        .last_move
        .as_deref()
        .ok_or_else(|| "PUZZLE_MISSING_LAST_MOVE".to_string())?;
    let game = parse_game(pgn)?;
    UciMove::from_str(last_move).map_err(|_| "PUZZLE_INVALID_LAST_MOVE".to_string())?;
    let target_fen = response.puzzle.fen.as_deref();
    let matching_moves = game
        .states
        .iter()
        .map(|(_, _, move_uci)| move_uci.as_str())
        .collect::<Vec<_>>();
    let match_position = game
        .states
        .iter()
        .filter(|(_, _, move_uci)| move_uci == last_move)
        .find(|(_, after, _)| {
            target_fen.is_none_or(|fen| {
                fen.parse::<Fen>()
                    .ok()
                    .and_then(|fen| fen.into_position::<Chess>(CastlingMode::Standard).ok())
                    .is_some_and(|target| target == *after)
            })
        })
        .map(|(before, after, _)| (before.clone(), after.clone()));
    let (before, mut position) = match_position.ok_or_else(|| {
        format!("PUZZLE_POSITION_MISMATCH last_move={last_move} moves={matching_moves:?}")
    })?;
    let mut moves = vec![last_move.to_string()];
    for uci in &response.puzzle.solution {
        let parsed =
            UciMove::from_str(uci).map_err(|_| "PUZZLE_INVALID_SOLUTION_MOVE".to_string())?;
        let chess_move = parsed
            .to_move(&position)
            .map_err(|_| "PUZZLE_ILLEGAL_SOLUTION".to_string())?;
        position.play_unchecked(chess_move);
        moves.push(uci.clone());
    }
    let mut id_bytes = [0u8; 4];
    for (target, source) in id_bytes.iter_mut().zip(response.puzzle.id.as_bytes()) {
        *target = *source;
    }
    let local_id = i32::from_le_bytes(id_bytes).wrapping_abs();
    Ok(LichessPuzzle {
        id: response.puzzle.id,
        local_id,
        fen: Fen::from_position(&before, shakmaty::EnPassantMode::Legal).to_string(),
        moves,
        rating: response.puzzle.rating,
        themes: response.puzzle.themes,
    })
}

struct ParsedGame {
    states: Vec<(Chess, Chess, String)>,
}

struct GameVisitor {
    fen: Option<String>,
}

impl Visitor for GameVisitor {
    type Tags = Option<String>;
    type Movetext = (Chess, Vec<(Chess, Chess, String)>);
    type Output = Result<ParsedGame, String>;

    fn begin_tags(&mut self) -> ControlFlow<Self::Output, Self::Tags> {
        ControlFlow::Continue(self.fen.take())
    }

    fn tag(
        &mut self,
        tags: &mut Self::Tags,
        name: &[u8],
        value: RawTag<'_>,
    ) -> ControlFlow<Self::Output> {
        if name == b"FEN" {
            *tags = Some(value.decode_utf8_lossy().into_owned());
        }
        ControlFlow::Continue(())
    }

    fn begin_movetext(&mut self, tags: Self::Tags) -> ControlFlow<Self::Output, Self::Movetext> {
        let position = match tags {
            Some(fen) => match fen.parse::<Fen>() {
                Ok(fen) => match fen.into_position(CastlingMode::Standard) {
                    Ok(position) => position,
                    Err(error) => return ControlFlow::Break(Err(error.to_string())),
                },
                Err(error) => return ControlFlow::Break(Err(error.to_string())),
            },
            None => Chess::default(),
        };
        ControlFlow::Continue((position, Vec::new()))
    }

    fn san(
        &mut self,
        movetext: &mut Self::Movetext,
        san_plus: SanPlus,
    ) -> ControlFlow<Self::Output> {
        let (position, states) = movetext;
        let chess_move = match san_plus.san.to_move(position) {
            Ok(chess_move) => chess_move,
            Err(error) => return ControlFlow::Break(Err(error.to_string())),
        };
        let before = position.clone();
        let uci = UciMove::from_move(chess_move, CastlingMode::Standard).to_string();
        position.play_unchecked(chess_move);
        states.push((before, position.clone(), uci));
        ControlFlow::Continue(())
    }

    fn end_game(&mut self, movetext: Self::Movetext) -> Self::Output {
        Ok(ParsedGame { states: movetext.1 })
    }
}

fn parse_game(pgn: &str) -> Result<ParsedGame, String> {
    Reader::new(pgn.as_bytes())
        .read_game(&mut GameVisitor { fen: None })
        .map_err(|error| format!("PUZZLE_INVALID_PGN: {error}"))?
        .ok_or_else(|| "PUZZLE_EMPTY_PGN".to_string())?
}

fn encode_query(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{adapt_puzzle, encode_query, parse_game, PuzzleAndGame};

    #[test]
    fn real_daily_fixture_has_the_camel_case_contract() {
        let response: PuzzleAndGame =
            serde_json::from_str(include_str!("fixtures/puzzle-daily.json")).unwrap();
        let adapted = adapt_puzzle(response).unwrap();
        assert_eq!(adapted.id, "HEZam");
        assert_eq!(adapted.moves.len(), 6);
        assert_eq!(adapted.moves[0], "d7e5");
    }

    #[test]
    fn real_id_fixture_has_the_camel_case_contract() {
        let response: PuzzleAndGame =
            serde_json::from_str(include_str!("fixtures/puzzle-jUqpZ.json")).unwrap();
        let adapted = adapt_puzzle(response).unwrap();
        assert_eq!(adapted.id, "jUqpZ");
        assert_eq!(adapted.moves.len(), 8);
        assert_eq!(adapted.moves[0], "e6d7");
    }

    #[test]
    fn missing_required_public_fields_are_rejected() {
        assert!(
            serde_json::from_str::<PuzzleAndGame>(r#"{"game":{},"puzzle":{"id":"x"}}"#).is_err()
        );
    }

    #[test]
    fn official_batch_response_contract_is_readable() {
        let response: super::SolveResponse =
            serde_json::from_str(include_str!("fixtures/puzzle-batch-solve-response.json"))
                .unwrap();
        assert_eq!(response.rounds[0].id, "8fcPS");
        assert_eq!(response.glicko.unwrap().rating, Some(1656.0));
    }

    #[test]
    fn pgn_moves_are_legal_for_castling_capture_en_passant_and_promotion() {
        for pgn in [
            "e4 e5 Nf3 Nc6 Bc4 Nf6 O-O",
            "e4 d5 exd5 Qxd5",
            "e4 a6 e5 d5 exd6",
            "a4 h5 a5 h4 a6 h3 axb7 hxg2 bxa8=Q",
        ] {
            assert!(!parse_game(pgn).unwrap().states.is_empty(), "{pgn}");
        }
    }

    #[test]
    fn query_parameters_are_encoded_without_a_url_dependency() {
        assert_eq!(encode_query("mate in 2"), "mate%20in%202");
        assert_eq!(encode_query("mix"), "mix");
    }
}
