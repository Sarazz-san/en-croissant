import {
  Accordion,
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Divider,
  Group,
  MultiSelect,
  NumberInput,
  Paper,
  Portal,
  RangeSlider,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Tooltip,
  Menu,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import {
  IconAlertTriangle,
  IconFlame,
  IconPlus,
  IconSettings,
  IconTrash,
  IconX,
  IconZoomCheck,
} from "@tabler/icons-react";
import { isNormal, makeSquare, makeUci, parseUci } from "chessops";
import { parseFen } from "chessops/fen";
import { useAtom, useSetAtom } from "jotai";
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import {
  commands,
  events,
  type PuzzleConversionSummary,
  type PuzzleDatabaseInfo,
} from "@/bindings";
import {
  activeTabAtom,
  currentPuzzleAtom,
  currentPuzzleTimerAtom,
  hidePuzzleRatingAtom,
  jumpToNextPuzzleAtom,
  progressivePuzzlesAtom,
  puzzleRatingRangeAtom,
  puzzleThemeAtom,
  puzzleThemesAtom,
  puzzleThemeMatchAtom,
  puzzleMinPopularityAtom,
  puzzleSolutionLengthAtom,
  puzzleColorAtom,
  selectedPuzzleDbAtom,
  tabsAtom,
  trackPuzzleTimeAtom,
} from "@/state/atoms";
import { positionFromFen } from "@/utils/chessops";
import { formatBytes, formatNumber, formatThemeLabel, formatTime } from "@/utils/format";
import { currentSessionIndex, solverColorFromFen, toSessionPuzzle } from "@/utils/puzzleHistory";
import { playPuzzleSolution } from "@/utils/puzzlePlayback";
import { createPuzzleSelection, selectedPuzzleThemes } from "@/utils/puzzleSelection";
import { type Completion, getPuzzleDatabases, type Puzzle } from "@/utils/puzzles";
import { createTab } from "@/utils/tabs";
import { defaultTree } from "@/utils/treeReducer";
import { unwrap } from "@/utils/unwrap";
import ChallengeHistory from "../common/ChallengeHistory";
import ConfirmModal from "../common/ConfirmModal";
import GameNotation from "../common/GameNotation";
import MoveControls from "../common/MoveControls";
import { TreeStateContext } from "../common/TreeStateContext";
import AddPuzzle from "./AddPuzzle";
import PuzzleBoard from "./PuzzleBoard";

function Puzzles() {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const setFen = useStore(store, (s) => s.setFen);
  const goToStart = useStore(store, (s) => s.goToStart);
  const reset = useStore(store, (s) => s.reset);
  const makeMove = useStore(store, (s) => s.makeMove);
  const setShapes = useStore(store, (s) => s.setShapes);
  const currentMove = useStore(store, (s) => s.currentNode().move);
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [sessionReady, setSessionReady] = useState(false);
  const [currentPuzzle, setCurrentPuzzle] = useAtom(currentPuzzleAtom);
  const loadingPuzzleIds = useRef(new Set<string>());
  const [sessionWarning, setSessionWarning] = useState<string | null>(null);
  const [exhaustedFilterKey, setExhaustedFilterKey] = useState<string | null>(null);
  const [lengthRanges, setLengthRanges] = useState({ shortMaxPlies: 4, mediumMaxPlies: 8 });
  const [seenCounts, setSeenCounts] = useState({ solved: 0, failed: 0, abandoned: 0 });

  const [puzzleDbs, setPuzzleDbs] = useState<PuzzleDatabaseInfo[]>([]);
  const [puzzleDbErrors, setPuzzleDbErrors] = useState<{ title: string; message: string }[]>([]);
  const [databaseScanError, setDatabaseScanError] = useState<string | null>(null);
  const [selectedDb, setSelectedDb] = useAtom(selectedPuzzleDbAtom);

  const [settingsOpened, setSettingsOpened] = useState(false);
  const [resetHistoryOpened, setResetHistoryOpened] = useState(false);

  async function onLegacyDatabaseConverted(summary: PuzzleConversionSummary) {
    const refreshed = await getPuzzleDatabases();
    setPuzzleDbs(refreshed.databases);
    setPuzzleDbErrors(refreshed.errors);
    setSelectedDb(summary.targetPath);
    notifications.show({
      message: t("Puzzle.ConversionCompleted", {
        count: Number(summary.puzzleCount),
        path: summary.targetPath,
      }),
    });
  }

  useEffect(() => {
    commands.loadPuzzleSession().then((result) => {
      if (result.status === "error") {
        setSessionWarning(result.error);
        setSessionReady(true);
        return;
      }
      setSessionWarning(result.data.warning);
      setSeenCounts({
        solved: result.data.entries.filter((entry) => entry.completion === "solved").length,
        failed: result.data.entries.filter((entry) => entry.completion === "failed").length,
        abandoned: result.data.entries.filter((entry) => entry.completion === "abandoned").length,
      });
      setPuzzles(result.data.entries.map(toSessionPuzzle));
      const currentIndex = currentSessionIndex(result.data.entries, result.data.currentPosition);
      setCurrentPuzzle(Math.max(0, currentIndex));
      setSessionReady(true);
    });
  }, [setCurrentPuzzle]);

  useEffect(() => {
    if (!sessionReady) return;
    getPuzzleDatabases()
      .then(({ databases, errors }) => {
        setPuzzleDbs(databases);
        setPuzzleDbErrors(errors);
        setDatabaseScanError(null);
        setSelectedDb((current) => (databases.some((db) => db.path === current) ? current : null));
      })
      .catch((error: unknown) => {
        setDatabaseScanError(error instanceof Error ? error.message : String(error));
      });
  }, [sessionReady, setSelectedDb]);

  useEffect(() => {
    const puzzle = puzzles[currentPuzzle];
    if (
      !sessionReady ||
      !puzzle ||
      puzzle.fen ||
      !puzzle.database ||
      loadingPuzzleIds.current.has(puzzle.sessionEntryId ?? "")
    )
      return;
    const loadingId = puzzle.sessionEntryId ?? "";
    loadingPuzzleIds.current.add(loadingId);
    commands.getPuzzleById(puzzle.database, puzzle.id).then((result) => {
      loadingPuzzleIds.current.delete(loadingId);
      if (result.status === "error") {
        setSessionWarning(`PUZZLE_SESSION_DATABASE_UNAVAILABLE|${puzzle.database}`);
        return;
      }
      const restored = { ...puzzle, ...result.data, moves: result.data.moves.split(" ") };
      setPuzzles((current) =>
        current.map((entry, index) => (index === currentPuzzle ? restored : entry)),
      );
      setFen(restored.fen);
      if (restored.moves[0]) makeMove({ payload: parseUci(restored.moves[0])! });
    });
  }, [currentPuzzle, makeMove, puzzles, sessionReady, setFen]);

  const [ratingRange, setRatingRange] = useAtom(puzzleRatingRangeAtom);

  const [selectedTheme, setSelectedTheme] = useAtom(puzzleThemeAtom);
  const [selectedThemes, setSelectedThemes] = useAtom(puzzleThemesAtom);
  const [themeMatch, setThemeMatch] = useAtom(puzzleThemeMatchAtom);
  const [minPopularity, setMinPopularity] = useAtom(puzzleMinPopularityAtom);
  const [solutionLength, setSolutionLength] = useAtom(puzzleSolutionLengthAtom);
  const [puzzleColor, setPuzzleColor] = useAtom(puzzleColorAtom);
  const [availableThemes, setAvailableThemes] = useState<string[]>([]);
  const [themesTableMissing, setThemesTableMissing] = useState(false);
  const effectiveSelectedThemes = selectedPuzzleThemes(
    selectedThemes,
    selectedTheme,
    availableThemes,
  );
  const selectionFilters = createPuzzleSelection({
    selectedThemes,
    legacyTheme: selectedTheme,
    availableThemes,
    themeMatch,
    minPopularity,
    solutionLength,
    shortMaxPlies: lengthRanges.shortMaxPlies,
    mediumMaxPlies: lengthRanges.mediumMaxPlies,
    color: puzzleColor,
  });
  const selectionFilterKey = JSON.stringify([selectedDb, ratingRange, selectionFilters]);

  useEffect(() => {
    setThemesTableMissing(false);

    if (!selectedDb) {
      setAvailableThemes([]);
      return;
    }

    commands.getPuzzleThemes(selectedDb).then((res) => {
      if (res.status === "ok") {
        setAvailableThemes(res.data);
        commands.getPuzzleLengthRanges(selectedDb).then((lengthResult) => {
          if (lengthResult.status === "ok") setLengthRanges(lengthResult.data);
        });
        return;
      }

      setAvailableThemes([]);

      if (typeof res.error === "string" && res.error.includes("no such table")) {
        setThemesTableMissing(true);
      }
    });
  }, [selectedDb]);

  const [jumpToNextPuzzleImmediately, setJumpToNextPuzzleImmediately] =
    useAtom(jumpToNextPuzzleAtom);

  const wonPuzzles = puzzles.filter((p) => p.completion === "correct");
  const lostPuzzles = puzzles.filter(
    (p) => p.completion === "incorrect" || p.completion === "abandoned",
  );

  const totalCompleted = wonPuzzles.length + lostPuzzles.length;
  const accuracy =
    totalCompleted > 0 ? Math.round((wonPuzzles.length / totalCompleted) * 100) : null;

  let currentStreak = 0;
  for (let i = puzzles.length - 1; i >= 0; i--) {
    if (puzzles[i].completion === "correct") currentStreak++;
    else if (puzzles[i].completion === "incorrect") break;
  }

  const avgTimeSeconds =
    wonPuzzles.length > 0
      ? wonPuzzles.reduce((acc, p) => acc + (p.timeSpent || 0), 0) / wonPuzzles.length / 1000
      : 0;

  function setPuzzle(puzzle: { fen: string; moves: string[] }) {
    setFen(puzzle.fen);
    if (puzzle.moves[0]) makeMove({ payload: parseUci(puzzle.moves[0])! });
  }

  async function selectSessionPuzzle(index: number) {
    const puzzle = puzzles[index];
    if (!puzzle) return;
    solutionAbortRef.current?.abort();
    setIsPlayingSolution(false);
    setCurrentPuzzle(index);
    const selected = await commands.selectPuzzleSessionEntry(puzzle.sessionPosition ?? -1);
    if (selected.status === "error") throw new Error(selected.error);
    if (puzzle.fen) setPuzzle(puzzle);
    if (puzzle.completion === "incomplete") setTimerStart(Date.now());
    else setTimerStart(null);
  }

  async function persistPuzzleProgress(puzzle: Puzzle, hintsUsed: number) {
    if (!puzzle.sessionEntryId) return;
    const elapsed = timerStart === null ? 0 : Date.now() - timerStart;
    const result = await commands.updatePuzzleSessionProgress(
      puzzle.sessionEntryId,
      elapsed,
      hintsUsed,
    );
    if (result.status === "error") throw new Error(result.error);
  }

  function showPuzzleActionError(error: unknown) {
    notifications.show({
      title: t("Common.Error"),
      message: error instanceof Error ? error.message : String(error),
      color: "red",
    });
  }

  async function exportHistory() {
    try {
      const path = await save({
        defaultPath: "en-croissant-puzzle-history.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!path) return;
      const result = await commands.exportPuzzleHistory();
      if (result.status === "error") throw new Error(result.error);
      await writeTextFile(path, JSON.stringify(result.data, null, 2));
      notifications.show({ message: t("Puzzle.HistoryExported") });
    } catch (error: unknown) {
      showPuzzleActionError(error);
    }
  }

  async function importHistory() {
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof path !== "string") return;
      const history = JSON.parse(await readTextFile(path));
      const result = await commands.importPuzzleHistory(history);
      if (result.status === "error") throw new Error(result.error);
      notifications.show({
        message: t("Puzzle.HistoryImported", { count: result.data }),
      });
    } catch (error: unknown) {
      showPuzzleActionError(error);
    }
  }

  async function resetHistory() {
    unwrap(await commands.resetPuzzleHistory());
    unwrap(await commands.clearPuzzleSession());
    setPuzzles([]);
    setCurrentPuzzle(0);
    setSeenCounts({ solved: 0, failed: 0, abandoned: 0 });
    setTimerStart(null);
    reset();
    setResetHistoryOpened(false);
    notifications.show({ message: t("Puzzle.HistoryReset") });
  }

  const solutionAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => solutionAbortRef.current?.abort();
  }, []);

  async function generatePuzzle(db: string, force: boolean = false) {
    if (force && puzzles[currentPuzzle]?.completion === "incomplete") {
      await changeCompletion("abandoned");
    }
    let nextIndex = puzzles.findIndex((p, i) => i > currentPuzzle && p.completion === "incomplete");
    if (nextIndex === -1) {
      nextIndex = puzzles.findIndex((p, i) => i < currentPuzzle && p.completion === "incomplete");
    }

    if (nextIndex !== -1 && !force) {
      await selectSessionPuzzle(nextIndex);
      return;
    }

    solutionAbortRef.current?.abort();
    setIsPlayingSolution(false);

    let range = ratingRange;
    if (progressive) {
      const rating = puzzles[currentPuzzle]?.rating;
      if (rating) {
        range = [rating + 50, rating + 100];
        setRatingRange([rating + 50, rating + 100]);
      }
    }
    const res = await commands.getPuzzle(db, range[0], range[1], selectionFilters);
    if (res.status === "error") {
      if (res.error === "No puzzles") {
        setExhaustedFilterKey(selectionFilterKey);
      } else {
        notifications.show({
          title: t("Common.Error"),
          message: res.error,
          color: "red",
        });
      }
      return;
    }
    const puzzle = res.data;
    const playerColor = solverColorFromFen(puzzle.fen);
    const puzzleThemesResult = await commands.getThemesForPuzzle(db, puzzle.id);
    const actualThemes =
      puzzleThemesResult.status === "ok" ? puzzleThemesResult.data : selectionFilters.themes;
    const sessionId = crypto.randomUUID();
    const sessionResult = await commands.addPuzzleToSession({
      id: sessionId,
      database: db,
      puzzleId: puzzle.id,
      rating: puzzle.rating,
      themes: actualThemes,
      playerColor,
    });
    const sessionState = unwrap(sessionResult);
    const sessionEntry = sessionState.entries.find((entry) => entry.id === sessionId);
    if (!sessionEntry) throw new Error("Puzzle session entry was not persisted");
    const newPuzzle: Puzzle = {
      ...puzzle,
      moves: puzzle.moves.split(" "),
      themes: actualThemes,
      completion: "incomplete",
      database: db,
      sessionEntryId: sessionId,
      sessionPosition: sessionEntry.position,
      playerColor,
      hintsUsed: 0,
      solutionShown: false,
    };
    setPuzzles((current) => [...current, newPuzzle]);
    setCurrentPuzzle(puzzles.length);
    setPuzzle(newPuzzle);
    if (trackTime) {
      setTimerStart(Date.now());
    }
  }

  async function changeCompletion(
    completion: Completion,
    overrides: { solutionShown?: boolean; hintsUsed?: number } = {},
  ) {
    const timeSpent = timerStart !== null ? Date.now() - timerStart : 0;
    const puzzle = puzzles[currentPuzzle];
    if (!puzzle?.sessionEntryId || puzzle.completion !== "incomplete") return;
    const completionValue =
      completion === "correct" ? "solved" : completion === "abandoned" ? "abandoned" : "failed";
    const result = await commands.finishPuzzleSessionEntry({
      sessionEntryId: puzzle.sessionEntryId,
      result: completionValue,
      timeSpentMs: timeSpent,
      hintsUsed: overrides.hintsUsed ?? puzzle.hintsUsed ?? 0,
      solutionShown: overrides.solutionShown ?? puzzle.solutionShown ?? false,
      timestamp: new Date().toISOString(),
    });
    if (result.status === "error") throw new Error(result.error);
    if (puzzle.completion === "incomplete") {
      setSeenCounts((counts) => ({
        ...counts,
        [completionValue]: counts[completionValue] + 1,
      }));
    }
    setPuzzles((puzzles) => {
      const updated = [...puzzles];
      updated[currentPuzzle] = {
        ...updated[currentPuzzle],
        completion,
        timeSpent,
        ...overrides,
      };
      return updated;
    });
    setTimerStart(null);
  }

  const [addOpened, setAddOpened] = useState(false);
  const [deleteModalOpened, setDeleteModalOpened] = useState(false);
  const [isPlayingSolution, setIsPlayingSolution] = useState(false);

  const [progressive, setProgressive] = useAtom(progressivePuzzlesAtom);
  const [hideRating, setHideRating] = useAtom(hidePuzzleRatingAtom);
  const [trackTime, setTrackTime] = useAtom(trackPuzzleTimeAtom);

  const [timerStart, setTimerStart] = useAtom(currentPuzzleTimerAtom);
  const [, setTick] = useState(0);
  const activePuzzle = puzzles[currentPuzzle];
  const activePuzzleAvailable = Boolean(activePuzzle?.fen);
  const isPuzzleIncomplete =
    puzzles[currentPuzzle]?.completion === "incomplete" && activePuzzleAvailable;
  const elapsedTime =
    timerStart && isPuzzleIncomplete && trackTime
      ? Date.now() - timerStart
      : puzzles[currentPuzzle]?.timeSpent || 0;

  useEffect(() => {
    if (trackTime && isPuzzleIncomplete && timerStart === null) {
      setTimerStart(Date.now());
    }
  }, [trackTime, isPuzzleIncomplete, timerStart, setTimerStart]);

  useEffect(() => {
    if (!trackTime || !isPuzzleIncomplete || timerStart === null) return;

    const displayInterval = setInterval(() => {
      setTick((t) => t + 1);
    }, 100);

    return () => clearInterval(displayInterval);
  }, [trackTime, isPuzzleIncomplete, timerStart]);

  useEffect(() => {
    return () => {
      if (trackTime && timerStart !== null && isPuzzleIncomplete) {
        const finalElapsed = Date.now() - timerStart;
        setPuzzles((prev) => {
          const newPuzzles = [...prev];
          if (newPuzzles[currentPuzzle]) {
            newPuzzles[currentPuzzle].timeSpent = finalElapsed;
          }
          return newPuzzles;
        });
      }
    };
  }, [trackTime, timerStart, currentPuzzle, isPuzzleIncomplete, setPuzzles]);

  const [, setTabs] = useAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);

  const turnToMove = activePuzzleAvailable ? positionFromFen(activePuzzle.fen)[0]?.turn : null;

  const currentlyOnLastMoveOrNoLastMove = (): boolean => {
    if (!currentMove) return true;

    const moves = puzzles[currentPuzzle]?.moves;
    if (!moves) return true;

    const lastMoveIndex = moves.indexOf(makeUci(currentMove));
    return lastMoveIndex + 1 === moves.length;
  };

  const nextMoveUci = () => {
    const curPuzzle = puzzles[currentPuzzle];
    if (!curPuzzle || !currentMove) return;

    const indexOfNextMoveToPlay = curPuzzle.moves.indexOf(makeUci(currentMove)) + 1;
    const nextMoveUci = curPuzzle.moves[indexOfNextMoveToPlay];
    if (!nextMoveUci) return;

    const nextMove = parseUci(nextMoveUci);
    if (!nextMove || !isNormal(nextMove)) return;

    return nextMove;
  };

  return (
    <>
      <Portal target="#left" style={{ height: "100%" }}>
        <PuzzleBoard
          key={currentPuzzle}
          puzzles={puzzles}
          currentPuzzle={currentPuzzle}
          changeCompletion={changeCompletion}
          generatePuzzle={generatePuzzle}
          db={selectedDb}
        />
      </Portal>
      <Portal target="#topRight" style={{ height: "100%" }}>
        <Paper
          h="100%"
          withBorder
          p="md"
          style={{
            overflow: "hidden",
          }}
        >
          <AddPuzzle
            puzzleDbs={puzzleDbs}
            opened={addOpened}
            setOpened={setAddOpened}
            setPuzzleDbs={setPuzzleDbs}
            setPuzzleDbErrors={setPuzzleDbErrors}
          />
          <ConfirmModal
            title={t("Puzzle.DeleteDatabase.Title")}
            description={t("Puzzle.DeleteDatabase.Description")}
            opened={deleteModalOpened}
            onClose={() => setDeleteModalOpened(false)}
            onConfirm={async () => {
              if (selectedDb) {
                await commands.deletePuzzleDatabase(selectedDb);
                setPuzzleDbs((dbs) => dbs.filter((db) => db.path !== selectedDb));
                setSelectedDb(null);
                setPuzzles([]);
                reset();
                setTimerStart(null);
                setIsPlayingSolution(false);
              }
              setDeleteModalOpened(false);
            }}
          />
          <ConfirmModal
            title={t("Puzzle.ResetHistory.Title")}
            description={t("Puzzle.ResetHistory.Description")}
            opened={resetHistoryOpened}
            onClose={() => setResetHistoryOpened(false)}
            onConfirm={resetHistory}
          />
          {sessionWarning && (
            <Alert color="yellow" mb="sm" title={t("Puzzle.HistoryWarning.Title")}>
              {sessionWarning === "PUZZLE_HISTORY_RECOVERED"
                ? t("Puzzle.HistoryRecovered")
                : sessionWarning.startsWith("PUZZLE_SESSION_DATABASE_UNAVAILABLE|")
                  ? t("Puzzle.SessionDatabaseUnavailable", {
                      database: sessionWarning.split("|", 2)[1],
                    })
                  : sessionWarning}
            </Alert>
          )}
          {exhaustedFilterKey === selectionFilterKey && (
            <Alert color="yellow" mb="sm">
              {t("Puzzle.NoPuzzlesMatch")}
            </Alert>
          )}
          <Group justify="space-between" pb="sm">
            <Select
              style={{ flex: 1 }}
              data={puzzleDbs
                .map((p) => ({
                  label: p.title.replace(/\.(duckdb|db3)$/i, ""),
                  value: p.path,
                }))
                .concat({ label: `+ ${t("Common.AddNew")}`, value: "add" })}
              value={selectedDb}
              clearable={false}
              placeholder={t("Puzzle.SelectDatabase")}
              onChange={(v) => {
                if (v === "add") {
                  setAddOpened(true);
                } else {
                  setSelectedDb(v);
                }
              }}
            />
            <Group gap="xs">
              <Menu>
                <Menu.Target>
                  <ActionIcon aria-label={t("Puzzle.HistoryMenu")}>
                    <IconSettings size={20} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={exportHistory}>{t("Puzzle.HistoryExport")}</Menu.Item>
                  <Menu.Item onClick={importHistory}>{t("Puzzle.HistoryImport")}</Menu.Item>
                  <Menu.Item color="red" onClick={() => setResetHistoryOpened(true)}>
                    {t("Puzzle.HistoryReset")}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
              <Tooltip label={t("Puzzle.DeleteDatabase.Tooltip")}>
                <ActionIcon
                  color="red"
                  disabled={!selectedDb}
                  onClick={() => setDeleteModalOpened(true)}
                >
                  <IconTrash size={20} />
                </ActionIcon>
              </Tooltip>
              <Tooltip label={t("SideBar.Settings")}>
                <ActionIcon onClick={() => setSettingsOpened((o) => !o)}>
                  <IconSettings size={20} />
                </ActionIcon>
              </Tooltip>
            </Group>
            {(databaseScanError || puzzleDbErrors.length > 0) && (
              <Stack gap="xs" mb="sm">
                {databaseScanError && (
                  <Alert color="red" title={t("Puzzle.DatabaseListError")}>
                    {databaseScanError}
                  </Alert>
                )}
                {puzzleDbErrors.map((error) => (
                  <Alert key={error.title} color="red" title={error.title}>
                    {error.message.startsWith("LEGACY_PUZZLE_DATABASE|") ? (
                      <LegacyPuzzleDatabaseConversion
                        source={error.message.split("|", 2)[1]}
                        onConverted={onLegacyDatabaseConverted}
                      />
                    ) : (
                      error.message
                    )}
                  </Alert>
                ))}
              </Stack>
            )}
          </Group>
          <Accordion
            value={settingsOpened ? "settings" : null}
            onChange={(v) => setSettingsOpened(v === "settings")}
            mb="sm"
          >
            <Accordion.Item value="settings">
              <Accordion.Panel>
                <Stack gap="md">
                  <Text size="sm" c="dimmed">
                    {t("Puzzle.SeenCounts", seenCounts)}
                  </Text>
                  {themesTableMissing && (
                    <Alert
                      icon={<IconAlertTriangle />}
                      title={t("Puzzle.DatabaseOutdated.Title")}
                      color="yellow"
                    >
                      {t("Puzzle.DatabaseOutdated.Description")}
                    </Alert>
                  )}
                  <div>
                    <Text size="sm" fw={500} mb={4}>
                      {t("Puzzle.RatingRange")}
                    </Text>
                    <RangeSlider
                      min={600}
                      my="md"
                      max={2800}
                      value={ratingRange}
                      onChange={setRatingRange}
                      disabled={progressive}
                      marks={[
                        { value: 600, label: "600" },
                        { value: 1700, label: "1700" },
                        { value: 2800, label: "2800" },
                      ]}
                    />
                  </div>
                  <MultiSelect
                    label={t("Puzzle.Themes")}
                    placeholder={t("Puzzle.AllThemes")}
                    data={availableThemes.map((theme) => ({
                      label: formatThemeLabel(theme),
                      value: theme,
                    }))}
                    value={effectiveSelectedThemes}
                    onChange={(values) => {
                      setSelectedThemes(values);
                      setSelectedTheme(values.length === 1 ? values[0] : null);
                    }}
                    clearable
                    searchable
                  />
                  <Select
                    label={t("Puzzle.ThemeMatch")}
                    data={[
                      { value: "any", label: t("Puzzle.ThemeMatch.Any") },
                      { value: "all", label: t("Puzzle.ThemeMatch.All") },
                    ]}
                    value={themeMatch}
                    onChange={(value) => value && setThemeMatch(value as "any" | "all")}
                  />
                  <NumberInput
                    label={t("Puzzle.MinimumPopularity")}
                    min={0}
                    max={100}
                    value={minPopularity}
                    onChange={(value) => setMinPopularity(typeof value === "number" ? value : 0)}
                  />
                  <Select
                    label={t("Puzzle.SolutionLength")}
                    data={[
                      { value: "any", label: t("Puzzle.SolutionLength.Any") },
                      { value: "short", label: t("Puzzle.SolutionLength.Short") },
                      { value: "medium", label: t("Puzzle.SolutionLength.Medium") },
                      { value: "long", label: t("Puzzle.SolutionLength.Long") },
                    ]}
                    value={solutionLength}
                    onChange={(value) => value && setSolutionLength(value as typeof solutionLength)}
                  />
                  <Select
                    label={t("Puzzle.PlayerColor")}
                    data={[
                      { value: "both", label: t("Puzzle.PlayerColor.Both") },
                      { value: "white", label: t("Puzzle.PlayerColor.White") },
                      { value: "black", label: t("Puzzle.PlayerColor.Black") },
                    ]}
                    value={puzzleColor}
                    onChange={(value) => value && setPuzzleColor(value as typeof puzzleColor)}
                  />
                  <SimpleGrid cols={2} spacing="sm">
                    <Switch
                      label={t("Puzzle.Progressive")}
                      description={t("Puzzle.Progressive.Desc")}
                      checked={progressive}
                      onChange={(event) => setProgressive(event.currentTarget.checked)}
                    />
                    <Switch
                      label={t("Puzzle.HideRating")}
                      description={t("Puzzle.HideRating.Desc")}
                      checked={hideRating}
                      onChange={(event) => setHideRating(event.currentTarget.checked)}
                    />
                    <Switch
                      label={t("Puzzle.JumpToNextPuzzleImmediately")}
                      description={t("Puzzle.JumpToNextPuzzleImmediately.Desc")}
                      checked={jumpToNextPuzzleImmediately}
                      onChange={(event) =>
                        setJumpToNextPuzzleImmediately(event.currentTarget.checked)
                      }
                    />
                    <Switch
                      label={t("Puzzle.TrackPuzzleTime")}
                      description={t("Puzzle.TrackPuzzleTime.Desc")}
                      checked={trackTime}
                      onChange={(event) => {
                        if (!event.currentTarget.checked) {
                          setTimerStart(null);
                          setTrackTime(false);
                        } else {
                          setTrackTime(true);
                        }
                      }}
                    />
                  </SimpleGrid>
                </Stack>
              </Accordion.Panel>
            </Accordion.Item>
          </Accordion>
          <Group grow>
            <Paper withBorder p="xs">
              <Text size="xs" c="dimmed">
                {t("Puzzle.Rating")}
              </Text>
              <Text fw={700} size="lg">
                {isPuzzleIncomplete && hideRating && puzzles[currentPuzzle]?.rating
                  ? "?"
                  : puzzles[currentPuzzle]?.rating || "-"}
              </Text>
            </Paper>

            {trackTime && (
              <Paper withBorder p="xs">
                <Text size="xs" c="dimmed">
                  {t("Puzzle.Time")}
                </Text>
                <Text fw={700} size="lg" ff="monospace">
                  {formatTime(elapsedTime)}
                </Text>
              </Paper>
            )}

            <Paper withBorder p="xs">
              <Text size="xs" c="dimmed">
                {t("Puzzle.Accuracy")}
              </Text>
              <Text
                fw={700}
                size="lg"
                c={accuracy === null ? "dimmed" : accuracy >= 50 ? "teal" : "orange"}
              >
                {accuracy !== null ? `${accuracy}%` : "-"}
              </Text>
            </Paper>

            <Paper withBorder p="xs">
              <Text size="xs" c="dimmed">
                {t("Puzzle.Streak")}
              </Text>
              <Group gap={2}>
                <Text fw={700} size="lg">
                  {currentStreak}
                </Text>
                <IconFlame size={20} color="orange" />
              </Group>
            </Paper>

            {trackTime && avgTimeSeconds > 0 && (
              <Paper withBorder p="xs">
                <Text size="xs" c="dimmed">
                  {t("Puzzle.AvgTime")}
                </Text>
                <Text fw={700} size="lg">
                  {avgTimeSeconds.toFixed(1)}s
                </Text>
              </Paper>
            )}
          </Group>
          <Divider my="sm" />
          {!isPuzzleIncomplete && (puzzles[currentPuzzle]?.themes?.length ?? 0) > 0 && (
            <Group gap="xs" mb="sm">
              {puzzles[currentPuzzle]?.themes?.map((theme) => (
                <Badge key={theme} variant="light" size="sm">
                  {formatThemeLabel(theme)}
                </Badge>
              ))}
            </Group>
          )}
          <Group justify="space-between">
            <Group gap="xs" wrap="nowrap">
              {turnToMove && (
                <Box
                  aria-hidden="true"
                  w="1.25rem"
                  h="1.25rem"
                  style={{
                    flexShrink: 0,
                    backgroundColor: turnToMove === "white" ? "#000" : "#fff",
                    border: "1px solid var(--mantine-color-gray-6)",
                    borderRadius: "2px",
                  }}
                />
              )}
              <Text fz="1.75rem" fw={500}>
                {!turnToMove
                  ? ""
                  : turnToMove === "white"
                    ? t("Fen.BlackToMove")
                    : t("Fen.WhiteToMove")}
              </Text>
            </Group>
            <Group gap="xs">
              <Tooltip label={t("Puzzle.NewPuzzle")}>
                <ActionIcon
                  disabled={!selectedDb}
                  onClick={() => generatePuzzle(selectedDb!, true)}
                >
                  <IconPlus />
                </ActionIcon>
              </Tooltip>
              <Tooltip label={t("Puzzle.AnalyzePosition")}>
                <ActionIcon
                  disabled={!selectedDb || !puzzles[currentPuzzle]?.fen}
                  onClick={() =>
                    createTab({
                      tab: {
                        name: t("Puzzle.AnalysisTab"),
                        type: "analysis",
                      },
                      setTabs,
                      setActiveTab,
                      pgn: puzzles[currentPuzzle]?.moves.join(" "),
                      headers: {
                        ...defaultTree().headers,
                        fen: puzzles[currentPuzzle]?.fen,
                        orientation:
                          parseFen(puzzles[currentPuzzle].fen).unwrap().turn === "white"
                            ? "black"
                            : "white",
                      },
                    })
                  }
                >
                  <IconZoomCheck />
                </ActionIcon>
              </Tooltip>
              <Tooltip label={t("Puzzle.ClearSession")}>
                <ActionIcon
                  onClick={() => {
                    solutionAbortRef.current?.abort();
                    setIsPlayingSolution(false);
                    void commands.clearPuzzleSession().then((result) => {
                      if (result.status === "error") {
                        notifications.show({
                          title: t("Common.Error"),
                          message: result.error,
                          color: "red",
                        });
                      }
                    });
                    setPuzzles([]);
                    setCurrentPuzzle(0);
                    reset();
                    setTimerStart(null);
                    setIsPlayingSolution(false);
                  }}
                >
                  <IconX />
                </ActionIcon>
              </Tooltip>
            </Group>
          </Group>
          <Group grow>
            <Button
              mt="sm"
              variant="light"
              fullWidth
              onClick={async () => {
                solutionAbortRef.current?.abort();
                setIsPlayingSolution(false);
                const abortController = new AbortController();
                solutionAbortRef.current = abortController;
                const curPuzzle = puzzles[currentPuzzle];
                if (!curPuzzle) return;

                if (currentlyOnLastMoveOrNoLastMove()) return;

                const nextMove = nextMoveUci();
                if (!nextMove) return;

                const from = makeSquare(nextMove.from);
                const to = makeSquare(nextMove.to);
                const currentShapes = store.getState().currentNode().shapes;

                // Progressive hints: circle > arrow > clear
                const hasCircle = currentShapes.some((s) => s.orig === from && !s.dest);
                const hasArrow = currentShapes.some((s) => s.orig === from && s.dest === to);

                if (hasArrow) {
                  // Third click: Remove all hint shapes for this move
                  setShapes(
                    currentShapes.filter((s) => !(s.orig === from && (!s.dest || s.dest === to))),
                  );
                } else if (hasCircle) {
                  // Second click: Replace circle with arrow
                  setShapes([
                    ...currentShapes.filter((s) => !(s.orig === from && !s.dest)),
                    { orig: from, dest: to, brush: "green" },
                  ]);
                } else {
                  // First click: Add circle
                  setShapes([...currentShapes, { orig: from, dest: undefined, brush: "green" }]);
                  const hintsUsed = (curPuzzle.hintsUsed ?? 0) + 1;
                  setPuzzles((current) =>
                    current.map((puzzle, index) =>
                      index === currentPuzzle ? { ...puzzle, hintsUsed } : puzzle,
                    ),
                  );
                  await persistPuzzleProgress(curPuzzle, hintsUsed);
                }
              }}
              disabled={
                puzzles.length === 0 || currentlyOnLastMoveOrNoLastMove() || isPlayingSolution
              }
            >
              {t("Puzzle.GetAHint")}
            </Button>
            <Button
              mt="sm"
              variant="light"
              fullWidth
              onClick={async () => {
                solutionAbortRef.current?.abort();
                const abortController = new AbortController();
                solutionAbortRef.current = abortController;

                const curPuzzle = puzzles[currentPuzzle];
                if (!curPuzzle) return;
                if (curPuzzle.completion === "incomplete")
                  await changeCompletion("incorrect", { solutionShown: true });
                setIsPlayingSolution(true);
                goToStart();
                await playPuzzleSolution(curPuzzle.moves, abortController.signal, (uci) => {
                  makeMove({
                    payload: parseUci(uci)!,
                    mainline: true,
                  });
                });
                if (!abortController.signal.aborted) setIsPlayingSolution(false);
              }}
              disabled={puzzles.length === 0}
            >
              {t("Puzzle.ViewSolution")}
            </Button>
          </Group>
        </Paper>
      </Portal>
      <Portal target="#bottomRight" style={{ height: "100%" }}>
        <Stack h="100%" gap="xs">
          <Paper withBorder p="md" mih="5rem">
            <ScrollArea h="100%" offsetScrollbars>
              <ChallengeHistory
                challenges={puzzles.map((p) => ({
                  ...p,
                  label: p.rating?.toString() ?? "-",
                }))}
                current={currentPuzzle}
                select={(i) => {
                  if (i === currentPuzzle) return;
                  void selectSessionPuzzle(i);
                }}
              />
            </ScrollArea>
          </Paper>
          <Stack flex={1} gap="xs">
            <GameNotation />
            <MoveControls readOnly />
          </Stack>
        </Stack>
      </Portal>
    </>
  );
}

