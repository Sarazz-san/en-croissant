import { useLocalStorage, useSessionStorage } from "@mantine/hooks";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands } from "@/bindings";
import type { Completion, Puzzle } from "@/utils/puzzles";
import { unwrap } from "@/utils/unwrap";
import { findPuzzleAngle } from "./puzzleAngles";

type SetPuzzles = React.Dispatch<React.SetStateAction<Puzzle[]>>;

export const MAX_RECENT_LICHESS_PUZZLES = 300;

export function rememberLichessPuzzle(recent: string[], puzzleId: string): string[] {
    return [puzzleId, ...recent.filter((id) => id !== puzzleId)].slice(
        0,
        MAX_RECENT_LICHESS_PUZZLES,
    );
}

export function shouldRetryLichessPuzzle(
    recent: string[],
    puzzleId: string,
    attempt: number,
): boolean {
    return attempt < 4 && recent.includes(puzzleId);
}

export function shouldSubmitLichessAttempt(helped: boolean, completion: Completion): boolean {
    return !helped && (completion === "correct" || completion === "incorrect");
}

export function normalizeLichessColor(color: string | null): "white" | "black" | null {
    return color === "white" || color === "black" ? color : null;
}

export function makeLichessAttemptKey(
    source: "local" | "lichess",
    index: number,
    puzzleId: string,
): string {
    return `${source}:${index}:${puzzleId}`;
}

type UseLichessPuzzleSourceArgs = {
    id: string;
    source: "local" | "lichess";
    puzzles: Puzzle[];
    currentPuzzle: number;
    setPuzzles: SetPuzzles;
    setCurrentPuzzle: (value: number) => void;
    setPuzzle: (puzzle: { fen: string; moves: string[] }) => void;
    trackTime: boolean;
    setTimerStart: (value: number | null) => void;
};

