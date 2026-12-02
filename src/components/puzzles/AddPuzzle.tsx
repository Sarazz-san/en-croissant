import {
  Alert,
  Box,
  Button,
  Divider,
  Group,
  Modal,
  Paper,
  ScrollArea,
  Stack,
  Text,
} from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";
import { resolve } from "@tauri-apps/api/path";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { notifications } from "@mantine/notifications";
import {
  commands,
  type LegacyPuzzleSource,
  type PuzzleConversionSummary,
  type PuzzleDatabaseInfo,
} from "@/bindings";
import { getDefaultPuzzleDatabases } from "@/utils/db";
import { getPuzzlesDir } from "@/utils/directories";
import { formatBytes, formatNumber } from "@/utils/format";
import { getPuzzleDatabases, type PuzzleDatabaseLoadError } from "@/utils/puzzles";
import ProgressButton from "../common/ProgressButton";
import LegacyPuzzleDatabasePanel from "./LegacyPuzzleDatabasePanel";

function AddPuzzle({
  puzzleDbs,
  opened,
  setOpened,
  setPuzzleDbs,
  setPuzzleDbErrors,
  legacyPuzzleSources,
  setLegacyPuzzleSources,
  puzzlesDirectory,
  onRefresh,
  onConverted,
}: {
  puzzleDbs: PuzzleDatabaseInfo[];
  opened: boolean;
  setOpened: (opened: boolean) => void;
  setPuzzleDbs: Dispatch<SetStateAction<PuzzleDatabaseInfo[]>>;
  setPuzzleDbErrors: Dispatch<SetStateAction<PuzzleDatabaseLoadError[]>>;
  legacyPuzzleSources: LegacyPuzzleSource[];
  setLegacyPuzzleSources: Dispatch<SetStateAction<LegacyPuzzleSource[]>>;
  puzzlesDirectory: string | null;
  onRefresh: () => Promise<void>;
  onConverted: (summary: PuzzleConversionSummary) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { data: dbs, error } = useSWRImmutable(
    "default_puzzle_databases",
    getDefaultPuzzleDatabases,
  );

  useEffect(() => {
    if (!opened || !puzzlesDirectory) return;
    commands.getLegacyPuzzleDatabases(puzzlesDirectory).then((result) => {
      if (result.status === "ok") setLegacyPuzzleSources(result.data);
    });
  }, [opened, puzzlesDirectory, setLegacyPuzzleSources]);

  return (
    <Modal opened={opened} onClose={() => setOpened(false)} title={t("Databases.Add.Title")}>
      <ScrollArea.Autosize mah={500} offsetScrollbars>
        <Stack>
          {dbs?.map((db, i) => (
            <PuzzleDbCard
              puzzleDb={db}
              databaseId={i}
              key={i}
              setPuzzleDbs={setPuzzleDbs}
              setPuzzleDbErrors={setPuzzleDbErrors}
              legacySource={findMatchingLegacySource(legacyPuzzleSources, db.title)}
              puzzlesDirectory={puzzlesDirectory}
              setLegacyPuzzleSources={setLegacyPuzzleSources}
              onRefresh={onRefresh}
              onConverted={onConverted}
              initInstalled={puzzleDbs.some(
                (e) => e.title.replace(/\.(duckdb|db3)$/i, "") === db.title,
              )}
            />
          ))}
          {legacyPuzzleSources
            .filter((source) => !dbs?.some((db) => findMatchingLegacySource([source], db.title)))
            .map((source) =>
              puzzlesDirectory ? (
                <LegacyPuzzleDatabasePanel
                  key={source.sourcePath}
                  puzzlesDirectory={puzzlesDirectory}
                  source={source}
                  recommended
                  onChanged={onRefresh}
                  onConverted={onConverted}
                />
              ) : null,
            )}
          {error && (
            <Alert icon={<IconAlertCircle size="1rem" />} title={t("Common.Error")} color="red">
              {t("Databases.Add.ErrorFetch")}
            </Alert>
          )}
        </Stack>
      </ScrollArea.Autosize>
    </Modal>
  );
}

function PuzzleDbCard({
  setPuzzleDbs,
  puzzleDb,
  databaseId,
  initInstalled,
  setPuzzleDbErrors,
  legacySource,
  puzzlesDirectory,
  setLegacyPuzzleSources,
  onRefresh,
  onConverted,
}: {
  setPuzzleDbs: Dispatch<SetStateAction<PuzzleDatabaseInfo[]>>;
  puzzleDb: PuzzleDatabaseInfo & { downloadLink: string };
  databaseId: number;
  initInstalled: boolean;
  setPuzzleDbErrors: Dispatch<SetStateAction<PuzzleDatabaseLoadError[]>>;
  legacySource?: LegacyPuzzleSource;
  puzzlesDirectory: string | null;
  setLegacyPuzzleSources: Dispatch<SetStateAction<LegacyPuzzleSource[]>>;
  onRefresh: () => Promise<void>;
  onConverted: (summary: PuzzleConversionSummary) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [inProgress, setInProgress] = useState<boolean>(false);
  const [installConfirmationOpened, setInstallConfirmationOpened] = useState(false);

  async function downloadDatabase(id: number, url: string, name: string) {
    setInProgress(true);
    try {
      const directory = await getPuzzlesDir();
      const path = await resolve(directory, `${name}.duckdb`);
      const exists = await commands.fileExists(path);
      if (exists.status === "error") throw new Error(exists.error);
      if (exists.data) throw new Error(t("Puzzle.DatabaseDownloadDestinationExists", { path }));
      await commands.downloadFile(`puzzle_db_${id}`, url, path, null, null, null);
      const result = await getPuzzleDatabases();
      setPuzzleDbs(result.databases);
      setPuzzleDbErrors(result.errors);
      const sources = await commands.getLegacyPuzzleDatabases(directory);
      if (sources.status === "error") throw new Error(sources.error);
      setLegacyPuzzleSources(sources.data);
      const downloadedLegacy = sources.data.some((source) =>
        findMatchingLegacySource([source], name),
      );
      await onRefresh();
      if (downloadedLegacy) {
        notifications.show({ message: t("Puzzle.DownloadedLegacyDatabase") });
      } else if (result.errors.length > 0) {
        throw new Error(result.errors.map((entry) => entry.message).join("\n"));
      }
    } catch (error: unknown) {
      notifications.show({
        title: t("Common.Error"),
        message: error instanceof Error ? error.message : String(error),
        color: "red",
      });
    } finally {
      setInProgress(false);
    }
  }

  const isSqliteCatalog = /\.db3(?:[?#]|$)/i.test(puzzleDb.downloadLink);

  return (
    <Paper withBorder radius="md" p={0} key={puzzleDb.title}>
      <Group wrap="nowrap" gap={0} grow>
        <Box p="md" flex={1}>
          <Text tt="uppercase" c="dimmed" fw={700} size="xs">
            {t("Puzzle.Database")}
          </Text>
          <Text fw="bold" mb="xs">
            {puzzleDb.title}
          </Text>

          <Text size="xs" c="dimmed">
            {puzzleDb.description}
          </Text>
          <Divider />
          <Group wrap="nowrap" grow my="md">
            <Stack gap={0} align="center">
              <Text tt="uppercase" c="dimmed" fw={700} size="xs">
                {t("Common.Size")}
              </Text>
              <Text size="xs">{formatBytes(puzzleDb.storageSize)}</Text>
            </Stack>
            <Stack gap={0} align="center">
              <Text tt="uppercase" c="dimmed" fw={700} size="xs">
                {t("Puzzle.Puzzles")}
              </Text>
              <Text size="xs">{formatNumber(puzzleDb.puzzleCount)}</Text>
            </Stack>
          </Group>
          {legacySource && puzzlesDirectory && (
            <LegacyPuzzleDatabasePanel
              puzzlesDirectory={puzzlesDirectory}
              source={legacySource}
              recommended
              onChanged={onRefresh}
              onConverted={onConverted}
            />
          )}
          {isSqliteCatalog && (
            <Alert color="yellow" mb="sm">
              {t("Puzzle.CatalogSQLiteWarning", {
                size: formatBytes(puzzleDb.storageSize),
              })}
            </Alert>
          )}
          <ProgressButton
            id={`puzzle_db_${databaseId}`}
            initInstalled={initInstalled}
            labels={{
              completed: t("Common.Installed"),
              action: t("Common.Install"),
              inProgress: t("Common.Downloading"),
              finalizing: t("Common.Extracting"),
            }}
            onClick={() => {
              if (!puzzleDb.downloadLink) return;
              setInstallConfirmationOpened(true);
            }}
            inProgress={inProgress}
            setInProgress={setInProgress}
          />
          <Modal
            opened={installConfirmationOpened}
            onClose={() => setInstallConfirmationOpened(false)}
            title={t("Puzzle.CatalogSQLiteInstallTitle")}
          >
            <Stack>
              <Text>
                {t("Puzzle.CatalogSQLiteInstallDescription", {
                  size: formatBytes(puzzleDb.storageSize),
                })}
              </Text>
              <Group justify="right">
                <Button variant="default" onClick={() => setInstallConfirmationOpened(false)}>
                  {t("Common.Cancel")}
                </Button>
                <Button
                  color="yellow"
                  onClick={() => {
                    setInstallConfirmationOpened(false);
                    void downloadDatabase(databaseId, puzzleDb.downloadLink, puzzleDb.title);
                  }}
                >
                  {t("Puzzle.CatalogSQLiteInstallAnyway")}
                </Button>
              </Group>
            </Stack>
          </Modal>
        </Box>
      </Group>
    </Paper>
  );
}

function findMatchingLegacySource(sources: LegacyPuzzleSource[], title: string) {
  const normalize = (value: string) =>
    value
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/\.legacy-[\d-]+$/i, "")
      .replace(/\.(duckdb|db3)$/i, "")
      .toLocaleLowerCase();
  return sources.find((source) => normalize(source.targetPath) === normalize(title));
}

export default AddPuzzle;