function LegacyPuzzleDatabaseConversion({
  source,
  onConverted,
}: {
  source: string;
  onConverted: (summary: PuzzleConversionSummary) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [info, setInfo] = useState<{
    estimatedRequiredBytes: bigint;
    targetPath: string;
  } | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [conversionId, setConversionId] = useState<string | null>(null);
  const [puzzlesConverted, setPuzzlesConverted] = useState(0);
  const [puzzlesTotal, setPuzzlesTotal] = useState(0);

  useEffect(() => {
    let active = true;
    commands
      .getLegacyPuzzleConversionInfo(source)
      .then((result) => {
        if (!active) return;
        if (result.status === "error") {
          setInfoError(t("Puzzle.ConversionFailed", { source, error: result.error }));
          return;
        }
        setInfo({
          estimatedRequiredBytes: result.data.estimatedRequiredBytes,
          targetPath: result.data.targetPath,
        });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setInfoError(
          t("Puzzle.ConversionFailed", {
            source,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      });
    return () => {
      active = false;
    };
  }, [source, t]);

  async function convert() {
    const id = crypto.randomUUID();
    setConversionId(id);
    setPuzzlesConverted(0);
    setPuzzlesTotal(0);
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await events.puzzleConversionProgress.listen(({ payload }) => {
        if (payload.id !== id) return;
        setPuzzlesConverted(Number(payload.puzzlesConverted));
        setPuzzlesTotal(Number(payload.puzzlesTotal));
      });
      const result = await commands.convertLegacyPuzzleDatabase(source, id);
      if (result.status === "error") {
        throw new Error(
          result.error === "Puzzle conversion was cancelled"
            ? t("Puzzle.ConversionCancelled")
            : result.error,
        );
      }
      await onConverted(result.data);
    } catch (error: unknown) {
      notifications.show({
        title: t("Common.Error"),
        message: t("Puzzle.ConversionFailed", {
          source,
          error: error instanceof Error ? error.message : String(error),
        }),
        color: "red",
      });
    } finally {
      unlisten?.();
      setConversionId(null);
    }
  }

  async function cancel() {
    if (!conversionId) return;
    const result = await commands.cancelLegacyPuzzleConversion(conversionId);
    if (result.status === "error") {
      notifications.show({
        title: t("Common.Error"),
        message: result.error,
        color: "red",
      });
    }
  }

  return (
    <Stack gap="xs">
      <Text>{t("Puzzle.LegacyDatabaseMoved", { path: source })}</Text>
      <Text size="sm">
        {t("Puzzle.LegacyDatabaseConversionInfo", {
          target: info?.targetPath ?? "",
          required: info ? formatBytes(info.estimatedRequiredBytes) : t("Common.Loading"),
        })}
      </Text>
      {infoError && (
        <Text size="sm" c="red">
          {infoError}
        </Text>
      )}
      {conversionId ? (
        <Group>
          <Text size="sm">
            {t("Puzzle.ConversionProgress", {
              converted: formatNumber(puzzlesConverted),
              total: formatNumber(puzzlesTotal),
            })}
          </Text>
          <Button size="xs" variant="light" onClick={cancel}>
            {t("Common.Cancel")}
          </Button>
        </Group>
      ) : (
        <Button size="xs" w="fit-content" disabled={!info} onClick={convert}>
          {t("Puzzle.ConvertLegacyDatabase")}
        </Button>
      )}
      <Text size="xs" c="dimmed">
        {t("Puzzle.LegacyDatabaseSourcePreserved")}
      </Text>
    </Stack>
  );
}

export default Puzzles;
