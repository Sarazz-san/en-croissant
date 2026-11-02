export type PuzzleThemeMatch = "any" | "all";
export type PuzzleColor = "both" | "white" | "black";
export type PuzzleLength = "any" | "short" | "medium" | "long";

type PuzzleSelectionInput = {
    selectedThemes: string[] | null;
    legacyTheme: string | null;
    availableThemes: string[];
    themeMatch: PuzzleThemeMatch;
    minPopularity: number;
    solutionLength: PuzzleLength;
    shortMaxPlies: number;
    mediumMaxPlies: number;
    color: PuzzleColor;
};

export function selectedPuzzleThemes(
    selectedThemes: string[] | null,
    legacyTheme: string | null,
    availableThemes: string[],
): string[] {
    if (selectedThemes !== null) {
        return [...new Set(selectedThemes.filter((theme) => availableThemes.includes(theme)))];
    }
    return legacyTheme && availableThemes.includes(legacyTheme) ? [legacyTheme] : [];
}

export function createPuzzleSelection(input: PuzzleSelectionInput) {
    return {
        themes: selectedPuzzleThemes(
            input.selectedThemes,
            input.legacyTheme,
            input.availableThemes,
        ),
        matchAllThemes: input.themeMatch === "all",
        minPopularity: input.minPopularity,
        solutionLength: input.solutionLength === "any" ? null : input.solutionLength,
        shortMaxPlies: input.shortMaxPlies,
        mediumMaxPlies: input.mediumMaxPlies,
        color: input.color,
    };
}
