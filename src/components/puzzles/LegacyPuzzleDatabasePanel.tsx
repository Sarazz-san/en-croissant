import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { commands, events, type LegacyPuzzleSource, type PuzzleConversionSummary } from "@/bindings";
import { formatBytes, formatNumber } from "@/utils/format";
import ConfirmModal from "../common/ConfirmModal";

export default function LegacyPuzzleDatabasePanel({
  puzzlesDirectory,
  source,
  recommended = false,
  onChanged,
  onConverted,
}: {
  puzzlesDirectory: string;
  source: LegacyPuzzleSource;
  recommended?: boolean;
  onChanged: () => Promise<void>;
  onConverted: (summary: PuzzleConversionSummary) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [info, setInfo] = useState<{
    estimatedRequiredBytes: bigint;
    estimatedDurationSeconds: bigint;
    targetPath: string;
  } | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [conversionId, setConversionId] = useState<string | null>(null);
  const [puzzlesConverted, setPuzzlesConverted] = useState(0);
  const [puzzlesTotal, setPuzzlesTotal] = useState(0);
  const [converted, setConverted] = useState(source.alreadyConverted);
  const [deleteConfirmationOpened, setDeleteConfirmationOpened] = useState(false);

  useEffect(() => {
    let active = true;
    commands
      .getLegacyPuzzleConversionInfo(source.sourcePath)
      .then((result) => {
        if (!active) return;
        if (result.status === "error") {
          setInfoError(result.error);
          return;
        }
        setInfo({
          estimatedRequiredBytes: result.data.estimatedRequiredBytes,
          estimatedDurationSeconds: result.data.estimatedDurationSeconds,
          targetPath: result.data.targetPath,
        });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setInfoError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      active = false;
    };
  }, [source.sourcePath]);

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
      const result = await commands.convertLegacyPuzzleDatabase(source.sourcePath, id);
      if (result.status === "error") {
        throw new Error(
          result.error === "Puzzle conversion was cancelled"
            ? t("Puzzle.ConversionCancelled")
            : result.error,
        );
      }
      setConverted(true);
      await onConverted(result.data);
    } catch (error: unknown) {
      notifications.show({
        title: t("Common.Error"),
        message: t("Puzzle.ConversionFailed", {
          source: source.sourcePath,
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

  async function deleteSource() {
    const result = await commands.deleteConvertedLegacyPuzzleDatabase(
      puzzlesDirectory,
      source.sourcePath,
    );
    if (result.status === "error") {
      notifications.show({
        title: t("Common.Error"),
        message: t("Puzzle.ConversionFailed", {
          source: source.sourcePath,
          error: result.error,
        }),
        color: "red",
      });
      return;
    }
    setDeleteConfirmationOpened(false);
    notifications.show({
      message: t("Puzzle.LegacyDatabaseDeleted", {
        size: formatBytes(result.data),
      }),
    });
    await onChanged();
  }

  const isConverted = converted || source.alreadyConverted;
  const durationMinutes = info
    ? Math.max(1, Math.ceil(Number(info.estimatedDurationSeconds) / 60))
    : null;

  return (
    <>
      <Alert color={isConverted ? "blue" : "yellow"} title={source.fileName}>
        <Stack gap="xs">
          <Text>
            {isConverted
              ? t("Puzzle.LegacyDatabaseConverted", { target: source.targetPath })
              : t("Puzzle.LegacyDatabaseMoved", { path: source.sourcePath })}
          </Text>
          {isConverted ? (
            <Button
              color="red"
              size="xs"
              w="fit-content"
              onClick={() => setDeleteConfirmationOpened(true)}
            >
              {t("Puzzle.LegacyDatabaseDeleteOld", {
                size: formatBytes(source.sourceSizeBytes),
              })}
            </Button>
          ) : (
            <>
              <Text size="sm">
                {t("Puzzle.LegacyDatabaseConversionInfo", {
                  target: info?.targetPath ?? source.targetPath,
                  required: info ? formatBytes(info.estimatedRequiredBytes) : t("Common.Loading"),
                })}
                {durationMinutes !== null &&
                  ` ${t("Puzzle.LegacyDatabaseDuration", { minutes: durationMinutes })}`}
              </Text>
              {infoError && (
                <Text size="sm" c="red">
                  {t("Puzzle.ConversionFailed", {
                    source: source.sourcePath,
                    error: infoError,
                  })}
                </Text>
              )}
              {source.conversionInProgress ? (
                <Text size="sm">{t("Puzzle.LegacyDatabaseConversionRunning")}</Text>
              ) : conversionId ? (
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
                <Button
                  size="xs"
                  w="fit-content"
                  disabled={!info}
                  onClick={convert}
                >
                  {recommended
                    ? t("Puzzle.LegacyDatabaseConvertRecommended")
                    : t("Puzzle.ConvertLegacyDatabase")}
                </Button>
              )}
            </>
          )}
          <Text size="xs" c="dimmed">
            {t("Puzzle.LegacyDatabaseSourcePreserved")}
          </Text>
        </Stack>
      </Alert>
      <ConfirmModal
        title={t("Puzzle.LegacyDatabaseDeleteTitle")}
        description={t("Puzzle.LegacyDatabaseDeleteDescription", {
          path: source.sourcePath,
          size: formatBytes(source.sourceSizeBytes),
        })}
        opened={deleteConfirmationOpened}
        onClose={() => setDeleteConfirmationOpened(false)}
        onConfirm={() => void deleteSource()}
        confirmLabel={t("Puzzle.LegacyDatabaseDeleteOld", {
          size: formatBytes(source.sourceSizeBytes),
        })}
      />
    </>
  );
}
