import {
  Alert,
  Button,
  Center,
  Group,
  Loader,
  NumberInput,
  Paper,
  Select,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertCircle, IconLogout, IconRefresh, IconPuzzle } from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { commands, type LichessAccountStatus, type PuzzleDashboard } from "@/bindings";

export type ThemeRow = {
  key: string;
  label: string;
  performance: number;
  attempts: number;
};

export function readableTheme(key: string): string {
  return key
    .replaceAll(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll(/[-_]/g, " ")
    .replace(/^./, (character) => character.toUpperCase());
}

export function rankThemes(
  dashboard: PuzzleDashboard,
  translate: (key: string, fallback: string) => string,
): ThemeRow[] {
  return Object.entries(dashboard.themes)
    .flatMap(([key, value]) =>
      value
        ? [
            {
              key,
              label: translate(`LichessPuzzle.theme.${key}`, value.theme || readableTheme(key)),
              performance: value.results.performance,
              attempts: value.results.nb,
            },
          ]
        : [],
    )
    .sort(
      (left, right) =>
        left.performance - right.performance || left.label.localeCompare(right.label),
    );
}

function isResult<T>(result: { status: string }): result is { status: "ok"; data: T } {
  return result.status === "ok";
}

export default function LichessPuzzleDashboard({ embedded = false }: { embedded?: boolean }) {
  const { t } = useTranslation();
  const [account, setAccount] = useState<LichessAccountStatus | null>(null);
  const [dashboard, setDashboard] = useState<PuzzleDashboard | null>(null);
  const [days, setDays] = useState("30");
  const [minimumAttempts, setMinimumAttempts] = useState<number | string>(5);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loginPending, setLoginPending] = useState(false);
  const pollLogin = useRef(true);

  const loadAccount = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await commands.getAccountStatus();
    if (isResult<LichessAccountStatus>(result)) setAccount(result.data);
    else setError(result.error);
    setLoading(false);
  }, []);

  const loadDashboard = useCallback(async () => {
    if (!account?.connected) return;
    setBusy(true);
    setError(null);
    const result = await commands.getDashboard(Number(days));
    if (isResult<PuzzleDashboard>(result)) setDashboard(result.data);
    else setError(result.error);
    setBusy(false);
  }, [account?.connected, days]);

  // These effects are the initial synchronization with the Rust-backed session.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => void loadAccount(), [loadAccount]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => void loadDashboard(), [loadDashboard]);
  useEffect(
    () => () => {
      pollLogin.current = false;
      void commands.cancelLogin();
    },
    [],
  );

  const rows = useMemo(
    () =>
      dashboard ? rankThemes(dashboard, (key, fallback) => t(key, { defaultValue: fallback })) : [],
    [dashboard, minimumAttempts, t],
  );
  const weakest = rows.filter((row) => row.attempts >= (Number(minimumAttempts) || 5)).slice(0, 3);

  const connect = async () => {
    setBusy(true);
    setError(null);
    const result = await commands.startLogin();
    if (!isResult<null>(result)) setError(result.error);
    setBusy(false);
    if (isResult<null>(result)) {
      setLoginPending(true);
      setError(t("LichessPuzzle.loginPending"));
      pollLogin.current = true;
      for (let attempt = 0; attempt < 180 && pollLogin.current; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const status = await commands.getAccountStatus();
        if (isResult<LichessAccountStatus>(status) && status.data.connected) {
          setAccount(status.data);
          setLoginPending(false);
          setError(null);
          break;
        }
      }
      setLoginPending(false);
    }
  };

  const cancel = async () => {
    pollLogin.current = false;
    setLoginPending(false);
    await commands.cancelLogin();
  };

  const disconnect = async () => {
    setBusy(true);
    const result = await commands.revokeToken();
    if (isResult<null>(result)) {
      setAccount({ connected: false, username: null });
      setDashboard(null);
    } else setError(result.error);
    setBusy(false);
  };

  if (loading)
    return (
      <Center h="100%">
        <Loader aria-label={t("LichessPuzzle.loading")} />
      </Center>
    );

  return (
    <Stack p={embedded ? "md" : "xl"} gap="lg" maw={1100} w="100%" mx="auto">
      <Group justify="space-between">
        <Group>
          <IconPuzzle size="2rem" />
          <Title order={1}>{t("LichessPuzzle.title")}</Title>
        </Group>
        {account?.connected && (
          <Button
            leftSection={<IconLogout size="1rem" />}
            variant="subtle"
            onClick={disconnect}
            loading={busy}
          >
            {t("LichessPuzzle.logout")}
          </Button>
        )}
      </Group>
      {!account?.connected ? (
        <Paper withBorder p="xl">
          <Stack>
            <Text>{t("LichessPuzzle.loginExplanation")}</Text>
            <Group>
              <Button onClick={connect} loading={busy && !loginPending}>
                {t("LichessPuzzle.login")}
              </Button>
              {loginPending && (
                <Button variant="subtle" onClick={cancel}>
                  {t("LichessPuzzle.cancel")}
                </Button>
              )}
            </Group>
          </Stack>
        </Paper>
      ) : (
        <>
          <Group justify="space-between" align="end">
            <Text>{t("LichessPuzzle.connectedAs", { username: account.username })}</Text>
            <Group>
              <Select
                label={t("LichessPuzzle.period")}
                value={days}
                onChange={(value) => setDays(value ?? "30")}
                data={["7", "30", "90"]}
                w={100}
              />
              <NumberInput
                label={t("LichessPuzzle.minimumAttempts")}
                value={minimumAttempts}
                onChange={setMinimumAttempts}
                min={1}
                w={130}
              />
              <Button
                variant="light"
                leftSection={<IconRefresh size="1rem" />}
                onClick={loadDashboard}
                loading={busy}
              >
                {t("LichessPuzzle.retry")}
              </Button>
            </Group>
          </Group>
          {error && (
            <Alert color="red" icon={<IconAlertCircle />} title={t("Common.Error")}>
              {error === "SESSION_EXPIRED"
                ? t("LichessPuzzle.sessionExpired")
                : error === "RATE_LIMITED"
                  ? t("LichessPuzzle.rateLimited")
                  : t("LichessPuzzle.networkError")}
            </Alert>
          )}
          {dashboard && (
            <>
              <Paper withBorder p="lg">
                <Text size="sm" c="dimmed">
                  {t("LichessPuzzle.globalPerformance")}
                </Text>
                <Title order={2}>{dashboard.global.performance}</Title>
                <Text>{t("LichessPuzzle.attempts", { count: dashboard.global.nb })}</Text>
              </Paper>
              <Table striped highlightOnHover withTableBorder>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t("LichessPuzzle.theme")}</Table.Th>
                    <Table.Th>{t("LichessPuzzle.performance")}</Table.Th>
                    <Table.Th>{t("LichessPuzzle.attemptsLabel")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rows.map((row) => (
                    <Table.Tr
                      key={row.key}
                      bg={
                        weakest.some((weak) => weak.key === row.key)
                          ? "var(--mantine-color-red-light)"
                          : undefined
                      }
                    >
                      <Table.Td>{row.label}</Table.Td>
                      <Table.Td>
                        {row.attempts >= (Number(minimumAttempts) || 5)
                          ? row.performance
                          : t("LichessPuzzle.notEnoughData")}
                      </Table.Td>
                      <Table.Td>{row.attempts}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </>
          )}
        </>
      )}
    </Stack>
  );
}
