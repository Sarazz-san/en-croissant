import { expect, test } from "vitest";
import { DEFAULT_GOOD_MOVE_THRESHOLD, filterGoodMoves, scoreWinProbability } from "../goodMoves";

const line = (move: string, type: "cp" | "mate", value: number) => ({
    uciMoves: [move],
    score: { value: { type, value }, wdl: null },
});

test("returns only one move when only one legal move exists", () => {
    expect(
        filterGoodMoves([line("e2e4", "cp", 0), line("d2d4", "cp", 0)], 1, "white"),
    ).toHaveLength(1);
});

test("keeps the winning move and filters moves that lose the game", () => {
    expect(
        filterGoodMoves(
            [line("e2e4", "cp", 500), line("d2d4", "cp", -500), line("g1f3", "cp", -700)],
            20,
            "white",
        ),
    ).toEqual(["e2e4"]);
});

test("treats a slower forced mate as the same winning probability", () => {
    expect(scoreWinProbability({ type: "mate", value: 3 }, "white")).toBe(100);
    expect(scoreWinProbability({ type: "mate", value: 8 }, "white")).toBe(100);
    expect(
        filterGoodMoves([line("e2e4", "mate", 3), line("d2d4", "mate", 8)], 20, "white"),
    ).toEqual(["d2d4", "e2e4"]);
});

test("assigns zero probability to mate against the player", () => {
    expect(scoreWinProbability({ type: "mate", value: -2 }, "white")).toBe(0);
    expect(scoreWinProbability({ type: "mate", value: 2 }, "black")).toBe(0);
});

test("evaluates centipawns from the side-to-move perspective", () => {
    expect(scoreWinProbability({ type: "cp", value: 200 }, "white")).toBeCloseTo(
        scoreWinProbability({ type: "cp", value: -200 }, "black"),
    );
});

test("rejects a move that gives up a forced mate for a draw", () => {
    expect(filterGoodMoves([line("e2e4", "mate", 3), line("d2d4", "cp", 0)], 20, "white")).toEqual([
        "e2e4",
    ]);
});

test("accepts fewer engine lines than the requested maximum", () => {
    expect(filterGoodMoves([line("e2e4", "cp", 100), line("d2d4", "cp", 90)], 20, "white")).toEqual(
        ["d2d4", "e2e4"],
    );
});

test("returns no moves in a terminal position", () => {
    expect(filterGoodMoves([line("e2e4", "cp", 100)], 0, "white")).toEqual([]);
});

test("keeps equal scores and orders them independently of engine rank", () => {
    expect(
        filterGoodMoves(
            [line("g1f3", "cp", 50), line("d2d4", "cp", 50), line("e2e4", "cp", 50)],
            20,
            "white",
        ),
    ).toEqual(["d2d4", "e2e4", "g1f3"]);
});

test("never returns more than four moves", () => {
    expect(
        filterGoodMoves(
            [
                line("a2a3", "cp", 0),
                line("b2b3", "cp", 0),
                line("c2c3", "cp", 0),
                line("d2d3", "cp", 0),
                line("e2e3", "cp", 0),
            ],
            20,
            "white",
            100,
        ),
    ).toHaveLength(4);
});

test("uses a configurable win-probability threshold", () => {
    const lines = [line("e2e4", "cp", 100), line("d2d4", "cp", 0)];
    expect(filterGoodMoves(lines, 20, "white", DEFAULT_GOOD_MOVE_THRESHOLD)).toEqual(["e2e4"]);
    expect(filterGoodMoves(lines, 20, "white", 20)).toEqual(["d2d4", "e2e4"]);
});
