import { Button } from "@mantine/core";
import { makeSquare, squareRank, type Chess, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { commands, events } from "@/bindings";
import { getBestMoves, type LocalEngine } from "@/utils/engines";
import { filterGoodMoves } from "@/utils/goodMoves";
import { unwrap } from "@/utils/unwrap";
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
  position,
  engine,
  players,
  onSuggestions,
}: {
  tab: string;
  gameId: string | null;
  gameState: "settingUp" | "playing" | "gameOver";
  position: Chess | null;
  engine: LocalEngine | null;
  players: { white: OpponentSettings; black: OpponentSettings };
  onSuggestions: (moves: string[]) => void;
}) {
  const { t } = useTranslation();
  const settings = useAtomValue(gameAssistantSettingsAtom);
  const [requestNumber, setRequestNumber] = useState(0);
  const [loading, setLoading] = useState(false);
  const tokenRef = useRef(0);
  const activeProcessRef = useRef<ActiveProcess | null>(null);
  const requestedPositionRef = useRef<string | null>(null);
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
  const positionKey = `${gameId ?? ""}:${positionFen}`;
  const canAssist =
    gameState === "playing" &&
    settings.mode === "goodMoves" &&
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
    onSuggestions([]);
    const active = activeProcessRef.current;
    activeProcessRef.current = null;
    if (active) void killProcess(active);
  }, [killProcess, onSuggestions]);

  const request = useCallback(() => {
    requestedPositionRef.current = positionKey;
    setLoading(true);
    setRequestNumber((previous) => previous + 1);
  }, [positionKey]);

  useEffect(() => {
    if (!canAssist || !gameId || !position || !engine || !isHumanTurn) return;

    const automatic = settings.trigger === "automatic";
    if (!automatic && requestedPositionRef.current !== positionKey) return;
    if (legalMoveCount === 0) return;

    const token = ++tokenRef.current;
    const process: ActiveProcess = {
      id: `${ASSISTANT_PROCESS_PREFIX}${gameId}-${engine.id}-${crypto.randomUUID()}`,
      tab,
      token,
    };
    const multipv = Math.min(4, legalMoveCount);
    const fen = positionFen;
    activeProcessRef.current = process;
    onSuggestions([]);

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

          onSuggestions(
            filterGoodMoves(payload.bestLines, legalMoveCount, position.turn, settings.threshold),
          );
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
          onSuggestions([]);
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
      onSuggestions([]);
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
    onSuggestions,
    position,
    positionFen,
    positionKey,
    players,
    requestNumber,
    settings.depth,
    settings.mode,
    settings.threshold,
    settings.trigger,
    tab,
  ]);

  useEffect(() => {
    if (gameState !== "playing" || !gameId) return;

    let unlistenMove: (() => void) | undefined;
    let unlistenGameOver: (() => void) | undefined;
    let cancelled = false;

    events.gameMoveEvent
      .listen(({ payload }) => {
        if (payload.gameId === gameId) invalidate();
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

  if (
    settings.mode !== "goodMoves" ||
    settings.trigger !== "onDemand" ||
    !canAssist ||
    !isHumanTurn
  ) {
    return null;
  }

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
