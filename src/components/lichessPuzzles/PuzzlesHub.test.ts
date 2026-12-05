import { beforeEach, describe, expect, it } from "vitest";
import {
    getPuzzleSourceStorageKey,
    normalizePuzzleSource,
    puzzleSourceFamily,
} from "./puzzleSource";

describe("PuzzlesHub source", () => {
    beforeEach(() => localStorage.clear());

    it("defaults to Local and ignores an invalid persisted value", () => {
        expect(normalizePuzzleSource(null)).toBe("local");
        expect(normalizePuzzleSource("unknown")).toBe("local");
        expect(normalizePuzzleSource('"unknown"')).toBe("local");
        expect(normalizePuzzleSource('"lichess"')).toBe("lichess");
    });

    it("uses a separate persisted key for every puzzle tab", () => {
        expect(getPuzzleSourceStorageKey("tab-a")).toBe("puzzle-source-tab-a");
        expect(getPuzzleSourceStorageKey("tab-b")).not.toBe(getPuzzleSourceStorageKey("tab-a"));
        expect(puzzleSourceFamily("tab-a")).not.toBe(puzzleSourceFamily("tab-b"));
    });

    it("keeps the selected source in the per-tab storage key", () => {
        localStorage.setItem(getPuzzleSourceStorageKey("tab-a"), JSON.stringify("lichess"));
        expect(normalizePuzzleSource(JSON.parse(localStorage.getItem("puzzle-source-tab-a")!))).toBe(
            "lichess",
        );
        expect(localStorage.getItem(getPuzzleSourceStorageKey("tab-b"))).toBeNull();
    });
});
