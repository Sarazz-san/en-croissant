import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { Chess } from "chessops/chess";
import { makeUci, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  mapPlayerAssistanceToColors,
  type PlayerAssistanceByColor,
  type PlayerAssistanceBySlot,
} from "../playerAssistance";
import type { OpponentSettings } from "@/components/boards/OpponentForm";

type BestMovesEvent = {
  payload: {
    engine: string;
    tab: string;
    fen: string;
    moves: string[];
    progress: number;
    bestLines: Array<{
      uciMoves: string[];
      score: { value: { type: "cp"; value: number } };
    }>;
  };
};

type GameEvent = { payload: { gameId: string; moves?: unknown[] } };

const harness = vi.hoisted(() => ({
  settings: {
    players: {
      player1: { mode: "none", trigger: "automatic" },
      player2: { mode: "none", trigger: "automatic" },
    },
    legacy: null,
    threshold: 5,
    depth: 18,
    engineId: null,
  },
  bestMoveListeners: [] as Array<(event: BestMovesEvent) => void>,
  moveListeners: [] as Array<(event: GameEvent) => void>,
  gameOverListeners: [] as Array<(event: GameEvent) => void>,
  requests: [] as Array<{ engineId: string; tab: string; fen: string }>,
  killedEngines: [] as string[],
}));

vi.mock("jotai", () => ({
  useAtomValue: () => harness.settings,
}));

vi.mock("@/bindings", () => ({
  commands: {
    killEngine: vi.fn<(engineId: string) => Promise<{ status: "ok"; data: undefined }>>(
      async (engineId: string) => {
        harness.killedEngines.push(engineId);
        return { status: "ok", data: undefined };
      },
    ),
  },
  events: {
    bestMovesPayload: {
      listen: vi.fn<(listener: (event: BestMovesEvent) => void) => Promise<() => void>>(
        async (listener) => {
          harness.bestMoveListeners.push(listener);
          return () => {
            harness.bestMoveListeners = harness.bestMoveListeners.filter(
              (candidate) => candidate !== listener,
            );
          };
        },
      ),
    },
    gameMoveEvent: {
      listen: vi.fn<(listener: (event: GameEvent) => void) => Promise<() => void>>(
        async (listener) => {
          harness.moveListeners.push(listener);
          return () => {
            harness.moveListeners = harness.moveListeners.filter(
              (candidate) => candidate !== listener,
            );
          };
        },
      ),
    },
    gameOverEvent: {
      listen: vi.fn<(listener: (event: GameEvent) => void) => Promise<() => void>>(
        async (listener) => {
          harness.gameOverListeners.push(listener);
          return () => {
            harness.gameOverListeners = harness.gameOverListeners.filter(
              (candidate) => candidate !== listener,
            );
          };
        },
      ),
    },
  },
}));

vi.mock("@/utils/engines", () => ({
  getBestMoves: vi.fn<
    (
      engine: { id: string },
      tab: string,
      goMode: unknown,
      options: { fen: string },
    ) => Promise<null>
  >(async (engine, tab, _goMode, options) => {
    harness.requests.push({
      engineId: engine.id,
      tab,
      fen: options.fen,
    });
    return null;
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/components/boards/GoodMovesSettings", () => ({
  gameAssistantSettingsAtom: {},
}));

import { GoodMovesAssistant } from "@/components/boards/GoodMovesAssistant";

const engine = {
  id: "helper",
  name: "Helper",
  path: "helper.exe",
  type: "local",
  version: "1",
} as const;
const humanPlayers = {
  white: { type: "human" as const },
  black: { type: "human" as const },
};

let container: HTMLDivElement;
let root: Root;
let shownSuggestions: string[];

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: vi.fn<() => void>(),
      removeListener: vi.fn<() => void>(),
      addEventListener: vi.fn<() => void>(),
      removeEventListener: vi.fn<() => void>(),
      dispatchEvent: vi.fn<(event: Event) => boolean>(),
    }),
  });
  harness.bestMoveListeners = [];
  harness.moveListeners = [];
  harness.gameOverListeners = [];
  harness.requests = [];
  harness.killedEngines = [];
  harness.settings.players.player1 = { mode: "none", trigger: "automatic" };
  harness.settings.players.player2 = { mode: "none", trigger: "automatic" };
  shownSuggestions = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

