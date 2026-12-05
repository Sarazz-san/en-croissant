import { describe, expect, it } from "vitest";
import {
    MAX_RECENT_LICHESS_PUZZLES,
    rememberLichessPuzzle,
    normalizeLichessColor,
    makeLichessAttemptKey,
    shouldRetryLichessPuzzle,
    shouldSubmitLichessAttempt,
} from "./useLichessPuzzleSource";

describe("Lichess puzzle attempt policy", () => {
    it("keeps helped attempts neutral", () => {
        expect(shouldSubmitLichessAttempt(true, "correct")).toBe(false);
        expect(shouldSubmitLichessAttempt(true, "incorrect")).toBe(false);
        expect(shouldSubmitLichessAttempt(false, "correct")).toBe(true);
        expect(shouldSubmitLichessAttempt(false, "incomplete")).toBe(false);
    });

    it("only persists the two colors supported by the API", () => {
        expect(normalizeLichessColor("white")).toBe("white");
        expect(normalizeLichessColor("black")).toBe("black");
        expect(normalizeLichessColor("green")).toBeNull();
        expect(normalizeLichessColor(null)).toBeNull();
    });

    it("separates helped state by source and attempt", () => {
        expect(makeLichessAttemptKey("lichess", 0, "p1")).not.toBe(
            makeLichessAttemptKey("lichess", 1, "p1"),
        );
        expect(makeLichessAttemptKey("lichess", 0, "p1")).not.toBe(
            makeLichessAttemptKey("local", 0, "p1"),
        );
    });

    it("retries recent puzzles at most four times then accepts one", () => {
        expect(shouldRetryLichessPuzzle(["abc"], "abc", 0)).toBe(true);
        expect(shouldRetryLichessPuzzle(["abc"], "abc", 3)).toBe(true);
        expect(shouldRetryLichessPuzzle(["abc"], "abc", 4)).toBe(false);
        expect(shouldRetryLichessPuzzle(["abc"], "def", 0)).toBe(false);
    });

    it("deduplicates and bounds the persistent recent list", () => {
        const recent = Array.from({ length: MAX_RECENT_LICHESS_PUZZLES }, (_, i) => String(i));
        const next = rememberLichessPuzzle(recent, "new");
        expect(next).toHaveLength(MAX_RECENT_LICHESS_PUZZLES);
        expect(next[0]).toBe("new");
        expect(next.filter((id) => id === "new")).toHaveLength(1);
    });
});
