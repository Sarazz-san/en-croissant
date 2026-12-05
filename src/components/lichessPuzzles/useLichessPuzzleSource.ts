import { useSessionStorage } from "@mantine/hooks";
import { useCallback, useState } from "react";
import { commands } from "@/bindings";
import type { Completion, Puzzle } from "@/utils/puzzles";
import { unwrap } from "@/utils/unwrap";

type SetPuzzles = React.Dispatch<React.SetStateAction<Puzzle[]>>;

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
  const [angle, setAngle] = useState("mix");
  const [difficulty, setDifficulty] = useState("normal");
  const [rating, setRating] = useState<number | null>(null);

  const generate = useCallback(async () => {
    const response = await commands.getNextPuzzle(angle, difficulty);
    const puzzle = unwrap(response);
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
  }, [angle, difficulty, puzzles.length, setCurrentPuzzle, setPuzzles, setPuzzle, setLichessIds, setTimerStart, trackTime]);

  const submit = useCallback(
    async (puzzle: Puzzle | undefined, completion: Completion) => {
      if (!puzzle?.id || helped.includes(puzzle.id) || submitted.includes(puzzle.id)) return;
      const response = await commands.submitPuzzleResult(
        lichessIds[puzzle.id] ?? "",
        completion === "correct",
      );
      if (response.status === "ok") {
        setSubmitted((ids) => [...ids, puzzle.id]);
        setRating(response.data.rating);
      }
    },
    [helped, lichessIds, setSubmitted, submitted],
  );

  const markHelped = useCallback(() => {
    const puzzle = puzzles[currentPuzzle];
    if (puzzle) setHelped((ids) => (ids.includes(puzzle.id) ? ids : [...ids, puzzle.id]));
  }, [currentPuzzle, puzzles, setHelped]);

  return {
    angle,
    difficulty,
    rating,
    generate,
    submit,
    markHelped,
    setAngle,
    setDifficulty,
  };
}
