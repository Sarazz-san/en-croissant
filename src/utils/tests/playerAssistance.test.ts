import { expect, test } from "vitest";
import {
    DEFAULT_GAME_ASSISTANT_SETTINGS,
    assistanceForTurn,
    hasPlayerAssistance,
    mapPlayerAssistanceToColors,
    normalizeGameAssistantSettings,
    resolveAssistancePlayerLabel,
    resolvePlayerAssistance,
    updatePlayerAssistance,
    type GameAssistantMode,
    type PlayerAssistance,
} from "../playerAssistance";

const modes: GameAssistantMode[] = ["none", "goodMoves", "handBrain"];
const triggers = ["automatic", "onDemand"] as const;

function assistance(
    mode: GameAssistantMode,
    trigger: PlayerAssistance["trigger"],
): PlayerAssistance {
    return { mode, trigger };
}

test("supports every independent assistance-mode combination for two players", () => {
    for (const player1Mode of modes) {
        for (const player2Mode of modes) {
            for (const player1Trigger of triggers) {
                for (const player2Trigger of triggers) {
                    const configured = {
                        ...DEFAULT_GAME_ASSISTANT_SETTINGS,
                        players: {
                            player1: assistance(player1Mode, player1Trigger),
                            player2: assistance(player2Mode, player2Trigger),
                        },
                    };
                    for (const player1IsWhite of [true, false]) {
                        const byColor = mapPlayerAssistanceToColors(
                            configured.players,
                            player1IsWhite,
                        );
                        const player1Color = player1IsWhite ? "white" : "black";
                        const player2Color = player1IsWhite ? "black" : "white";

                        expect(assistanceForTurn(byColor, player1Color)).toEqual(
                            configured.players.player1,
                        );
                        expect(assistanceForTurn(byColor, player2Color)).toEqual(
                            configured.players.player2,
                        );
                    }
                    expect(hasPlayerAssistance(configured.players)).toBe(
                        player1Mode !== "none" || player2Mode !== "none",
                    );
                }
            }
        }
    }
});

test.each([
    ["player1", true, false],
    ["player2", false, true],
] as const)(
    "keeps assistance assigned to the human player (%s) in human-versus-engine games",
    (humanSlot, player1IsHuman, player2IsHuman) => {
        const settings = normalizeGameAssistantSettings({
            players: {
                player1: assistance("goodMoves", "onDemand"),
                player2: assistance("handBrain", "automatic"),
            },
        });

        expect(resolvePlayerAssistance(settings, player1IsHuman, player2IsHuman)).toEqual({
            player1:
                humanSlot === "player1"
                    ? assistance("goodMoves", "onDemand")
                    : assistance("none", "automatic"),
            player2:
                humanSlot === "player2"
                    ? assistance("handBrain", "automatic")
                    : assistance("none", "automatic"),
        });
    },
);

test.each([
    ["player1", true, false],
    ["player2", false, true],
] as const)(
    "maps legacy assistance to the sole human (%s) in human-versus-engine games",
    (humanSlot, player1IsHuman, player2IsHuman) => {
        const settings = normalizeGameAssistantSettings({
            mode: "handBrain",
            trigger: "onDemand",
            threshold: 18,
            depth: 16,
            engineId: "helper",
        });

        expect(resolvePlayerAssistance(settings, player1IsHuman, player2IsHuman)).toEqual({
            player1:
                humanSlot === "player1"
                    ? assistance("handBrain", "onDemand")
                    : assistance("none", "automatic"),
            player2:
                humanSlot === "player2"
                    ? assistance("handBrain", "onDemand")
                    : assistance("none", "automatic"),
        });
    },
);

test("normalizes the new per-player format and keeps shared settings", () => {
    expect(
        normalizeGameAssistantSettings({
            players: {
                player1: { mode: "goodMoves", trigger: "automatic" },
                player2: { mode: "handBrain", trigger: "onDemand" },
            },
            legacy: null,
            threshold: 21,
            depth: 19,
            engineId: "helper",
        }),
    ).toEqual({
        players: {
            player1: assistance("goodMoves", "automatic"),
            player2: assistance("handBrain", "onDemand"),
        },
        legacy: null,
        threshold: 21,
        depth: 19,
        engineId: "helper",
    });
});

test("defaults safely when stored assistance data is missing or invalid", () => {
    expect(normalizeGameAssistantSettings(null)).toEqual(DEFAULT_GAME_ASSISTANT_SETTINGS);
    expect(
        normalizeGameAssistantSettings({
            players: { player1: { mode: "unknown", trigger: "later" } },
            threshold: Number.NaN,
            depth: 100,
            engineId: 2,
        }),
    ).toEqual({
        ...DEFAULT_GAME_ASSISTANT_SETTINGS,
        players: {
            player1: assistance("none", "automatic"),
            player2: assistance("none", "automatic"),
        },
        depth: 24,
    });
});

test("editing a migrated player's setting persists the migration for the other player", () => {
    const legacy = normalizeGameAssistantSettings({
        mode: "goodMoves",
        trigger: "automatic",
    });
    const updated = updatePlayerAssistance(
        legacy,
        "player2",
        assistance("handBrain", "onDemand"),
        false,
        true,
    );

    expect(updated.legacy).toBeNull();
    expect(updated.players).toEqual({
        player1: assistance("none", "automatic"),
        player2: assistance("handBrain", "onDemand"),
    });
});

test("disables legacy assistance when both opponents are engines", () => {
    const legacy = normalizeGameAssistantSettings({
        mode: "goodMoves",
        trigger: "onDemand",
    });

    expect(resolvePlayerAssistance(legacy, false, false)).toEqual({
        player1: assistance("none", "automatic"),
        player2: assistance("none", "automatic"),
    });
});

test("never enables assistance for an engine in engine-versus-engine games", () => {
    const settings = normalizeGameAssistantSettings({
        players: {
            player1: { mode: "goodMoves", trigger: "automatic" },
            player2: { mode: "handBrain", trigger: "onDemand" },
        },
    });

    expect(resolvePlayerAssistance(settings, false, false)).toEqual({
        player1: assistance("none", "automatic"),
        player2: assistance("none", "automatic"),
    });
});

test("returns no assistance for a missing turn color", () => {
    expect(
        assistanceForTurn(
            mapPlayerAssistanceToColors(DEFAULT_GAME_ASSISTANT_SETTINGS.players, true),
            null,
        ),
    ).toEqual(assistance("none", "automatic"));
});

test.each([
    ["white", null, "white", 1, { type: "color", color: "white" }],
    ["black", null, "black", 2, { type: "color", color: "black" }],
    ["random", null, null, 2, { type: "neutral", number: 2 }],
    ["random", "  Ada  ", null, 1, { type: "name", name: "Ada" }],
    ["black", "  Ada  ", "white", 2, { type: "name", name: "Ada" }],
] as const)(
    "resolves the setup label for %s color and name %s",
    (_color, name, actualColor, number, expected) => {
        expect(resolveAssistancePlayerLabel(name, actualColor, number)).toEqual(expected);
    },
);

test("uses a color label instead of the default generic player name", () => {
    expect(resolveAssistancePlayerLabel("Player", "white", 1)).toEqual({
        type: "color",
        color: "white",
    });
});
