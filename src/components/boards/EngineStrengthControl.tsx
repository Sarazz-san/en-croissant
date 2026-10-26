import { Group, Slider, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";

export const DEFAULT_ENGINE_STRENGTH_ELO = 1800;

export function EngineStrengthControl({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const { t } = useTranslation();
  const strength = Math.min(3200, Math.max(400, value));

  return (
    <Stack gap="xs">
      <Group justify="space-between" mb="xs">
        <Text size="sm" fw="bold">
          {t("Board.Opponent.Strength")}
        </Text>
        <Text size="sm">{t("Board.Opponent.StrengthElo", { elo: strength })}</Text>
      </Group>
      <Slider
        min={400}
        max={3200}
        step={100}
        value={strength}
        onChange={onChange}
        aria-label={t("Board.Opponent.Strength")}
        marks={[
          { value: 400, label: "400" },
          { value: 1800, label: "1800" },
          { value: 3200, label: "3200" },
        ]}
      />
      <Text size="xs" c="dimmed">
        {t("Board.Opponent.StrengthHint")}
      </Text>
    </Stack>
  );
}
