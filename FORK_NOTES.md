# Lichess puzzles

The Local puzzle provider remains the default and keeps its database path in
`selectedPuzzleDbAtom`. Lichess is a separate source stored per board tab by
`puzzleSourceFamily`.

Integration points in `src/components/puzzles/Puzzles.tsx` (line numbers may
move after an upstream merge; search for the surrounding symbol):

- imports at lines 61-64 connect the source atom, controls, and
  `useLichessPuzzleSource`;
- `puzzleSourceFamily(id)` near line 76 selects the provider per board tab and
  changes the session-storage key without changing Local data;
- the effects near lines 90 and 105 guard database discovery and theme queries;
- `generatePuzzle` near line 158 delegates the Lichess branch to the hook;
- `changeCompletion` near line 216 delegates only Lichess submission;
- `PuzzleBoard` near line 324 receives the `lichess` sentinel only for the
  shared board, never for a Local command;
- the existing database `Select` near line 350 adds the Lichess entry and the
  settings panel near line 410 renders the dedicated controls;
- the rating card and the hint, analysis, and solution handlers near lines
  510 and 620-710 notify the hook while leaving Local behavior unchanged.

The state, request, and conversion logic belongs in
`src/components/lichessPuzzles/useLichessPuzzleSource.ts`; keep new provider
logic there rather than expanding the official component. To re-apply this
integration after an upstream synchronization, first restore the imports and
the source/session guards, then the two hook delegations, then the `Select`,
settings, rating, and help callbacks. Verify that `lichess` cannot reach
`getPuzzle`, `getPuzzleThemes`, `getThemesForPuzzle`, or
`deletePuzzleDatabase`.

During an upstream synchronization, preserve these guards. In particular, the
value `lichess` must never be passed to `getPuzzle`, `getPuzzleThemes`,
`getThemesForPuzzle`, `deletePuzzleDatabase`, or any other Local command.