export function useLichessPuzzleSource({
    id,
    source,
    puzzles,
    currentPuzzle,
    setPuzzles,
    setCurrentPuzzle,
    setPuzzle,
    trackTime,
    setTimerStart,
}: UseLichessPuzzleSourceArgs) {
    const [lichessIds, setLichessIds] = useSessionStorage<Record<number, string>>({
        key: `${id}-lichess-ids`,
        defaultValue: {},
    });
    const [helped, setHelped] = useSessionStorage<string[]>({
        key: `${id}-${source}-lichess-helped`,
        defaultValue: [],
    });
    const [submitted, setSubmitted] = useSessionStorage<number[]>({
        key: `${id}-lichess-submitted`,
        defaultValue: [],
    });
    const [account, setAccount] = useState("anonymous");
    const [recentByAccount, setRecentByAccount] = useLocalStorage<Record<string, string[]>>({
        key: "lichess-puzzle-recent",
        defaultValue: {},
    });
    const helpedRef = useRef(new Set(helped));
    const previousSourceRef = useRef(source);
    const [angle, setAngle] = useLocalStorage({ key: `${id}-lichess-angle`, defaultValue: "mix" });
    const [difficulty, setDifficulty] = useLocalStorage({
        key: `${id}-lichess-difficulty`,
        defaultValue: "normal",
    });
    const [color, setColor] = useLocalStorage<string | null>({
        key: `${id}-lichess-color`,
        defaultValue: null,
    });
    const [rating, setRating] = useState<number | null>(null);
    const selectedAngle = findPuzzleAngle(angle)?.value ?? "mix";
    const selectedDifficulty = ["easiest", "easier", "normal", "harder", "hardest"].includes(
        difficulty,
    )
        ? difficulty
        : "normal";
    const selectedColor = normalizeLichessColor(color);

    const attemptKey = useCallback(
        (puzzleId: number, index: number) =>
            makeLichessAttemptKey(source, index, lichessIds[puzzleId] ?? String(puzzleId)),
        [lichessIds, source],
    );

    useEffect(() => {
        if (previousSourceRef.current !== source) {
            helpedRef.current.clear();
            setHelped([]);
            previousSourceRef.current = source;
        }
    }, [setHelped, source]);

    useEffect(() => {
        void commands.getAccountStatus().then((response) => {
            if (response.status === "ok" && response.data.username)
                setAccount(response.data.username);
        });
    }, []);

    useEffect(() => {
        if (account === "anonymous") return;
        helpedRef.current.clear();
        setHelped([]);
    }, [account, setHelped]);

    const remember = useCallback(
        (puzzleId: string) => {
            setRecentByAccount((all) => {
                const recent = all[account] ?? [];
                return { ...all, [account]: rememberLichessPuzzle(recent, puzzleId) };
            });
        },
        [account, setRecentByAccount],
    );

    const generate = useCallback(async () => {
        const current = puzzles[currentPuzzle];
        if (
            current?.completion === "incomplete" &&
            !helpedRef.current.has(attemptKey(current.id, currentPuzzle))
        ) {
            remember(String(lichessIds[current.id] ?? current.id));
        }
        const recent = recentByAccount[account] ?? [];
        let puzzle;
        for (let attempt = 0; attempt < 5; attempt += 1) {
            const response = await commands.getNextPuzzle(
                selectedAngle,
                selectedDifficulty,
                selectedColor,
            );
            const candidate = unwrap(response);
            puzzle = candidate;
            if (!shouldRetryLichessPuzzle(recent, candidate.id, attempt)) break;
        }
        if (!puzzle) return;
        const newPuzzle: Puzzle = {
            id: puzzle.local_id,
            fen: puzzle.fen,
            moves: puzzle.moves,
            rating: puzzle.rating,
            rating_deviation: 0,
            popularity: 0,
            nb_plays: 0,
            completion: "incomplete",
            themes: puzzle.themes,
        };
        setLichessIds((ids) => ({ ...ids, [puzzle.local_id]: puzzle.id }));
        setPuzzles((current) => [...current, newPuzzle]);
        setCurrentPuzzle(puzzles.length);
        setPuzzle(newPuzzle);
        if (trackTime) setTimerStart(Date.now());
    }, [
        account,
        attemptKey,
        currentPuzzle,
        lichessIds,
        puzzles,
        recentByAccount,
        remember,
        selectedAngle,
        selectedColor,
        selectedDifficulty,
        setCurrentPuzzle,
        setPuzzles,
        setPuzzle,
        setLichessIds,
        setTimerStart,
        trackTime,
    ]);

    const submit = useCallback(
        async (puzzle: Puzzle | undefined, index: number, completion: Completion) => {
            if (
                !puzzle?.id ||
                submitted.includes(puzzle.id) ||
                !shouldSubmitLichessAttempt(
                    helpedRef.current.has(attemptKey(puzzle.id, index)),
                    completion,
                )
            )
                return;
            const response = await commands.submitPuzzleResult(
                lichessIds[puzzle.id] ?? "",
                completion === "correct",
            );
            if (response.status === "ok") {
                setSubmitted((ids) => [...ids, puzzle.id]);
                setRating(response.data.rating);
            }
        },
        [attemptKey, lichessIds, setSubmitted, submitted],
    );

    const markHelped = useCallback(() => {
        const puzzle = puzzles[currentPuzzle];
        if (puzzle) {
            helpedRef.current.add(attemptKey(puzzle.id, currentPuzzle));
            remember(String(lichessIds[puzzle.id] ?? puzzle.id));
            const key = attemptKey(puzzle.id, currentPuzzle);
            setHelped((ids) => (ids.includes(key) ? ids : [...ids, key]));
        }
    }, [attemptKey, currentPuzzle, lichessIds, puzzles, remember, setHelped]);

    const isHelped = useCallback(
        (puzzleId: number | undefined, index: number) =>
            puzzleId !== undefined && helpedRef.current.has(attemptKey(puzzleId, index)),
        [attemptKey],
    );

    const resetHelpedState = useCallback(() => {
        helpedRef.current.clear();
        setHelped([]);
    }, [setHelped]);

    return {
        angle: selectedAngle,
        difficulty: selectedDifficulty,
        color: selectedColor,
        rating,
        generate,
        submit,
        markHelped,
        isHelped,
        resetHelpedState,
        helpedIds: helped,
        setAngle,
        setDifficulty,
        setColor,
    };
}
