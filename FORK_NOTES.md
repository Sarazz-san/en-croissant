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

Angle data is static in `src/components/lichessPuzzles/puzzleAngles.ts`. Theme
keys and English labels were checked against Lichess's public
`translation/source/puzzleTheme.xml`; opening families and variants use the
public `lichess-org/chess-openings` CC0 data convention (`Name_With_Underscores`).
Refresh this file only from those public sources, retain the API key exactly,
add a test fixture when a new response contains a new theme, and run the
duplicate/key tests. The API specification confirms that `angle` is an
arbitrary theme/opening string, `difficulty` has five values, and `color` is
optional with only `white` or `black`; the Rust client URL-encodes the angle.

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

## Méthode Lichess

La méthode observée dans l'application mobile officielle (`lib/src/model/puzzle/
puzzle_batch_storage.dart`, `puzzle_queue_filler.dart`, `puzzle_repository.dart`,
`puzzle_preferences.dart`) est une réserve SQLite par compte et par angle. Le
serveur plafonne chaque lot à 50 puzzles ; l'application remplit séquentiellement
jusqu'au réglage utilisateur `nbOfflinePuzzles`, avec une pause de 200 ms entre
les requêtes. Le code mobile ne documente pas un seuil séparé : il remplit au
besoin et s'arrête si la réserve ne grandit plus ou si le réseau échoue.

Le changement d'angle utilise une nouvelle clé de lot ; les lots existants sont
conservés. Les solutions sont stockées dans le même lot que les puzzles non
résolus, puis envoyées par `solveBatch` avec `solutions`, `nb`, `angle` et
`difficulty`. Le code lu ne permet pas de conclure que chaque résultat est
envoyé immédiatement ; le remplissage est séparé et le stockage local persiste
les résultats. Les cas hors ligne et la calibration après évolution du rating
sont traités par la file locale et des tickets mobiles, mais les détails de
tous les cas serveur ne sont pas vérifiables sans exécuter l'application mobile.

Notre adaptation utilise une réserve cible de 200, un seuil de 50, un plafond
de 1000 et des lots de 50. Elle ajoute une base SQLite par compte sous
`app_data_dir/lichess-puzzles/`, les tables `metadata`, `reserve`, `outbox` et
`seen`, et ne stocke aucun jeton. Les écritures de résultat sont transactionnelles,
les résultats propres sont envoyés par lots de 50, les aides/abandons vont dans
`seen`, et les 300 identifiants historiques précédents sont importés sans perte.
Une base illisible est renommée `.corrupt-<date>` avant reconstruction.
