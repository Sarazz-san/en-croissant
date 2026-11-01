import { expect, test } from "vitest";
import {
    assistanceForTurn,
    mapPlayerAssistanceToColors,
    makeAssistancePositionKey,
    resolveVisibleAssistance,
    type PlayerAssistanceBySlot,
} from "../playerAssistance";

const noAssistance = { mode: "none", trigger: "automatic" } as const;
const modes = ["goodMoves", "handBrain"] as const;
const triggers = ["automatic", "onDemand"] as const;

test.each([true, false])(
    "hides stale assistance through several turns, undo, and game end (player 1 white: %s)",
    (player1IsWhite) => {
        for (const mode of modes) {
            for (const trigger of triggers) {
                const slots: PlayerAssistanceBySlot = {
                    player1: { mode, trigger },
                    player2: noAssistance,
                };
                const byColor = mapPlayerAssistanceToColors(slots, player1IsWhite);
                let previousResult: {
                    positionKey: string;
                    goodMoves: string[];
                    brainHandPiece: "knight";
                } | null = null;

                for (let moveCount = 0; moveCount < 7; moveCount += 1) {
                    const turn = moveCount % 2 === 0 ? "white" : "black";
                    const currentKey = makeAssistancePositionKey(
                        "game",
                        `position-${moveCount}`,
                        moveCount,
                    );
                    const assistance = assistanceForTurn(byColor, turn);
                    const visible = resolveVisibleAssistance(
                        previousResult,
                        currentKey,
                        assistance.mode,
                        true,
                    );

                    expect(visible).toEqual({ goodMoves: [], brainHandPiece: null });
                    if (assistance.mode !== "none") {
                        previousResult = {
                            positionKey: currentKey,
                            goodMoves: ["e2e4"],
                            brainHandPiece: "knight",
                        };
                    }
                    expect(
                        resolveVisibleAssistance(previousResult, currentKey, assistance.mode, true),
                    ).toEqual({
                        goodMoves: assistance.mode === "goodMoves" ? ["e2e4"] : [],
                        brainHandPiece: assistance.mode === "handBrain" ? "knight" : null,
                    });
                }

                const undoKey = makeAssistancePositionKey("game", "position-4", 7);
                expect(resolveVisibleAssistance(previousResult, undoKey, mode, true)).toEqual({
                    goodMoves: [],
                    brainHandPiece: null,
                });
                expect(
                    resolveVisibleAssistance(
                        previousResult,
                        previousResult?.positionKey ?? undoKey,
                        mode,
                        false,
                    ),
                ).toEqual({ goodMoves: [], brainHandPiece: null });
            }
        }
    },
);
