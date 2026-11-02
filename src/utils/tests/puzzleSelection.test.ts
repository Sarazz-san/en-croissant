import { expect, test } from "vitest";
import { createPuzzleSelection, selectedPuzzleThemes } from "../puzzleSelection";

test("keeps a legacy single-theme preference working when the multi-theme setting is absent", () => {
    expect(selectedPuzzleThemes(null, "fork", ["fork", "pin"])).toEqual(["fork"]);
    expect(selectedPuzzleThemes(null, "missing", ["fork", "pin"])).toEqual([]);
});

test("uses the multi-theme setting, including an explicit empty selection", () => {
    expect(
        selectedPuzzleThemes(["fork", "missing", "pin", "fork"], "fork", ["fork", "pin"]),
    ).toEqual(["fork", "pin"]);
    expect(selectedPuzzleThemes([], "fork", ["fork", "pin"])).toEqual([]);
});

test("maps the UI puzzle filters to the backend selection request", () => {
    expect(
        createPuzzleSelection({
            selectedThemes: ["fork", "pin"],
            legacyTheme: null,
            availableThemes: ["fork", "pin"],
            themeMatch: "all",
            minPopularity: 70,
            solutionLength: "medium",
            shortMaxPlies: 4,
            mediumMaxPlies: 9,
            color: "black",
        }),
    ).toEqual({
        themes: ["fork", "pin"],
        matchAllThemes: true,
        minPopularity: 70,
        solutionLength: "medium",
        shortMaxPlies: 4,
        mediumMaxPlies: 9,
        color: "black",
    });
});
