import { describe, expect, it } from "vitest";
import { rankThemes, readableTheme } from "./LichessPuzzleDashboard";

const dashboard = {
    days: 30,
    global: { first_wins: 8, nb: 12, performance: 1500, puzzle_rating_avg: 1500, replay_wins: 0 },
    themes: {
        fork: {
            theme: "Fork",
            results: {
                first_wins: 1,
                nb: 5,
                performance: 1200,
                puzzle_rating_avg: 1300,
                replay_wins: 0,
            },
        },
        discoveredAttack: {
            theme: "Discovered attack",
            results: {
                first_wins: 4,
                nb: 4,
                performance: 900,
                puzzle_rating_avg: 1000,
                replay_wins: 0,
            },
        },
        mate: {
            theme: "Checkmate",
            results: {
                first_wins: 8,
                nb: 8,
                performance: 1800,
                puzzle_rating_avg: 1800,
                replay_wins: 0,
            },
        },
    },
} as const;

describe("Lichess puzzle dashboard", () => {
    it("formats unknown theme keys readably", () => {
        expect(readableTheme("discoveredAttack")).toBe("Discovered Attack");
    });

    it("sorts themes from weakest to strongest and preserves raw keys", () => {
        const rows = rankThemes(dashboard, (_key, fallback) => fallback);
        expect(rows.map((row) => row.key)).toEqual(["discoveredAttack", "fork", "mate"]);
        expect(rows[0].performance).toBe(900);
    });

    it("uses the supplied translation before the fallback", () => {
        const rows = rankThemes(dashboard, (key, fallback) =>
            key === "LichessPuzzle.theme.fork" ? "Fourchette" : fallback,
        );
        expect(rows.find((row) => row.key === "fork")?.label).toBe("Fourchette");
    });
});
