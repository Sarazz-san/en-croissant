import type { PuzzleSessionEntry } from "@/bindings";
import type { Puzzle } from "@/utils/puzzles";

export function solverColorFromFen(fen: string): "white" | "black" {
    const fenTurn = fen.trim().split(/\s+/)[1];
    if (fenTurn === "w") return "black";
    if (fenTurn === "b") return "white";
    throw new Error("Invalid puzzle FEN side to move");
}

export function toSessionPuzzle(entry: PuzzleSessionEntry): Puzzle {
    const completion: Puzzle["completion"] =
        entry.completion === "solved"
            ? "correct"
            : entry.completion === "failed"
              ? "incorrect"
              : entry.completion === "abandoned"
                ? "abandoned"
                : "incomplete";
    return {
        id: entry.puzzleId,
        database: entry.database,
        sessionEntryId: entry.id,
        sessionPosition: entry.position,
        rating: entry.rating,
        rating_deviation: 0,
        popularity: 0,
        nb_plays: 0,
        themes: entry.themes,
        playerColor:
            entry.playerColor === "white" || entry.playerColor === "black"
                ? entry.playerColor
                : undefined,
        completion,
        timeSpent: entry.timeSpentMs,
        hintsUsed: entry.hintsUsed,
        solutionShown: entry.solutionShown,
        fen: "",
        moves: [],
    };
}

export function currentSessionIndex(
    entries: PuzzleSessionEntry[],
    currentPosition: number | null,
): number {
    if (currentPosition === null) return -1;
    return entries.findIndex((entry) => entry.position === currentPosition);
}

export function mergePuzzleAttempts<T extends { id: string }>(existing: T[], imported: T[]): T[] {
    const ids = new Set(existing.map((attempt) => attempt.id));
    return [...existing, ...imported.filter((attempt) => !ids.has(attempt.id))];
}
