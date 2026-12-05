import { describe, expect, test } from "vitest";
import { normalizePuzzleSource } from "./puzzleSource";

describe("puzzle source", () => {
    test("defaults to local", () => expect(normalizePuzzleSource(undefined)).toBe("local"));
    test("accepts the Lichess value", () =>
        expect(normalizePuzzleSource("lichess")).toBe("lichess"));
    test("ignores invalid persisted values", () =>
        expect(normalizePuzzleSource("remote")).toBe("local"));
});