function positionsAfterMoves() {
  const position = Chess.default();
  const positions = [position.clone()];
  for (const uci of ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"]) {
    const move = parseUci(uci);
    if (!move) throw new Error(`Invalid test move: ${uci}`);
    position.play(move);
    positions.push(position.clone());
  }
  return positions;
}

async function renderAssistant(
  position: Chess,
  assistancesByColor: PlayerAssistanceByColor,
  gameState: "playing" | "gameOver" = "playing",
  onBrainHandPiece: (piece: string | null) => void = () => {},
  gameMoveCount = 0,
  players: { white: OpponentSettings; black: OpponentSettings } = humanPlayers,
) {
  await act(async () => {
    root.render(
      createElement(
        MantineProvider,
        null,
        createElement(GoodMovesAssistant, {
          tab: "test-tab",
          gameId: "test-game",
          gameState,
          gameMoveCount,
          position,
          engine,
          players,
          assistancesByColor,
          brainHandPiece: null,
          onResult: (result) => {
            shownSuggestions = result?.goodMoves ?? [];
            onBrainHandPiece(result?.brainHandPiece ?? null);
          },
        }),
      ),
    );
    await Promise.resolve();
  });
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function emitDelayedMoveAndBestMove(
  position: Chess,
  requestIndex: number,
  gameMoveCount: number,
) {
  const request = harness.requests[requestIndex];
  if (!request) throw new Error("Expected an analysis request for the current position");

  await act(async () => {
    for (const listener of harness.moveListeners) {
      listener({
        payload: {
          gameId: "test-game",
          moves: Array.from({ length: gameMoveCount }, () => ({})),
        },
      });
    }
  });

  const fen = makeFen(position.toSetup());
  const legalMove = [...position.allDests()].flatMap(([from, destinations]) => {
    return [...destinations].map((to) => {
      const move = { from, to };
      return makeUci(move);
    });
  })[0];
  if (!legalMove) throw new Error("Expected a legal test move");

  await act(async () => {
    for (const listener of harness.bestMoveListeners) {
      listener({
        payload: {
          engine: request.engineId,
          tab: request.tab,
          fen,
          moves: [],
          progress: 100,
          bestLines: [
            {
              uciMoves: [legalMove],
              score: { value: { type: "cp", value: 0 } },
            },
          ],
        },
      });
    }
  });
}

const noAssistance = { mode: "none", trigger: "automatic" } as const;
const automaticGoodMoves = { mode: "goodMoves", trigger: "automatic" } as const;
const automaticBrainHand = { mode: "handBrain", trigger: "automatic" } as const;
const onDemandGoodMoves = { mode: "goodMoves", trigger: "onDemand" } as const;

async function playSeveralTurns(
  assistancesByColor: PlayerAssistanceByColor,
  requestOnDemand = false,
): Promise<boolean> {
  const positions = positionsAfterMoves();
  let requestIndex = harness.requests.length;
  const brainHandHints: Array<string | null> = [];
  let behaviorCorrect = true;

  for (const [gameMoveCount, position] of positions.entries()) {
    await renderAssistant(
      position,
      assistancesByColor,
      "playing",
      (piece) => {
        brainHandHints.push(piece);
      },
      gameMoveCount,
    );
    await flushEffects();

    const assistance = assistancesByColor[position.turn];
    if (assistance.mode === "none") {
      behaviorCorrect =
        behaviorCorrect &&
        harness.requests.length === requestIndex &&
        shownSuggestions.length === 0;
      continue;
    }

    if (assistance.trigger === "onDemand") {
      behaviorCorrect = behaviorCorrect && harness.requests.length === requestIndex;
      if (!requestOnDemand) {
        behaviorCorrect =
          behaviorCorrect && shownSuggestions.length === 0 && brainHandHints.at(-1) == null;
        continue;
      }

      const button = container.querySelector("button");
      if (!button) throw new Error("Expected an on-demand assistance button");
      await act(async () => {
        button.click();
        await Promise.resolve();
      });
    }

    behaviorCorrect =
      behaviorCorrect &&
      harness.requests.length === requestIndex + 1 &&
      harness.requests[requestIndex].fen === makeFen(position.toSetup());
    await emitDelayedMoveAndBestMove(position, requestIndex, gameMoveCount);
    requestIndex += 1;

    if (assistance.mode === "goodMoves") {
      behaviorCorrect = behaviorCorrect && shownSuggestions.length === 1;
    } else {
      behaviorCorrect = behaviorCorrect && brainHandHints.at(-1) != null;
    }
  }
  return behaviorCorrect;
}

test.each([true, false])(
  "refreshes every assistance configuration with player 1 white: %s",
  async (player1IsWhite) => {
    const scenarios: Array<[string, PlayerAssistanceBySlot]> = [
      ["player 1 only", { player1: automaticGoodMoves, player2: noAssistance }],
      ["player 2 only", { player1: noAssistance, player2: automaticGoodMoves }],
      ["both with different modes", { player1: automaticGoodMoves, player2: automaticBrainHand }],
      ["neither player", { player1: noAssistance, player2: noAssistance }],
    ];
    const results: boolean[] = [];
    for (const [, slots] of scenarios) {
      results.push(await playSeveralTurns(mapPlayerAssistanceToColors(slots, player1IsWhite)));
    }
    expect(results.every(Boolean)).toBe(true);
  },
);

test.each([true, false])(
  "refreshes on-demand assistance at each assisted turn (player 1 white: %s)",
  async (player1IsWhite) => {
    const slots = {
      player1: onDemandGoodMoves,
      player2: { mode: "handBrain", trigger: "onDemand" } as const,
    };
    expect(await playSeveralTurns(mapPlayerAssistanceToColors(slots, player1IsWhite), true)).toBe(
      true,
    );
  },
);

test("stops analyses on position changes, game end, and unmount before restarting", async () => {
  const [whiteToMove, blackToMove, nextWhiteTurn] = positionsAfterMoves();
  await renderAssistant(
    whiteToMove,
    {
      white: automaticGoodMoves,
      black: noAssistance,
    },
    "playing",
    () => {},
    0,
  );
  await flushEffects();
  const firstEngine = harness.requests[0].engineId;

  await renderAssistant(
    blackToMove,
    {
      white: automaticGoodMoves,
      black: noAssistance,
    },
    "playing",
    () => {},
    1,
  );
  await flushEffects();
  expect(harness.killedEngines).toContain(firstEngine);

  await renderAssistant(
    nextWhiteTurn,
    {
      white: automaticGoodMoves,
      black: noAssistance,
    },
    "playing",
    () => {},
    2,
  );
  await flushEffects();
  const secondEngine = harness.requests[1].engineId;

  await renderAssistant(
    nextWhiteTurn,
    { white: automaticGoodMoves, black: noAssistance },
    "gameOver",
    () => {},
    2,
  );
  expect(harness.killedEngines).toContain(secondEngine);

  await renderAssistant(
    nextWhiteTurn,
    {
      white: automaticGoodMoves,
      black: noAssistance,
    },
    "playing",
    () => {},
    2,
  );
  await flushEffects();
  const thirdEngine = harness.requests[2].engineId;
  await act(async () => {
    root.unmount();
  });
  expect(harness.killedEngines).toContain(thirdEngine);
  root = createRoot(container);
});

test("invalidates assistance when a backend move is not present in the displayed position", async () => {
  const [position] = positionsAfterMoves();
  await renderAssistant(
    position,
    { white: automaticGoodMoves, black: noAssistance },
    "playing",
    () => {},
    0,
    {
      white: { type: "human" },
      black: {
        type: "engine",
        engine: null,
        go: { t: "Depth", c: 10 },
      },
    },
  );
  await flushEffects();
  const activeEngine = harness.requests[0].engineId;

  await act(async () => {
    for (const listener of harness.moveListeners) {
      listener({
        payload: {
          gameId: "test-game",
          moves: [{}],
        },
      });
    }
  });
  expect(harness.killedEngines).toContain(activeEngine);
  expect(shownSuggestions).toEqual([]);
});
