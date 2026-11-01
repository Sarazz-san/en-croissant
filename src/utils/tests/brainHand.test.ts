import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { expect, test } from "vitest";
import { getBestMovePieceType, getBrainHandPieceGlyph, type BrainHandPiece } from "../brainHand";

function position(fen: string) {
    return Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
}

function pieceForMove(fen: string, move: string): BrainHandPiece | null {
    return getBestMovePieceType([{ uciMoves: [move] }], position(fen));
}

test.each([
    ["pawn", "4k3/8/8/8/8/8/4P2P/4K3 w - - 0 1", "e2e4"],
    ["knight", "4k3/8/8/8/8/8/7P/1N2K3 w - - 0 1", "b1c3"],
    ["bishop", "4k3/8/8/8/8/8/7P/2B1K3 w - - 0 1", "c1d2"],
    ["rook", "4k3/8/8/8/8/8/7P/R3K3 w - - 0 1", "a1a2"],
    ["queen", "4k3/8/8/8/8/8/7P/3QK3 w - - 0 1", "d1d2"],
    ["king", "4k3/8/8/8/8/8/7P/R3K3 w - - 0 1", "e1e2"],
] as const)("identifies a %s move", (piece, fen, move) => {
    expect(pieceForMove(fen, move)).toBe(piece);
});

test("identifies castling as a king move", () => {
    expect(pieceForMove("4k3/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1")).toBe("king");
});

test("identifies en passant as a pawn move", () => {
    expect(pieceForMove("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6")).toBe("pawn");
});

test("identifies a promotion as a pawn move", () => {
    expect(pieceForMove("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8q")).toBe("pawn");
});

test("uses the only returned line", () => {
    expect(
        getBestMovePieceType(
            [{ uciMoves: ["b1c3"] }],
            position("4k3/8/8/8/8/8/7P/1N2K3 w - - 0 1"),
        ),
    ).toBe("knight");
});

test("returns no piece when the engine returns no line", () => {
    expect(getBestMovePieceType([], position("4k3/8/8/8/8/8/8/4K3 w - - 0 1"))).toBeNull();
});

test("returns no piece in a terminal position", () => {
    expect(
        getBestMovePieceType([{ uciMoves: ["e2e4"] }], position("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1")),
    ).toBeNull();
});

test.each([
    ["pawn", "\u265F\uFE0E"],
    ["knight", "\u265E"],
    ["bishop", "\u265D"],
    ["rook", "\u265C"],
    ["queen", "\u265B"],
    ["king", "\u265A"],
] as const)("uses the filled %s glyph", (piece, glyph) => {
    expect(getBrainHandPieceGlyph(piece)).toBe(glyph);
});
