import { parseUci, type Chess } from "chessops";
import type { BestMoves } from "@/bindings";

export type BrainHandPiece = "pawn" | "knight" | "bishop" | "rook" | "queen" | "king";

export function getBestMovePieceType(
    lines: Pick<BestMoves, "uciMoves">[],
    position: Chess,
): BrainHandPiece | null {
    if (position.isEnd()) return null;

    const bestMove = lines[0]?.uciMoves[0];
    if (!bestMove) return null;

    const move = parseUci(bestMove);
    if (!move || !("from" in move)) return null;

    const piece = position.board.get(move.from);
    return piece?.role ?? null;
}
