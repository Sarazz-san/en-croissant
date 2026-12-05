import { describe, expect, it } from "vitest";
import daily from "../../../src-tauri/src/lichess_puzzles/fixtures/puzzle-daily.json";
import jUqpZ from "../../../src-tauri/src/lichess_puzzles/fixtures/puzzle-jUqpZ.json";
import enUS from "../../translation/en-US.json";
import frFR from "../../translation/fr-FR.json";
import { lichessPuzzleAngles, puzzleOpenings, puzzleThemes, findPuzzleAngle } from "./puzzleAngles";

describe("Lichess puzzle angles", () => {
    it("contains unique API values and valid theme keys", () => {
        const values = lichessPuzzleAngles.map((angle) => angle.value);
        expect(new Set(values).size).toBe(values.length);
        expect(puzzleThemes.every((angle) => /^[A-Za-z][A-Za-z0-9]*$/.test(angle.value))).toBe(
            true,
        );
    });

    it("covers themes present in the real response fixtures", () => {
        const themes = new Set(puzzleThemes.map((angle) => angle.value));
        for (const value of [...daily.puzzle.themes, ...jUqpZ.puzzle.themes]) {
            expect(themes.has(value)).toBe(true);
        }
    });

    it("uses the exact opening angle form and finds rare variations", () => {
        expect(findPuzzleAngle("Sicilian_Defense_Najdorf_Variation")?.category).toBe("openings");
        expect(puzzleOpenings.every((angle) => /^\S+$/.test(angle.value))).toBe(true);
    });

    it("has translated labels for every control value", () => {
        const keys = [
            "recommended",
            "phases",
            "motifs",
            "advantage",
            "mate",
            "special",
            "goals",
            "length",
            "origin",
            "openings",
        ];
        const difficultyKeys = ["Easiest", "Easier", "Normal", "Harder", "Hardest"];
        const textKeys = [
            "Angle.Mix",
            "Angle.HealthyMix",
            "Angle.Opening",
            "Color",
            "ColorBoth",
            "ColorWhite",
            "ColorBlack",
            "ConnectedAs",
            "ConnectionRequired",
            "PermissionExplanation",
            "Statistics",
            "Login",
            "Logout",
            "Cancel",
            "Helped",
        ];
        for (const language of [enUS, frFR]) {
            const translations = language.translation as Record<string, string>;
            for (const key of keys) {
                expect(translations[`Puzzle.Lichess.AngleCategory.${key}`]).toBeTruthy();
            }
            for (const key of difficultyKeys) {
                expect(translations[`Puzzle.Lichess.Difficulty.${key}`]).toBeTruthy();
            }
            for (const key of textKeys) expect(translations[`Puzzle.Lichess.${key}`]).toBeTruthy();
        }
    });
});
