import { Alert, Button, Group, NumberInput, Select, Stack, Text } from "@mantine/core";
import { IconExternalLink, IconLogin, IconLogout } from "@tabler/icons-react";
import { useAtomValue } from "jotai";
import { useLocalStorage } from "@mantine/hooks";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands, type LichessReserveSettings, type LichessSyncStatus } from "@/bindings";
import { lichessPuzzleAngles, type PuzzleAngleCategory, findPuzzleAngle } from "./puzzleAngles";
import { puzzleSourceFamily } from "./puzzleSource";

function ReserveSettingsControls({
  settings,
  onSync,
  onChange,
}: {
  settings: LichessReserveSettings | null;
  onSync: () => Promise<LichessSyncStatus | null>;
  onChange: (targetSize: number, refillThreshold: number) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [syncing, setSyncing] = useState(false);
  const [targetSize, setTargetSize] = useState(settings?.targetSize ?? 200);
  const [refillThreshold, setRefillThreshold] = useState(settings?.refillThreshold ?? 50);

  return (
    <Group grow align="end">
      <NumberInput
        label={t("Puzzle.Lichess.ReserveSize")}
        min={1}
        max={1000}
        value={targetSize}
        onChange={(value) => setTargetSize(typeof value === "number" ? value : targetSize)}
      />
      <NumberInput
        label={t("Puzzle.Lichess.RefillThreshold")}
        min={0}
        max={targetSize}
        value={refillThreshold}
        onChange={(value) =>
          setRefillThreshold(typeof value === "number" ? value : refillThreshold)
        }
      />
      <Button
        loading={syncing}
        onClick={async () => {
          setSyncing(true);
          await onChange(targetSize, refillThreshold);
          await onSync();
          setSyncing(false);
        }}
      >
        {t("Puzzle.Lichess.SyncNow")}
      </Button>
    </Group>
  );
}

export default function LichessPuzzleControls({
  id,
  onAngleChange,
  onDifficultyChange,
  angle,
  difficulty,
  color,
  onColorChange,
  onResetSession,
  onAccountChange,
  syncStatus,
  syncFailed,
  reserveSettings,
  onSync,
  onReserveSettingsChange,
}: {
  id: string;
  onAngleChange: (angle: string) => void;
  onDifficultyChange: (difficulty: string) => void;
  angle: string;
  difficulty: string;
  color: string | null;
  onColorChange: (color: string | null) => void;
  onResetSession: () => void;
  onAccountChange: (account: string) => void;
  syncStatus: LichessSyncStatus | null;
  syncFailed: boolean;
  reserveSettings: LichessReserveSettings | null;
  onSync: () => Promise<LichessSyncStatus | null>;
  onReserveSettingsChange: (targetSize: number, refillThreshold: number) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [username, setUsername] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const source = useAtomValue(puzzleSourceFamily(id));
  const [cachedAccount] = useLocalStorage({ key: "lichess-account", defaultValue: "anonymous" });

  useEffect(() => {
    if (source !== "lichess") return;
    void commands.getAccountStatus().then((result) => {
      if (result.status === "ok") {
        setConnected(result.data.connected);
        setUsername(result.data.username);
      } else if (cachedAccount !== "anonymous") {
        setConnected(true);
        setUsername(cachedAccount);
      }
    });
  }, [cachedAccount, source]);

  async function login() {
    setBusy(true);
    const result = await commands.startLogin();
    setBusy(false);
    if (result.status !== "ok") return;
    setPending(true);
    for (let attempt = 0; attempt < 180; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const status = await commands.getAccountStatus();
      if (status.status === "ok" && status.data.connected) {
        setConnected(true);
        setUsername(status.data.username);
        onAccountChange(status.data.username ?? "anonymous");
        onResetSession();
        setPending(false);
        return;
      }
    }
    setPending(false);
  }

  async function logout() {
    setBusy(true);
    await commands.revokeToken();
    setBusy(false);
    setConnected(false);
    setUsername(null);
    onAccountChange("anonymous");
    onResetSession();
  }

  if (connected === null) return null;
  if (!connected) {
    return (
      <Alert title={t("Puzzle.Lichess.ConnectionRequired")}>
        <Stack gap="xs">
          <Text size="sm">{t("Puzzle.Lichess.PermissionExplanation")}</Text>
          <Group>
            <Button leftSection={<IconLogin size="1rem" />} onClick={login} loading={busy}>
              {t("Puzzle.Lichess.Login")}
            </Button>
            {pending && (
              <Button variant="subtle" onClick={() => void commands.cancelLogin()}>
                {t("Puzzle.Lichess.Cancel")}
              </Button>
            )}
          </Group>
        </Stack>
      </Alert>
    );
  }

  const angleCategoryLabels: Record<PuzzleAngleCategory, string> = {
    recommended: t("Puzzle.Lichess.AngleCategory.recommended"),
    phases: t("Puzzle.Lichess.AngleCategory.phases"),
    motifs: t("Puzzle.Lichess.AngleCategory.motifs"),
    advantage: t("Puzzle.Lichess.AngleCategory.advantage"),
    mate: t("Puzzle.Lichess.AngleCategory.mate"),
    special: t("Puzzle.Lichess.AngleCategory.special"),
    goals: t("Puzzle.Lichess.AngleCategory.goals"),
    length: t("Puzzle.Lichess.AngleCategory.length"),
    origin: t("Puzzle.Lichess.AngleCategory.origin"),
    openings: t("Puzzle.Lichess.AngleCategory.openings"),
  };
  const difficultyOptions = [
    { value: "easiest", label: t("Puzzle.Lichess.Difficulty.Easiest") },
    { value: "easier", label: t("Puzzle.Lichess.Difficulty.Easier") },
    { value: "normal", label: t("Puzzle.Lichess.Difficulty.Normal") },
    { value: "harder", label: t("Puzzle.Lichess.Difficulty.Harder") },
    { value: "hardest", label: t("Puzzle.Lichess.Difficulty.Hardest") },
  ];
  const specialAngleLabels: Record<string, string> = {
    mix: t("Puzzle.Lichess.Angle.Mix"),
    healthyMix: t("Puzzle.Lichess.Angle.HealthyMix"),
    opening: t("Puzzle.Lichess.Angle.Opening"),
  };
  const angleGroups = (
    [
      "recommended",
      "phases",
      "motifs",
      "advantage",
      "mate",
      "special",
      "goals",
      "length",
      "origin",
      "openings",
    ] as PuzzleAngleCategory[]
  ).map((category) => ({
    group: angleCategoryLabels[category],
    items: lichessPuzzleAngles
      .filter((item) => item.category === category)
      .map((item) => ({ value: item.value, label: specialAngleLabels[item.value] ?? item.label })),
  }));
  const safeAngle = findPuzzleAngle(angle)?.value ?? "mix";

  return (
    <Stack gap="xs">
      <Text size="sm">{t("Puzzle.Lichess.ConnectedAs", { username })}</Text>
      <Group grow>
        <Select
          label={t("Puzzle.Lichess.Angle")}
          value={safeAngle}
          data={angleGroups}
          searchable
          onChange={(value) => onAngleChange(findPuzzleAngle(value)?.value ?? "mix")}
        />
        <Select
          label={t("Puzzle.Lichess.Difficulty")}
          value={difficulty}
          data={difficultyOptions}
          onChange={(value) => onDifficultyChange(value ?? "normal")}
        />
        <Select
          label={t("Puzzle.Lichess.Color")}
          value={color ?? "both"}
          data={[
            { value: "both", label: t("Puzzle.Lichess.ColorBoth") },
            { value: "white", label: t("Puzzle.Lichess.ColorWhite") },
            { value: "black", label: t("Puzzle.Lichess.ColorBlack") },
          ]}
          onChange={(value) => onColorChange(value === "white" || value === "black" ? value : null)}
        />
      </Group>
      <Group>
        <Button
          leftSection={<IconExternalLink size="1rem" />}
          variant="subtle"
          onClick={() => void openUrl("https://lichess.org/training/dashboard/30/dashboard")}
        >
          {t("Puzzle.Lichess.Statistics")}
        </Button>
        <Button
          leftSection={<IconLogout size="1rem" />}
          variant="subtle"
          onClick={logout}
          loading={busy}
        >
          {t("Puzzle.Lichess.Logout")}
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        {t("Puzzle.Lichess.ReserveStatus", {
          reserve: syncStatus?.reserveCount ?? 0,
          pending: syncStatus?.pendingCount ?? 0,
          rating:
            syncStatus?.lastConfirmedRating == null
              ? t("Puzzle.Lichess.RatingPending")
              : t("Puzzle.Lichess.RatingConfirmed"),
          network: syncFailed ? t("Puzzle.Lichess.Offline") : "",
        })}
      </Text>
      <ReserveSettingsControls
        key={
          reserveSettings
            ? `${reserveSettings.targetSize}-${reserveSettings.refillThreshold}`
            : "defaults"
        }
        settings={reserveSettings}
        onChange={onReserveSettingsChange}
        onSync={onSync}
      />
    </Stack>
  );
}
