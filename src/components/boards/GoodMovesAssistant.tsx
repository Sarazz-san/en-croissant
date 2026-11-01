import { Button } from "@mantine/core";
import { makeSquare, squareRank, type Chess, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { commands, events } from "@/bindings";
import { getBestMovePieceType, type BrainHandPiece } from "@/utils/brainHand";
import { getBestMoves, type LocalEngine } from "@/utils/engines";
import { filterGoodMoves } from "@/utils/goodMoves";
import {
  assistanceForTurn,
  makeAssistancePositionKey,
  type AssistanceDisplayResult,
  type PlayerAssistanceByColor,
} from "@/utils/playerAssistance";
import { unwrap } from "@/utils/unwrap";
import { BrainHandAssistant } from "./BrainHandAssistant";
import type { OpponentSettings } from "./OpponentForm";
import { gameAssistantSettingsAtom } from "./GoodMovesSettings";

const ASSISTANT_PROCESS_PREFIX = "game-good-moves-";

type ActiveProcess = {
  id: string;
  tab: string;
  token: number;
};

export function GoodMovesAssistant({
  tab,
  gameId,
  gameState,
  gameMoveCount,
  position,
  engine,
  players,
  assistancesByColor,
  brainHandPiece,
  onResult,
}: {
  tab: string;
  gameId: string | null;
  gameState: "settingUp" | "playing" | "gameOver";
  gameMoveCount: number;
  position: Chess | null;
  engine: LocalEngine | null;
  players: { white: OpponentSettings; black: OpponentSettings };
  assistancesByColor: PlayerAssistanceByColor;
  brainHandPiece: BrainHandPiece | null;
  onResult: (result: AssistanceDisplayResult | null) => void;
}) {
  const { t } = useTranslation();
  const settings = useAtomValue(gameAssistantSettingsAtom);
  const activeAssistance = assistanceForTurn(assistancesByColor, position?.turn ?? null);
  const [requestNumber, setRequestNumber] = useState(0);
  const [loading, setLoading] = useState(false);
  const tokenRef = useRef(0);
  const activeProcessRef = useRef<ActiveProcess | null>(null);
  const requestedPositionRef = useRef<string | null>(null);
  const gameMoveCountRef = useRef(gameMoveCount);
  useLayoutEffect(() => {
    gameMoveCountRef.current = gameMoveCount;
  }, [gameMoveCount]);
  const positionFen = position ? makeFen(position.toSetup()) : "";
  const legalMoveCount =
    position === null
      ? 0
      : [...position.allDests()].reduce((count, [from, destinations]) => {
          const piece = position.board.get(from);
          return (
            count +
            [...destinations].reduce(
              (destinationCount, to) =>
                destinationCount +
                (piece?.role === "pawn" && (squareRank(to) === 0 || squareRank(to) === 7) ? 4 : 1),
              0,
            )
          );
        }, 0);
  const positionKey = makeAssistancePositionKey(gameId, positionFen, gameMoveCount);
  const canAssist =
    gameState === "playing" &&
    activeAssistance.mode !== "none" &&
    position !== null &&
    position?.isEnd() === false &&
    players[position.turn].type === "human" &&
    engine !== null;
  const isHumanTurn = position ? players[position.turn].type === "human" : false;

  const killProcess = useCallback(async (active: ActiveProcess) => {
    try {
      unwrap(await commands.killEngine(active.id, active.tab));
    } catch (error) {
      console.error("Failed to stop good-moves assistant engine:", error);
    }
  }, []);

  const invalidate = useCallback(() => {
    tokenRef.current += 1;
    requestedPositionRef.current = null;
    setLoading(false);
    onResult(null);
    const active = activeProcessRef.current;
    activeProcessRef.current = null;
    if (active) void killProcess(active);
  }, [killProcess, onResult]);

  const request = useCallback(() => {
    requestedPositionRef.current = positionKey;
    setLoading(true);
    setRequestNumber((previous) => previous + 1);
  }, [positionKey]);

  useEffect(() => {
    if (!canAssist || !gameId || !position || !engine || !isHumanTurn) return;

    const automatic = activeAssistance.trigger === "automatic";
    if (!automatic && requestedPositionRef.current !== positionKey) return;
    if (legalMoveCount === 0) return;

    const token = ++tokenRef.current;
    const process: ActiveProcess = {
      id: `${ASSISTANT_PROCESS_PREFIX}${gameId}-${engine.id}-${crypto.randomUUID()}`,
      tab,
      token,
    };
    const multipv = activeAssistance.mode === "goodMoves" ? Math.min(4, legalMoveCount) : 1;
    const fen = positionFen;
    activeProcessRef.current = process;
    onResult(null);

    let unlisten: (() => void) | null = null;
    let cancelled = false;

    const run = async () => {
      try {
        unlisten = await events.bestMovesPayload.listen(({ payload }) => {
          if (
            cancelled ||
            tokenRef.current !== token ||
            payload.engine !== process.id ||
            payload.tab !== tab ||
            payload.fen !== fen ||
            payload.moves.length !== 0
          ) {
            return;
          }

          if (activeAssistance.mode === "goodMoves") {
            onResult({
              positionKey,
              goodMoves: filterGoodMoves(
                payload.bestLines,
                legalMoveCount,
                position.turn,
                settings.threshold,
              ),
              brainHandPiece: null,
            });
          } else {
            onResult({
              positionKey,
              goodMoves: [],
              brainHandPiece: getBestMovePieceType(payload.bestLines, position),
            });
          }
          if (payload.progress >= 100) {
            setLoading(false);
            activeProcessRef.current = null;
            void killProcess(process);
          }
        });

        if (cancelled || tokenRef.current !== token) {
          unlisten();
          return;
        }

        await getBestMoves(
          { ...engine, id: process.id },
          tab,
          { t: "Depth", c: settings.depth },
          {
            fen,
            moves: [],
            extraOptions: [{ name: "MultiPV", value: String(multipv) }],
          },
        );
      } catch (error) {
        if (!cancelled && tokenRef.current === token) {
          console.error("Failed to get good-move suggestions:", error);
          setLoading(false);
          tokenRef.current += 1;
          unlisten?.();
          onResult(null);
          activeProcessRef.current = null;
          void killProcess(process);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      tokenRef.current += 1;
      setLoading(false);
      onResult(null);
      if (unlisten) unlisten();
      const active = activeProcessRef.current;
      if (active?.token === token) {
        activeProcessRef.current = null;
        void killProcess(active);
      }
    };
  }, [
    canAssist,
    engine,
    gameId,
    isHumanTurn,
    killProcess,
    legalMoveCount,
    onResult,
    position,
    positionFen,
    positionKey,
    players,
    requestNumber,
    settings.threshold,
    settings.depth,
    activeAssistance.mode,
    activeAssistance.trigger,
    tab,
  ]);

  useEffect(() => {
    if (gameState !== "playing" || !gameId) return;

    let unlistenMove: (() => void) | undefined;
    let unlistenGameOver: (() => void) | undefined;
    let cancelled = false;

    events.gameMoveEvent
      .listen(({ payload }) => {
        if (payload.gameId === gameId && payload.moves.length !== gameMoveCountRef.current) {
          invalidate();
        }
      })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else unlistenMove = unlisten;
      });

    events.gameOverEvent
      .listen(({ payload }) => {
        if (payload.gameId === gameId) invalidate();
      })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else unlistenGameOver = unlisten;
      });

    return () => {
      cancelled = true;
      unlistenMove?.();
      unlistenGameOver?.();
    };
  }, [gameId, gameState, invalidate]);

  useEffect(
    () => () => {
      const active = activeProcessRef.current;
      activeProcessRef.current = null;
      if (active) void killProcess(active);
    },
    [killProcess],
  );

  if (activeAssistance.mode === "none" || !canAssist || !isHumanTurn) {
    return null;
  }

  if (activeAssistance.mode === "handBrain") {
    return (
      <BrainHandAssistant
        piece={brainHandPiece}
        trigger={activeAssistance.trigger}
        loading={loading}
        disabled={legalMoveCount === 0}
        onRequest={request}
      />
    );
  }

  if (activeAssistance.trigger !== "onDemand") return null;

  return (
    <Button variant="light" loading={loading} disabled={legalMoveCount === 0} onClick={request}>
      {t("Board.Opponent.RequestGoodMoves")}
    </Button>
  );
}

export function goodMoveShapes(moves: string[]) {
  return moves.flatMap((uci) => {
    const move = parseUci(uci);
    if (!move || !("from" in move)) return [];
    return [
      {
        orig: makeSquare(move.from),
        dest: makeSquare(move.to),
        brush: "goodMove",
      },
    ];
  });
}
