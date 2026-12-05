import { useLocalStorage, useSessionStorage } from "@mantine/hooks";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands } from "@/bindings";
import type { Completion, Puzzle } from "@/utils/puzzles";
import { unwrap } from "@/utils/unwrap";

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

type UseLichessPuzzleSourceArgs = {
  id: string;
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
  const [helped, setHelped] = useSessionStorage<number[]>({
    key: `${id}-lichess-helped`,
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
  const [angle, setAngle] = useState("mix");
  const [difficulty, setDifficulty] = useState("normal");
  const [rating, setRating] = useState<number | null>(null);

  useEffect(() => {
    void commands.getAccountStatus().then((response) => {
      if (response.status === "ok" && response.data.username) setAccount(response.data.username);
    });
  }, []);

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
    if (current?.completion === "incomplete" && !helpedRef.current.has(current.id)) {
      remember(String(lichessIds[current.id] ?? current.id));
    }
    const recent = recentByAccount[account] ?? [];
    let puzzle;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await commands.getNextPuzzle(angle, difficulty);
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
  }, [account, angle, currentPuzzle, difficulty, lichessIds, puzzles, recentByAccount, remember, setCurrentPuzzle, setPuzzles, setPuzzle, setLichessIds, setTimerStart, trackTime]);

  const submit = useCallback(
    async (puzzle: Puzzle | undefined, completion: Completion) => {
      if (
        !puzzle?.id ||
        submitted.includes(puzzle.id) ||
        !shouldSubmitLichessAttempt(helpedRef.current.has(puzzle.id), completion)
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
    [lichessIds, setSubmitted, submitted],
  );

  const markHelped = useCallback(() => {
    const puzzle = puzzles[currentPuzzle];
    if (puzzle) {
      helpedRef.current.add(puzzle.id);
      remember(String(lichessIds[puzzle.id] ?? puzzle.id));
      setHelped((ids) => (ids.includes(puzzle.id) ? ids : [...ids, puzzle.id]));
    }
  }, [currentPuzzle, lichessIds, puzzles, remember, setHelped]);

  return {
    angle,
    difficulty,
    rating,
    generate,
    submit,
    markHelped,
    isHelped: (puzzleId: number | undefined) =>
      puzzleId !== undefined && helpedRef.current.has(puzzleId),
    helpedIds: helped,
    setAngle,
    setDifficulty,
  };
}
