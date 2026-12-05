import { Alert, Button, Group, Select, Stack, Text } from "@mantine/core";
import { IconExternalLink, IconLogin, IconLogout } from "@tabler/icons-react";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands } from "@/bindings";
import { lichessPuzzleAngles, type PuzzleAngleCategory, findPuzzleAngle } from "./puzzleAngles";
import { puzzleSourceFamily } from "./puzzleSource";

export default function LichessPuzzleControls({
  id,
  onAngleChange,
  onDifficultyChange,
  angle,
  difficulty,
  color,
  onColorChange,
  onResetSession,
}: {
  id: string;
  onAngleChange: (angle: string) => void;
  onDifficultyChange: (difficulty: string) => void;
  angle: string;
  difficulty: string;
  color: string | null;
  onColorChange: (color: string | null) => void;
  onResetSession: () => void;
}) {
  const { t } = useTranslation();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [username, setUsername] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const source = useAtomValue(puzzleSourceFamily(id));

  useEffect(() => {
    if (source !== "lichess") return;
    void commands.getAccountStatus().then((result) => {
      if (result.status === "ok") {
        setConnected(result.data.connected);
        setUsername(result.data.username);
      }
    });
  }, [source]);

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
    group: t(`Puzzle.Lichess.AngleCategory.${category}`),
    items: lichessPuzzleAngles
      .filter((item) => item.category === category)
      .map((item) => ({ value: item.value, label: item.label })),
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
          data={["easiest", "easier", "normal", "harder", "hardest"]}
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
    </Stack>
  );
}
