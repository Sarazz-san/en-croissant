import { expect, test } from "vitest";
import { playPuzzleSolution } from "../puzzlePlayback";

test("stops automatic solution playback when its abort signal is triggered", async () => {
    const controller = new AbortController();
    const played: string[] = [];

    await playPuzzleSolution(
        ["e2e4", "e7e5", "g1f3"],
        controller.signal,
        (move) => played.push(move),
        async () => controller.abort(),
    );

    expect(played).toEqual(["e2e4"]);
});
