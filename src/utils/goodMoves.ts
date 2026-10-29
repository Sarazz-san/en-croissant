import type { BestMoves, ScoreValue } from "@/bindings";

export const DEFAULT_GOOD_MOVE_THRESHOLD = 5;
export const DEFAULT_GOOD_MOVE_DEPTH = 18;
export const MAX_GOOD_MOVES = 4;

export function scoreWinProbability(score: ScoreValue, sideToMove: "white" | "black"): number {
    const perspective = sideToMove === "white" ? 1 : -1;

    if (score.type === "mate") {
        return score.value * perspective > 0 ? 100 : 0;
    }

    return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * score.value * perspective)) - 1);
}

export function filterGoodMoves(
    lines: Pick<BestMoves, "score" | "uciMoves">[],
    legalMoveCount: number,
    sideToMove: "white" | "black",
    threshold = DEFAULT_GOOD_MOVE_THRESHOLD,
): string[] {
    const limit = Math.min(MAX_GOOD_MOVES, legalMoveCount);
    if (limit <= 0 || lines.length === 0) return [];

    const scoredLines = lines
        .filter((line) => line.uciMoves.length > 0)
        .map((line) => ({
            move: line.uciMoves[0],
            probability: scoreWinProbability(line.score.value, sideToMove),
        }));

    if (scoredLines.length === 0) return [];

    const bestProbability = Math.max(...scoredLines.map((line) => line.probability));

    return [
        ...new Set(
            scoredLines
                .filter((line) => bestProbability - line.probability <= threshold)
                .map((line) => line.move),
        ),
    ]
        .sort((a, b) => a.localeCompare(b))
        .slice(0, limit);
}
