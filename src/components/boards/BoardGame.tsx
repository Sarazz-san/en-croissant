import {
  ActionIcon,
  Box,
  Button,
  Checkbox,
  Divider,
  Group,
  NumberInput,
  Paper,
  Portal,
  ScrollArea,
  SegmentedControl,
  Stack,
  Text,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useToggle } from "@mantine/hooks";
import useSWRImmutable from "swr/immutable";
import {
  IconArrowsExchange,
  IconFileText,
  IconPlus,
  IconX,
  IconZoomCheck,
} from "@tabler/icons-react";
import { open } from "@tauri-apps/plugin-dialog";
import type { Piece } from "chessops";
import { makeUci, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { useAtom, useAtomValue } from "jotai";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { match } from "ts-pattern";
import { useStore } from "zustand";
import type { Outcome } from "@/bindings";
import {
  commands,
  type EngineLog,
  events,
  type GameConfig,
  type GameResult,
  type PlayerConfig,
} from "@/bindings";
import type { ChessgroundRef } from "@/chessground/Chessground";
import {
  activeTabAtom,
  flipBoardAfterMoveAtom,
  currentGameIdAtom,
  currentGameStateAtom,
  currentPlayersAtom,
  enginesAtom,
  gameInputColorAtom,
  gameMaiaSettingsAtom,
  gameOpeningBookEnabledAtom,
  gameOpeningBookMaxPlyAtom,
  gameOpeningBookPathAtom,
  gamePlayer1SettingsAtom,
  gamePlayer2SettingsAtom,
  gameSameTimeControlAtom,
  tabsAtom,
} from "@/state/atoms";
import { positionFromFen } from "@/utils/chessops";
import type { LocalEngine } from "@/utils/engines";
import { getDefaultMaiaLevel, isLc0Engine, makeMaiaWeightsPath } from "@/utils/maia";
import type { GameHeaders } from "@/utils/treeReducer";
import {
  makeOpeningGameStart,
  groupOpeningCatalog,
  resolveOpeningSelection,
} from "@/utils/openingStart";
import { unwrap } from "@/utils/unwrap";
import EngineLogsView from "../common/EngineLogsView";
import FileInput from "../common/FileInput";
import GameInfo from "../common/GameInfo";
import GameNotation from "../common/GameNotation";
import MoveControls from "../common/MoveControls";
import { TreeStateContext } from "../common/TreeStateContext";
import Board from "./Board";
import BoardControls from "./BoardControls";
import EditingCard from "./EditingCard";
import { OpponentForm, type OpponentSettings } from "./OpponentForm";
import { MaiaSettings } from "./MaiaSettings";
import { gameAssistantSettingsAtom, GoodMovesSettings } from "./GoodMovesSettings";
import { GoodMovesAssistant } from "./GoodMovesAssistant";
import { gameOpeningStartSelectionAtom, OpeningStartSelector } from "./OpeningStartSelector";
import {
  assistanceForTurn,
  hasPlayerAssistance,
  makeAssistancePositionKey,
  mapPlayerAssistanceToColors,
  NO_PLAYER_ASSISTANCE,
  resolveAssistancePlayerLabel,
  resolvePlayerAssistance,
  resolveVisibleAssistance,
  type AssistanceDisplayResult,
  type PlayerAssistanceByColor,
} from "@/utils/playerAssistance";

function gameResultToOutcome(result: GameResult): Outcome {
  if (result.type === "whiteWins") return "1-0";
  if (result.type === "blackWins") return "0-1";
  return "1/2-1/2";
}

type BackendMove = { uci: string; clock: number | null };

function mapBackendMoves(moves: { uci: string; clock: bigint | null }[]): BackendMove[] {
  return moves.map((m) => ({
    uci: m.uci,
    clock: m.clock !== null ? Number(m.clock) : null,
  }));
}

function BoardGame() {
  const { t } = useTranslation();
  const activeTab = useAtomValue(activeTabAtom);

  const [editingMode, toggleEditingMode] = useToggle();
  const [selectedPiece, setSelectedPiece] = useState<Piece | null>(null);

  const [inputColor, setInputColor] = useAtom(gameInputColorAtom);
  function cycleColor() {
    setInputColor((prev) =>
      match(prev)
        .with("white", () => "black" as const)
        .with("black", () => "random" as const)
        .with("random", () => "white" as const)
        .exhaustive(),
    );
  }

  const [player1Settings, setPlayer1Settings] = useAtom(gamePlayer1SettingsAtom);
  const [player2Settings, setPlayer2Settings] = useAtom(gamePlayer2SettingsAtom);
  const [assistantSettings, setAssistantSettings] = useAtom(gameAssistantSettingsAtom);
  const [maiaSettings, setMaiaSettings] = useAtom(gameMaiaSettingsAtom);
  const [maiaLevels, setMaiaLevels] = useState<number[]>([]);
  const [lc0Probe, setLc0Probe] = useState<{
    signature: string;
    engine: LocalEngine | null;
  } | null>(null);
  const [openingSelection] = useAtom(gameOpeningStartSelectionAtom);
  const engines = useAtomValue(enginesAtom);
  const lc0Candidates = useMemo(
    () =>
      (engines ?? []).filter(
        (engine): engine is LocalEngine =>
          engine.type === "local" && /lc0|leela chess zero/i.test(`${engine.name} ${engine.path}`),
      ),
    [engines],
  );
  const lc0Signature = lc0Candidates.map((engine) => `${engine.id}:${engine.path}`).join("|");
  const lc0Status =
    engines === undefined
      ? "loading"
      : lc0Candidates.length === 0
        ? "missing"
        : lc0Probe?.signature !== lc0Signature
          ? "loading"
          : lc0Probe.engine
            ? "available"
            : "missing";
  const lc0Engine = lc0Status === "available" ? (lc0Probe?.engine ?? null) : null;
  const onMaiaLevelsChange = useCallback(
    (levels: number[]) => {
      setMaiaLevels(levels);
      setPlayer1Settings((prev) =>
        prev.type === "maia"
          ? {
              ...prev,
              maiaLevel: getDefaultMaiaLevel(levels, prev.maiaLevel) ?? prev.maiaLevel,
            }
          : prev,
      );
      setPlayer2Settings((prev) =>
        prev.type === "maia"
          ? {
              ...prev,
              maiaLevel: getDefaultMaiaLevel(levels, prev.maiaLevel) ?? prev.maiaLevel,
            }
          : prev,
      );
    },
    [setPlayer1Settings, setPlayer2Settings],
  );
  const maiaUnsupportedMatch =
    (player1Settings.type === "maia" && player2Settings.type !== "human") ||
    (player2Settings.type === "maia" && player1Settings.type !== "human");
  const maiaSelected = player1Settings.type === "maia" || player2Settings.type === "maia";

  useEffect(() => {
    if (!maiaSelected || engines === undefined) return;
    let active = true;
    if (lc0Candidates.length === 0) return;
    void (async () => {
      for (const candidate of lc0Candidates) {
        const result = await commands.getEngineConfig(candidate.path);
        if (!active) return;
        if (result.status === "ok") {
          const config = result.data;
          if (
            isLc0Engine(
              config.name,
              config.options.map((option) => option.value.name),
            )
          ) {
            setLc0Probe({ signature: lc0Signature, engine: candidate });
            return;
          }
        }
      }
      if (active) {
        setLc0Probe({ signature: lc0Signature, engine: null });
      }
    })().catch((error: unknown) => {
      if (active) {
        console.error("Could not inspect lc0 UCI options:", error);
        setLc0Probe({ signature: lc0Signature, engine: null });
      }
    });

    return () => {
      active = false;
    };
  }, [engines, lc0Candidates, lc0Signature, maiaSelected]);
  const {
    data: openingCatalog,
    isLoading: isOpeningCatalogLoading,
    error: openingCatalogError,
  } = useSWRImmutable("engine-game-opening-catalog", async () => commands.getOpeningCatalog());
  const openingFamilies = useMemo(
    () => groupOpeningCatalog(openingCatalog ?? []),
    [openingCatalog],
  );
  const selectedOpening = resolveOpeningSelection(openingFamilies, openingSelection);
  const player1Name =
    player1Settings.type === "human"
      ? player1Settings.name
      : player1Settings.type === "maia"
        ? `Maia ${player1Settings.maiaLevel}`
        : player1Settings.engine?.name;
  const player2Name =
    player2Settings.type === "human"
      ? player2Settings.name
      : player2Settings.type === "maia"
        ? `Maia ${player2Settings.maiaLevel}`
        : player2Settings.engine?.name;
  const player1Color = inputColor === "random" ? null : inputColor === "white" ? "white" : "black";
  const player2Color = player1Color === null ? null : player1Color === "white" ? "black" : "white";
  const player1AssistanceLabel = resolveAssistancePlayerLabel(player1Name, player1Color, 1);
  const player2AssistanceLabel = resolveAssistancePlayerLabel(player2Name, player2Color, 2);
  const maiaPlayerSettings = maiaSelected
    ? player1Settings.type === "maia"
      ? player1Settings
      : player2Settings.type === "maia"
        ? player2Settings
        : null
    : null;

  function getPlayers() {
    let isPlayer1White = inputColor === "white";

    if (inputColor === "random") {
      isPlayer1White = Math.random() > 0.5;
    }

    return {
      white: isPlayer1White ? player1Settings : player2Settings,
      black: isPlayer1White ? player2Settings : player1Settings,
      player1IsWhite: isPlayer1White,
    };
  }

  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const headers = useStore(store, (s) => s.headers);
  const setFen = useStore(store, (s) => s.setFen);
  const setHeaders = useStore(store, (s) => s.setHeaders);
  const setResult = useStore(store, (s) => s.setResult);
  const appendMove = useStore(store, (s) => s.appendMove);
  const resetTree = useStore(store, (s) => s.reset);

  const [, setTabs] = useAtom(tabsAtom);
  const autoFlipBoard = useAtomValue(flipBoardAfterMoveAtom);

  const boardRef = useRef(null);
  const cgRef = useRef<ChessgroundRef>(null);
  const [gameState, setGameState] = useAtom(currentGameStateAtom);
  const [players, setPlayers] = useAtom(currentPlayersAtom);

  const [whiteTime, setWhiteTime] = useState<number | null>(null);
  const [blackTime, setBlackTime] = useState<number | null>(null);
  const [gameId, setGameId] = useAtom(currentGameIdAtom);
  const [assistanceResult, setAssistanceResult] = useState<AssistanceDisplayResult | null>(null);
  const [gamePlayerAssistances, setGamePlayerAssistances] = useState<PlayerAssistanceByColor>({
    white: { ...NO_PLAYER_ASSISTANCE },
    black: { ...NO_PLAYER_ASSISTANCE },
  });

  const [logsOpened, toggleLogsOpened] = useToggle();
  const [logsColor, setLogsColor] = useState<"white" | "black">("white");
  const [engineLogs, setEngineLogs] = useState<EngineLog[]>([]);
  const [openingBookPath, setOpeningBookPath] = useAtom(gameOpeningBookPathAtom);
  const [openingBookEnabled, setOpeningBookEnabled] = useAtom(gameOpeningBookEnabledAtom);
  const [openingBookMaxPly, setOpeningBookMaxPly] = useAtom(gameOpeningBookMaxPlyAtom);

  const hasEngine = players.white.type !== "human" || players.black.type !== "human";

  const isPlayerVsEngine =
    (players.white.type === "human" && players.black.type !== "human") ||
    (players.black.type === "human" && players.white.type !== "human");

  const isHumanVsHuman = players.white.type === "human" && players.black.type === "human";
  const assistantEngine =
    engines?.find(
      (engine): engine is LocalEngine =>
        engine.type === "local" && engine.id === assistantSettings.engineId,
    ) ?? null;
  const defaultAssistantEngine =
    (player1Settings.type === "engine" ? player1Settings.engine : null) ??
    (player2Settings.type === "engine" ? player2Settings.engine : null) ??
    engines?.find((engine): engine is LocalEngine => engine.type === "local") ??
    null;

  const fetchEngineLogs = useCallback(async () => {
    if (!gameId || !hasEngine) return;
    let color = logsColor;
    if (players.white.type === "human" && players.black.type !== "human") {
      color = "black";
    } else if (players.black.type === "human" && players.white.type !== "human") {
      color = "white";
    }
    const result = await commands.getGameEngineLogs(gameId, color);
    if (result.status === "ok") {
      setEngineLogs(result.data);
    }
  }, [gameId, logsColor, hasEngine, players.white.type, players.black.type]);

  useEffect(() => {
    if (logsOpened) {
      fetchEngineLogs();
    }
  }, [logsOpened, fetchEngineLogs]);

  const syncTreeWithMoves = useCallback(
    (backendMoves: BackendMove[]) => {
      const treeMoves: string[] = [];
      let node = root;
      while (node.children.length > 0) {
        node = node.children[0];
        if (node.move) {
          treeMoves.push(makeUci(node.move));
        }
      }

      let needsReset = false;
      for (let i = 0; i < treeMoves.length; i++) {
        if (i >= backendMoves.length || treeMoves[i] !== backendMoves[i].uci) {
          needsReset = true;
          break;
        }
      }

      if (needsReset) {
        setFen(root.fen);
        for (const move of backendMoves) {
          const parsed = parseUci(move.uci);
          if (parsed) {
            appendMove({
              payload: parsed,
              clock: move.clock !== null ? Number(move.clock) : undefined,
            });
          }
        }
        return true;
      }

      if (backendMoves.length > treeMoves.length) {
        for (let i = treeMoves.length; i < backendMoves.length; i++) {
          const move = backendMoves[i];
          const parsed = parseUci(move.uci);
          if (parsed) {
            appendMove({
              payload: parsed,
              clock: move.clock !== null ? Number(move.clock) : undefined,
            });
          }
        }
        return true;
      }

      return false;
    },
    [root, setFen, appendMove],
  );

  function changeToAnalysisMode() {
    setTabs((prev) =>
      prev.map((tab) => (tab.value === activeTab ? { ...tab, type: "analysis" } : tab)),
    );
  }

  const [pos, error] = useMemo(() => {
    let node = root;
    while (node.children.length > 0) {
      node = node.children[0];
    }
    return positionFromFen(node.fen);
  }, [root]);
  const gameMoveCount = getTreeMoves().length;
  const assistancePositionKey = makeAssistancePositionKey(
    gameId,
    pos ? makeFen(pos.toSetup()) : "",
    gameMoveCount,
  );
  const assistanceForCurrentTurn = assistanceForTurn(gamePlayerAssistances, pos?.turn ?? null);
  const visibleAssistance = resolveVisibleAssistance(
    assistanceResult,
    assistancePositionKey,
    assistanceForCurrentTurn.mode,
    gameState === "playing" && pos !== null && players[pos.turn].type === "human",
  );

  useEffect(() => {
    if (gameState !== "playing" || !isHumanVsHuman || !autoFlipBoard || !pos) return;

    const { headers, setHeaders } = store.getState();
    if (headers.orientation !== pos.turn) {
      setHeaders({ ...headers, orientation: pos.turn });
    }
  }, [gameState, isHumanVsHuman, autoFlipBoard, pos, headers.orientation, store]);

  function toPlayerConfig(settings: OpponentSettings): PlayerConfig {
    if (settings.type === "human") {
      return {
        type: "human",
        name: settings.name ?? "Player",
      };
    }
    if (settings.type === "maia") {
      return {
        type: "maia",
        name: `Maia ${settings.maiaLevel}`,
        config: {
          enginePath: lc0Engine?.path ?? "",
          weightsPath: makeMaiaWeightsPath(maiaSettings.weightsDirectory, settings.maiaLevel),
          options: (lc0Engine?.settings ?? []).map((option) => ({
            name: option.name,
            value: option.value?.toString() ?? "",
          })),
          variety: maiaSettings.variety,
        },
      };
    }
    return {
      type: "engine",
      name: settings.engine?.name ?? "Engine",
      path: settings.engine?.path ?? "",
      options: (settings.engineSettings ?? settings.engine?.settings ?? [])
        .filter((s) => s.name !== "MultiPV")
        .map((s) => ({
          name: s.name,
          value: s.value?.toString() ?? "",
        })),
      go: settings.timeControl ? null : settings.go,
    };
  }

  function getTreeMoves(): string[] {
    const moves: string[] = [];
    let node = root;
    while (node.children.length > 0) {
      node = node.children[0];
      if (node.move) {
        moves.push(makeUci(node.move));
      }
    }
    return moves;
  }

  async function startGame() {
    if (openingSelection && !selectedOpening) return;
    const playerSettings = getPlayers();
    const maiaPlayer =
      playerSettings.white.type === "maia"
        ? playerSettings.white
        : playerSettings.black.type === "maia"
          ? playerSettings.black
          : null;
    if (maiaPlayer) {
      if (maiaUnsupportedMatch) {
        notifications.show({
          title: t("Common.Error"),
          message: t("Board.Maia.UnsupportedMatch"),
          color: "red",
        });
        return;
      }
      if (
        lc0Engine === null ||
        !maiaLevels.includes(maiaPlayer.maiaLevel) ||
        !maiaSettings.weightsDirectory
      ) {
        notifications.show({
          title: t("Common.Error"),
          message:
            lc0Status === "missing" ? t("Board.Maia.Lc0Missing") : t("Board.Maia.WeightsMissing"),
          color: "red",
        });
        return;
      }
    }
    const playerAssistances = resolvePlayerAssistance(
      assistantSettings,
      player1Settings.type === "human",
      player2Settings.type === "human",
    );
    const assistancesByColor = mapPlayerAssistanceToColors(
      playerAssistances,
      playerSettings.player1IsWhite,
    );
    setGamePlayerAssistances(assistancesByColor);
    setPlayers({
      white: playerSettings.white,
      black: playerSettings.black,
    });
    setAssistanceResult(null);

    if (hasPlayerAssistance(playerAssistances)) {
      const currentAssistantEngine = engines?.find(
        (engine): engine is LocalEngine =>
          engine.type === "local" && engine.id === assistantSettings.engineId,
      );
      const opponentEngine =
        (playerSettings.white.type === "engine" ? playerSettings.white.engine : null) ??
        (playerSettings.black.type === "engine" ? playerSettings.black.engine : null);
      const defaultEngine =
        opponentEngine ??
        engines?.find((engine): engine is LocalEngine => engine.type === "local") ??
        null;
      const selectedEngine = currentAssistantEngine ?? defaultEngine;
      if (selectedEngine && selectedEngine.id !== assistantSettings.engineId) {
        setAssistantSettings((prev) => ({ ...prev, engineId: selectedEngine.id }));
      }
    }

    const boardOrientation =
      playerSettings.black.type === "human" && playerSettings.white.type !== "human"
        ? "black"
        : "white";

    const newGameId = `${activeTab}-game`;
    setGameId(newGameId);

    const openingForGame = selectedOpening;
    const openingStart = makeOpeningGameStart(openingForGame, root.fen, getTreeMoves());

    const config: GameConfig = {
      white: toPlayerConfig(playerSettings.white),
      black: toPlayerConfig(playerSettings.black),
      whiteTimeControl: playerSettings.white.timeControl
        ? {
            initialTime: playerSettings.white.timeControl.seconds,
            increment: playerSettings.white.timeControl.increment ?? 0,
          }
        : null,
      blackTimeControl: playerSettings.black.timeControl
        ? {
            initialTime: playerSettings.black.timeControl.seconds,
            increment: playerSettings.black.timeControl.increment ?? 0,
          }
        : null,
      initialFen: openingStart.initialFen,
      initialMoves: openingStart.initialMoves,
      openingCatalogId: openingForGame?.id ?? null,
      openingBook:
        openingBookEnabled && openingBookPath
          ? { path: openingBookPath, maxPly: Math.max(1, openingBookMaxPly) }
          : null,
    } as GameConfig;

    try {
      const result = await commands.startGame(newGameId, config);
      const state = unwrap(result);

      setWhiteTime(state.whiteTime !== null ? Number(state.whiteTime) : null);
      setBlackTime(state.blackTime !== null ? Number(state.blackTime) : null);

      setGameState("playing");

      setFen(state.initialFen);
      for (const move of mapBackendMoves(state.moves)) {
        const parsed = parseUci(move.uci);
        if (parsed) {
          appendMove({
            payload: parsed,
            clock: move.clock ?? undefined,
          });
        }
      }

      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, ".");
      const timeStr = now.toISOString().slice(11, 19);

      const whiteIsEngine = playerSettings.white.type !== "human";
      const blackIsEngine = playerSettings.black.type !== "human";
      let eventStr = "Casual Game";
      if (whiteIsEngine && blackIsEngine) {
        eventStr = "Engine Match";
      } else if (whiteIsEngine || blackIsEngine) {
        eventStr = maiaPlayer ? "Player vs Maia" : "Player vs Engine";
      } else {
        eventStr = "Player Match";
      }

      const formatTimeControl = (settings: OpponentSettings): string => {
        if (!settings.timeControl) return "-";
        const seconds = settings.timeControl.seconds / 1000;
        const increment = (settings.timeControl.increment ?? 0) / 1000;
        return increment ? `${seconds}+${increment}` : `${seconds}`;
      };

      const whiteTimeControl = formatTimeControl(playerSettings.white);
      const blackTimeControl = formatTimeControl(playerSettings.black);
      const sameTimeControl = whiteTimeControl === blackTimeControl;

      const newHeaders: Partial<GameHeaders> = {
        white: state.whitePlayer,
        black: state.blackPlayer,
        event: eventStr,
        site: "En Croissant",
        date: dateStr,
        time: timeStr,
        time_control: undefined,
        orientation: boardOrientation,
        eco: openingForGame?.eco ?? null,
        other: {
          ...Object.fromEntries(
            Object.entries(headers.other ?? {}).filter(([key]) => key !== "Opening"),
          ),
          ...(openingForGame ? { Opening: openingForGame.name } : {}),
        },
      };

      if (sameTimeControl) {
        if (whiteTimeControl !== "-") {
          newHeaders.time_control = whiteTimeControl;
        }
      } else {
        newHeaders.white_time_control = whiteTimeControl;
        newHeaders.black_time_control = blackTimeControl;
      }

      if (playerSettings.white.type === "engine") {
        newHeaders.white_elo = playerSettings.white.engine?.elo ?? undefined;
      }

      if (playerSettings.black.type === "engine") {
        newHeaders.black_elo = playerSettings.black.engine?.elo ?? undefined;
      }

      setHeaders({
        ...headers,
        ...newHeaders,
        fen: state.initialFen,
      });

      setTabs((prev) =>
        prev.map((tab) =>
          tab.value === activeTab
            ? { ...tab, name: `${state.whitePlayer} vs. ${state.blackPlayer}` }
            : tab,
        ),
      );
    } catch (err) {
      console.error("Failed to start game:", err);
      notifications.show({
        title: t("Common.Error"),
        message: err instanceof Error ? err.message : String(err),
        color: "red",
      });
    }
  }

  const handleHumanMove = useCallback(
    async (uci: string) => {
      if (!gameId || gameState !== "playing") return;
      try {
        await commands.makeGameMove(gameId, uci);
      } catch (err) {
        console.error("Failed to make move:", err);
      }
    },
    [gameId, gameState],
  );

  const pendingMovesRef = useRef<{ uci: string; clock: number | null }[] | null>(null);
  const pendingTimesRef = useRef<{
    white: number | null;
    black: number | null;
  } | null>(null);
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const THROTTLE_MS = 150;

  const syncTreeWithMovesRef = useRef(syncTreeWithMoves);
  syncTreeWithMovesRef.current = syncTreeWithMoves;

  const applyPendingUpdates = useCallback(() => {
    if (pendingMovesRef.current) {
      syncTreeWithMovesRef.current(pendingMovesRef.current);
      pendingMovesRef.current = null;
    }
    if (pendingTimesRef.current) {
      setWhiteTime(pendingTimesRef.current.white);
      setBlackTime(pendingTimesRef.current.black);
      pendingTimesRef.current = null;
    }
    throttleTimerRef.current = null;

    setTimeout(() => {
      cgRef.current?.playPremove();
    }, 0);
  }, []);

  const scheduleUpdate = useCallback(() => {
    if (!throttleTimerRef.current) {
      throttleTimerRef.current = setTimeout(applyPendingUpdates, THROTTLE_MS);
    }
  }, [applyPendingUpdates]);

  const onTakeBack = useCallback(async () => {
    if (!gameId || gameState !== "playing") return;
    const result = await commands.takeBackGameMove(gameId, null);
  }, [gameId, gameState]);

  useEffect(() => {
    if (gameState !== "playing" || !gameId) return;

    const currentGameId = gameId;

    const unlistenMove = events.gameMoveEvent.listen(({ payload }) => {
      if (payload.gameId !== currentGameId) return;

      pendingMovesRef.current = mapBackendMoves(payload.moves);
      pendingTimesRef.current = {
        white: payload.whiteTime !== null ? Number(payload.whiteTime) : null,
        black: payload.blackTime !== null ? Number(payload.blackTime) : null,
      };
      scheduleUpdate();
    });

    const unlistenClock = events.clockUpdateEvent.listen(({ payload }) => {
      if (payload.gameId !== currentGameId) return;
      setWhiteTime(payload.whiteTime !== null ? Number(payload.whiteTime) : null);
      setBlackTime(payload.blackTime !== null ? Number(payload.blackTime) : null);
    });

    const unlistenGameOver = events.gameOverEvent.listen(({ payload }) => {
      if (payload.gameId !== currentGameId) return;

      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      pendingMovesRef.current = null;
      pendingTimesRef.current = null;

      syncTreeWithMovesRef.current(mapBackendMoves(payload.moves));

      setGameState("gameOver");
      setResult(gameResultToOutcome(payload.result));
    });

    const unlistenGameError = events.gameErrorEvent.listen(({ payload }) => {
      if (payload.gameId !== currentGameId) return;
      notifications.show({
        title: t("Board.Maia.MoveFailedTitle"),
        message: payload.message,
        color: "red",
      });
    });

    return () => {
      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      unlistenMove.then((f) => f());
      unlistenClock.then((f) => f());
      unlistenGameOver.then((f) => f());
      unlistenGameError.then((f) => f());
    };
  }, [gameId, gameState, scheduleUpdate, setGameState, setResult, t]);

  useEffect(() => {
    if (gameState === "playing" && gameId) {
      commands.getGameState(gameId).then((result) => {
        if (result.status === "ok") {
          const state = result.data;

          syncTreeWithMovesRef.current(mapBackendMoves(state.moves));

          setWhiteTime(state.whiteTime !== null ? Number(state.whiteTime) : null);
          setBlackTime(state.blackTime !== null ? Number(state.blackTime) : null);

          if (state.status !== "playing") {
            setGameState("gameOver");
            if (typeof state.status === "object" && "finished" in state.status) {
              setResult(gameResultToOutcome(state.status.finished.result));
            }
          }
        }
      });
    }
  }, [gameId, gameState, setGameState, setResult]);

  const movable = useMemo(() => {
    if (players.white.type === "human" && players.black.type === "human") {
      return "turn";
    }
    if (players.white.type === "human") {
      return "white";
    }
    if (players.black.type === "human") {
      return "black";
    }
    return "none";
  }, [players]);

  const [sameTimeControl, setSameTimeControl] = useAtom(gameSameTimeControlAtom);

  const onePlayerIsEngine = players.white.type !== players.black.type;
  const isEngineVsEngine = players.white.type === "engine" && players.black.type === "engine";

  function getResignationLosingColor(): "white" | "black" {
    if (isPlayerVsEngine) {
      return players.white.type === "human" ? "white" : "black";
    }
    return pos?.turn === "white" ? "white" : "black";
  }

  async function handleAbort() {
    if (!gameId) return;
    await commands.abortGame(gameId);
    setGameState("gameOver");
    setResult("*");
  }

  async function handleResign() {
    if (!gameId) return;
    const losingColor = getResignationLosingColor();
    await commands.resignGame(gameId, losingColor);
  }

  async function handleNewGame() {
    setGameId(null);
    setGameState("settingUp");
    setWhiteTime(null);
    setBlackTime(null);
    resetTree();
  }

  async function handleSelectOpeningBook() {
    const selected = await open({
      multiple: false,
      filters: [
        {
          name: "Opening Book",
          extensions: ["pgn", "epd", "bin", "zip"],
        },
      ],
    });

    if (typeof selected === "string") {
      setOpeningBookPath(selected);
    }
  }

  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        <Board
          editingMode={gameState === "settingUp" && editingMode}
          viewOnly={gameState !== "playing" && !editingMode}
          disableVariations
          boardRef={boardRef}
          movable={gameState === "settingUp" && editingMode ? "none" : movable}
          whiteTime={gameState === "playing" ? (whiteTime ?? undefined) : undefined}
          blackTime={gameState === "playing" ? (blackTime ?? undefined) : undefined}
          onMove={handleHumanMove}
          selectedPiece={selectedPiece}
          cgRef={cgRef}
          enablePremoves={isPlayerVsEngine && gameState === "playing"}
          goodMoveSuggestions={visibleAssistance.goodMoves}
        />
      </Portal>
      <Portal target="#topRight" style={{ height: "100%", overflow: "hidden" }}>
        <Paper withBorder shadow="sm" p="md" h="100%">
          {logsOpened ? (
            <EngineLogsView
              logs={engineLogs}
              onRefresh={fetchEngineLogs}
              additionalControls={
                <>
                  {players.white.type === "engine" && players.black.type === "engine" ? (
                    <SegmentedControl
                      value={logsColor}
                      onChange={(value) => setLogsColor(value as "white" | "black")}
                      data={[
                        { value: "white", label: "White" },
                        { value: "black", label: "Black" },
                      ]}
                    />
                  ) : (
                    <div />
                  )}
                  <ActionIcon flex={0} onClick={() => toggleLogsOpened()}>
                    <IconX size="1.2rem" />
                  </ActionIcon>
                </>
              }
            />
          ) : (
            <>
              {gameState === "settingUp" && (
                <Stack h="100%" gap={0}>
                  <ScrollArea style={{ flex: 1 }} offsetScrollbars>
                    <Stack>
                      <Group>
                        <Text flex={1} ta="center" fz="lg" fw="bold">
                          {match(inputColor)
                            .with("white", () => "White")
                            .with("random", () => "Random")
                            .with("black", () => "Black")
                            .exhaustive()}
                        </Text>
                        <ActionIcon onClick={cycleColor}>
                          <IconArrowsExchange />
                        </ActionIcon>
                        <Text flex={1} ta="center" fz="lg" fw="bold">
                          {match(inputColor)
                            .with("white", () => "Black")
                            .with("random", () => "Random")
                            .with("black", () => "White")
                            .exhaustive()}
                        </Text>
                      </Group>
                      <Box flex={1}>
                        <Group style={{ alignItems: "start" }}>
                          <OpponentForm
                            sameTimeControl={sameTimeControl}
                            opponent={player1Settings}
                            setOpponent={setPlayer1Settings}
                            setOtherOpponent={setPlayer2Settings}
                            maiaLevels={maiaLevels}
                          />
                          <Divider orientation="vertical" />
                          <OpponentForm
                            sameTimeControl={sameTimeControl}
                            opponent={player2Settings}
                            setOpponent={setPlayer2Settings}
                            setOtherOpponent={setPlayer1Settings}
                            maiaLevels={maiaLevels}
                          />
                        </Group>
                      </Box>

                      <Paper withBorder p="sm">
                        <Stack>
                          {maiaPlayerSettings && (
                            <>
                              <Divider variant="dashed" label={t("Board.Maia.Settings")} />
                              <MaiaSettings
                                settings={maiaSettings}
                                setSettings={setMaiaSettings}
                                onLevelsChange={onMaiaLevelsChange}
                                engineStatus={lc0Status}
                                unsupportedMatch={maiaUnsupportedMatch}
                              />
                            </>
                          )}
                          <Checkbox
                            label={t("Board.Opponent.SameTimeControl")}
                            checked={sameTimeControl}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSameTimeControl(checked);
                              if (checked) {
                                setPlayer2Settings((prev) => ({
                                  ...prev,
                                  timeControl: player1Settings.timeControl,
                                  timeUnit: player1Settings.timeUnit,
                                  incrementUnit: player1Settings.incrementUnit,
                                }));
                              }
                            }}
                          />

                          <Divider variant="dashed" />

                          <Checkbox
                            label={t("Board.Opponent.EnableOpeningBook")}
                            checked={openingBookEnabled}
                            onChange={(e) => setOpeningBookEnabled(e.currentTarget.checked)}
                          />

                          {openingBookEnabled && (
                            <>
                              <FileInput
                                label="Opening book (.pgn/.epd/.bin/.zip)"
                                description={t("Import.PGN.ClickToSelect")}
                                filename={openingBookPath}
                                onClick={handleSelectOpeningBook}
                              />
                              {openingBookPath?.includes(".bin") && (
                                <NumberInput
                                  label="Polyglot max plies"
                                  description="Maximum number of plies from the starting position that the opening book will be used for."
                                  min={1}
                                  value={openingBookMaxPly}
                                  onChange={(value) => {
                                    if (typeof value === "number" && Number.isFinite(value)) {
                                      setOpeningBookMaxPly(Math.max(1, Math.trunc(value)));
                                    }
                                  }}
                                />
                              )}
                            </>
                          )}
                          <OpeningStartSelector
                            catalog={openingCatalog}
                            loading={isOpeningCatalogLoading}
                            error={openingCatalogError}
                          />
                          {(player1Settings.type === "human" ||
                            player2Settings.type === "human") && (
                            <GoodMovesSettings
                              defaultEngine={defaultAssistantEngine}
                              player1IsHuman={player1Settings.type === "human"}
                              player2IsHuman={player2Settings.type === "human"}
                              player1Label={player1AssistanceLabel}
                              player2Label={player2AssistanceLabel}
                            />
                          )}
                        </Stack>
                      </Paper>
                    </Stack>
                  </ScrollArea>

                  <Divider pb="sm" />
                  <Button
                    onClick={startGame}
                    fullWidth
                    variant="light"
                    disabled={
                      error !== null ||
                      (openingSelection !== null && !selectedOpening) ||
                      (maiaPlayerSettings !== null &&
                        (maiaUnsupportedMatch ||
                          lc0Status !== "available" ||
                          lc0Engine === null ||
                          !maiaSettings.weightsDirectory ||
                          !maiaLevels.includes(maiaPlayerSettings.maiaLevel)))
                    }
                  >
                    {t("Board.Opponent.StartGame")}
                  </Button>
                </Stack>
              )}
              {(gameState === "playing" || gameState === "gameOver") && (
                <Stack h="100%">
                  <Box flex={1}>
                    <GameInfo headers={headers} />
                  </Box>
                  <Group grow>
                    {gameState === "playing" && (
                      <Button
                        variant="default"
                        color="red"
                        onClick={isEngineVsEngine ? handleAbort : handleResign}
                        leftSection={<IconX />}
                      >
                        {isEngineVsEngine ? "Abort" : "Resign"}
                      </Button>
                    )}
                    {gameState === "playing" && activeTab && (
                      <GoodMovesAssistant
                        tab={activeTab}
                        gameId={gameId}
                        gameState={gameState}
                        gameMoveCount={gameMoveCount}
                        position={pos}
                        engine={assistantEngine ?? defaultAssistantEngine}
                        players={players}
                        assistancesByColor={gamePlayerAssistances}
                        brainHandPiece={visibleAssistance.brainHandPiece}
                        onResult={setAssistanceResult}
                      />
                    )}
                    {gameState === "gameOver" && (
                      <Button variant="default" onClick={handleNewGame} leftSection={<IconPlus />}>
                        New Game
                      </Button>
                    )}
                    <Button
                      variant="default"
                      onClick={() => changeToAnalysisMode()}
                      leftSection={<IconZoomCheck />}
                    >
                      Analyze
                    </Button>

                    {hasEngine && (
                      <Button
                        variant="default"
                        onClick={() => toggleLogsOpened()}
                        leftSection={<IconFileText size="1rem" />}
                      >
                        Engine Logs
                      </Button>
                    )}
                  </Group>
                </Stack>
              )}
            </>
          )}
        </Paper>
      </Portal>
      <Portal target="#bottomRight" style={{ height: "100%" }}>
        {gameState === "settingUp" && editingMode ? (
          <EditingCard
            boardRef={boardRef}
            setEditingMode={toggleEditingMode}
            selectedPiece={selectedPiece}
            setSelectedPiece={setSelectedPiece}
          />
        ) : (
          <Stack h="100%" gap="xs">
            <GameNotation
              topBar
              controls={
                <BoardControls
                  editingMode={gameState === "settingUp" && editingMode}
                  toggleEditingMode={toggleEditingMode}
                  dirty={false}
                  canTakeBack={onePlayerIsEngine}
                  onTakeBack={onTakeBack}
                  disableVariations
                  allowEditing={gameState === "settingUp"}
                />
              }
            />
            <MoveControls />
          </Stack>
        )}
      </Portal>
    </>
  );
}

export default BoardGame;
