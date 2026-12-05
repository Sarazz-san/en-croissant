# Lichess puzzles

The Local puzzle provider remains the default and keeps its database path in
`selectedPuzzleDbAtom`. Lichess is a separate source stored per board tab by
`puzzleSourceFamily`.

Integration points in `src/components/puzzles/Puzzles.tsx`:

- source selection is added to the existing database `Select`;
- database discovery and theme queries run only for the Local source;
- `generatePuzzle` calls the Lichess command before the local database path;
- `changeCompletion` submits only clean Lichess attempts;
- the existing `PuzzleBoard`, hint, solution, history and navigation remain shared;
- Lichess connection controls are rendered from `src/components/lichessPuzzles/`.

During an upstream synchronization, preserve these guards. In particular, the
value `lichess` must never be passed to `getPuzzle`, `getPuzzleThemes`,
`getThemesForPuzzle`, `deletePuzzleDatabase`, or any other Local command.
