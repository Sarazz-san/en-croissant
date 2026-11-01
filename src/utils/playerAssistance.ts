import { DEFAULT_GOOD_MOVE_DEPTH, DEFAULT_GOOD_MOVE_THRESHOLD } from "./goodMoves";
import type { BrainHandPiece } from "./brainHand";

export type GameAssistantMode = "none" | "goodMoves" | "handBrain";
export type GoodMovesTrigger = "automatic" | "onDemand";
export type PlayerSlot = "player1" | "player2";
export type PlayerColor = "white" | "black";

export type PlayerAssistance = {
    mode: GameAssistantMode;
    trigger: GoodMovesTrigger;
};

export type PlayerAssistanceBySlot = Record<PlayerSlot, PlayerAssistance>;
export type PlayerAssistanceByColor = Record<PlayerColor, PlayerAssistance>;
export type AssistancePlayerLabel =
    | { type: "color"; color: PlayerColor }
    | { type: "name"; name: string }
    | { type: "neutral"; number: 1 | 2 };
export type AssistanceDisplayResult = {
    positionKey: string;
    goodMoves: string[];
    brainHandPiece: BrainHandPiece | null;
};
export type VisibleAssistance = Pick<AssistanceDisplayResult, "goodMoves" | "brainHandPiece">;

export type GameAssistantSettingsValue = {
    players: PlayerAssistanceBySlot;
    legacy: PlayerAssistance | null;
    threshold: number;
    depth: number;
    engineId: string | null;
};

export const NO_PLAYER_ASSISTANCE: PlayerAssistance = {
    mode: "none",
    trigger: "automatic",
};

export const DEFAULT_GAME_ASSISTANT_SETTINGS: GameAssistantSettingsValue = {
    players: {
        player1: { ...NO_PLAYER_ASSISTANCE },
        player2: { ...NO_PLAYER_ASSISTANCE },
    },
    legacy: null,
    threshold: DEFAULT_GOOD_MOVE_THRESHOLD,
    depth: DEFAULT_GOOD_MOVE_DEPTH,
    engineId: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePlayerAssistance(value: unknown): PlayerAssistance {
    if (!isRecord(value)) return { ...NO_PLAYER_ASSISTANCE };
    const mode = value.mode === "goodMoves" || value.mode === "handBrain" ? value.mode : "none";
    return {
        mode,
        trigger: value.trigger === "onDemand" ? "onDemand" : "automatic",
    };
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(value)));
}

export function normalizeGameAssistantSettings(value: unknown): GameAssistantSettingsValue {
    const stored = isRecord(value) ? value : {};
    const players = isRecord(stored.players) ? stored.players : null;
    const legacy = stored.legacy ? normalizePlayerAssistance(stored.legacy) : null;
    const isNewFormat = players !== null;

    return {
        players: isNewFormat
            ? {
                  player1: normalizePlayerAssistance(players.player1),
                  player2: normalizePlayerAssistance(players.player2),
              }
            : {
                  player1: { ...NO_PLAYER_ASSISTANCE },
                  player2: { ...NO_PLAYER_ASSISTANCE },
              },
        legacy:
            legacy ??
            (!isNewFormat && stored.mode !== undefined ? normalizePlayerAssistance(stored) : null),
        threshold: boundedNumber(stored.threshold, DEFAULT_GOOD_MOVE_THRESHOLD, 0, 50),
        depth: boundedNumber(stored.depth, DEFAULT_GOOD_MOVE_DEPTH, 12, 24),
        engineId: typeof stored.engineId === "string" ? stored.engineId : null,
    };
}

export function resolvePlayerAssistance(
    settings: GameAssistantSettingsValue,
    player1IsHuman: boolean,
    player2IsHuman: boolean,
): PlayerAssistanceBySlot {
    if (settings.legacy && settings.legacy.mode !== "none") {
        if (player1IsHuman !== player2IsHuman) {
            return {
                player1: player1IsHuman ? settings.legacy : { ...NO_PLAYER_ASSISTANCE },
                player2: player2IsHuman ? settings.legacy : { ...NO_PLAYER_ASSISTANCE },
            };
        }

        if (player1IsHuman && player2IsHuman) {
            return { player1: settings.legacy, player2: { ...NO_PLAYER_ASSISTANCE } };
        }

        return {
            player1: { ...NO_PLAYER_ASSISTANCE },
            player2: { ...NO_PLAYER_ASSISTANCE },
        };
    }

    if (player1IsHuman && player2IsHuman) {
        return settings.players;
    }

    if (player1IsHuman !== player2IsHuman) {
        return {
            player1: player1IsHuman ? settings.players.player1 : { ...NO_PLAYER_ASSISTANCE },
            player2: player2IsHuman ? settings.players.player2 : { ...NO_PLAYER_ASSISTANCE },
        };
    }

    return {
        player1: { ...NO_PLAYER_ASSISTANCE },
        player2: { ...NO_PLAYER_ASSISTANCE },
    };
}

export function updatePlayerAssistance(
    settings: GameAssistantSettingsValue,
    slot: PlayerSlot,
    assistance: PlayerAssistance,
    player1IsHuman: boolean,
    player2IsHuman: boolean,
): GameAssistantSettingsValue {
    const players = resolvePlayerAssistance(settings, player1IsHuman, player2IsHuman);
    return {
        ...settings,
        players: {
            ...players,
            [slot]: assistance,
        },
        legacy: null,
    };
}

export function mapPlayerAssistanceToColors(
    players: PlayerAssistanceBySlot,
    player1IsWhite: boolean,
): PlayerAssistanceByColor {
    return player1IsWhite
        ? { white: players.player1, black: players.player2 }
        : { white: players.player2, black: players.player1 };
}

export function assistanceForTurn(
    players: PlayerAssistanceByColor,
    turn: PlayerColor | null,
): PlayerAssistance {
    return turn ? players[turn] : NO_PLAYER_ASSISTANCE;
}

export function makeAssistancePositionKey(
    gameId: string | null,
    fen: string,
    moveCount: number,
): string {
    return `${gameId ?? ""}:${fen}:${moveCount}`;
}

export function resolveVisibleAssistance(
    result: AssistanceDisplayResult | null,
    positionKey: string,
    mode: GameAssistantMode,
    isActiveHumanTurn: boolean,
): VisibleAssistance {
    if (!result || result.positionKey !== positionKey || !isActiveHumanTurn || mode === "none") {
        return { goodMoves: [], brainHandPiece: null };
    }

    return {
        goodMoves: mode === "goodMoves" ? result.goodMoves : [],
        brainHandPiece: mode === "handBrain" ? result.brainHandPiece : null,
    };
}

export function hasPlayerAssistance(players: PlayerAssistanceBySlot): boolean {
    return players.player1.mode !== "none" || players.player2.mode !== "none";
}

export function resolveAssistancePlayerLabel(
    name: string | null | undefined,
    color: PlayerColor | null,
    number: 1 | 2,
): AssistancePlayerLabel {
    const trimmedName = name?.trim();
    if (trimmedName && trimmedName.toLowerCase() !== "player") {
        return { type: "name", name: trimmedName };
    }
    return color ? { type: "color", color } : { type: "neutral", number };
}
