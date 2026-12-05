import { Alert, Button, Group, Select, Stack, Text } from "@mantine/core";
import { IconExternalLink, IconLogin, IconLogout } from "@tabler/icons-react";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands } from "@/bindings";
import { puzzleSourceFamily } from "./puzzleSource";

export default function LichessPuzzleControls({
  id,
  onHelpUsed,
  onAngleChange,
  onDifficultyChange,
}: {
  id: string;
  onHelpUsed: () => void;
  onAngleChange: (angle: string) => void;
  onDifficultyChange: (difficulty: string) => void;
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

  return (
    <Stack gap="xs">
      <Text size="sm">{t("Puzzle.Lichess.ConnectedAs", { username })}</Text>
      <Group grow>
        <Select
          label={t("Puzzle.Lichess.Angle")}
          defaultValue="mix"
          data={["mix", "mate", "advantage", "crushing", "endgame"]}
          onChange={(value) => onAngleChange(value ?? "mix")}
        />
        <Select
          label={t("Puzzle.Lichess.Difficulty")}
          defaultValue="normal"
          data={["easiest", "easier", "normal", "harder", "hardest"]}
          onChange={(value) => onDifficultyChange(value ?? "normal")}
        />
      </Group>
      <Group>
        <Button variant="subtle" onClick={onHelpUsed}>
          {t("Puzzle.Lichess.MarkHelp")}
        </Button>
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
