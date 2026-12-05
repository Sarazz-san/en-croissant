import { atomFamily, atomWithStorage } from "jotai/utils";
import type { SyncStorage } from "jotai/vanilla/utils/atomWithStorage";

export type PuzzleSource = "local" | "lichess";

export function normalizePuzzleSource(value: unknown): PuzzleSource {
    if (typeof value === "string") {
        const parsed = value.replace(/^"|"$/g, "");
        if (parsed === "lichess") return "lichess";
    }
    return "local";
}

const puzzleSourceStorage: SyncStorage<PuzzleSource> = {
    getItem(key, initialValue) {
        return normalizePuzzleSource(localStorage.getItem(key)) || initialValue;
    },
    setItem(key, value) {
        localStorage.setItem(key, JSON.stringify(value));
    },
    removeItem(key) {
        localStorage.removeItem(key);
    },
};

export const puzzleSourceFamily = atomFamily((tabId: string) =>
    atomWithStorage<PuzzleSource>(`puzzle-source-${tabId}`, "local", puzzleSourceStorage),
);

export function getPuzzleSourceStorageKey(tabId: string): string {
    return `puzzle-source-${tabId}`;
}
