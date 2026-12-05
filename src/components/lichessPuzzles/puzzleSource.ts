import { atomFamily, atomWithStorage } from "jotai/utils";

export type PuzzleSource = "local" | "lichess";

export function normalizePuzzleSource(value: unknown): PuzzleSource {
    return value === "lichess" ? "lichess" : "local";
}

const sourceStorage = {
    getItem(key: string, initialValue: PuzzleSource) {
        if (typeof localStorage === "undefined") return initialValue;
        return normalizePuzzleSource(localStorage.getItem(key)?.replaceAll('"', ""));
    },
    setItem(key: string, value: PuzzleSource) {
        localStorage.setItem(key, JSON.stringify(value));
    },
    removeItem(key: string) {
        localStorage.removeItem(key);
    },
};

export const puzzleSourceFamily = atomFamily((tabId: string) =>
    atomWithStorage<PuzzleSource>(`puzzle-source-${tabId}`, "local", sourceStorage),
);

export const isLichessSource = (source: PuzzleSource) => source === "lichess";
