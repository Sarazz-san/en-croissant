export type PuzzlePlaybackDelay = (signal: AbortSignal) => Promise<void>;

function waitForDelay(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal.aborted) {
            resolve();
            return;
        }

        const timeout = setTimeout(finish, 500);
        function finish() {
            clearTimeout(timeout);
            signal.removeEventListener("abort", finish);
            resolve();
        }
        signal.addEventListener("abort", finish, { once: true });
    });
}

export async function playPuzzleSolution(
    moves: string[],
    signal: AbortSignal,
    playMove: (move: string) => void,
    wait: PuzzlePlaybackDelay = waitForDelay,
): Promise<void> {
    for (let index = 0; index < moves.length; index++) {
        if (signal.aborted) return;
        playMove(moves[index]);
        if (index < moves.length - 1) {
            await wait(signal);
        }
    }
}
