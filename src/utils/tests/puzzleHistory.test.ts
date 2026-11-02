import { expect, test } from "vitest";
import {
    currentSessionIndex,
    mergePuzzleAttempts,
    solverColorFromFen,
    toSessionPuzzle,
} from "../puzzleHistory";
import type { PuzzleSessionEntry } from "@/bindings";

const sessionEntry: PuzzleSessionEntry = {
    position: 4,
    id: "attempt-4",
    database: "fixture.duckdb",
    puzzleId: 42,
    rating: 1350,
    themes: ["fork"],
    playerColor: "black",
    completion: "incomplete",
    timeSpentMs: 2500,
    hintsUsed: 1,
    solutionShown: false,
};

test("the solver plays the opposite color from the FEN side to move", () => {
    expect(solverColorFromFen("8/8/8/8/8/8/8/K6k w - - 0 1")).toBe("black");
    expect(solverColorFromFen("8/8/8/8/8/8/8/K6k b - - 0 1")).toBe("white");
    expect(() => solverColorFromFen("invalid-fen")).toThrow("Invalid puzzle FEN side to move");
});

test("restores the current session entry without recording a new attempt", () => {
    const puzzle = toSessionPuzzle(sessionEntry);

    expect(currentSessionIndex([sessionEntry], 4)).toBe(0);
    expect(currentSessionIndex([sessionEntry], null)).toBe(-1);
    expect(puzzle).toMatchObject({
        id: 42,
        completion: "incomplete",
        timeSpent: 2500,
        hintsUsed: 1,
        fen: "",
        moves: [],
    });
});

test("merges imported attempts by entry ID without duplicate rows", () => {
    const existing = [
        { id: "a", result: "solved" },
        { id: "b", result: "failed" },
    ];
    const imported = [
        { id: "b", result: "solved" },
        { id: "c", result: "failed" },
    ];
    expect(mergePuzzleAttempts(existing, imported)).toEqual([
        { id: "a", result: "solved" },
        { id: "b", result: "failed" },
        { id: "c", result: "failed" },
    ]);
});
