import { Divider, NumberInput, SegmentedControl, Stack, Text } from "@mantine/core";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { EnginesSelect } from "./EnginesSelect";
import { enginesAtom } from "@/state/atoms";
import type { LocalEngine } from "@/utils/engines";
import { DEFAULT_GOOD_MOVE_DEPTH, DEFAULT_GOOD_MOVE_THRESHOLD } from "@/utils/goodMoves";

export type GameAssistantMode = "none" | "goodMoves" | "handBrain";
export type GoodMovesTrigger = "automatic" | "onDemand";

export type GoodMovesSettingsValue = {
  mode: GameAssistantMode;
  trigger: GoodMovesTrigger;
  threshold: number;
  depth: number;
  engineId: string | null;
};

export const gameAssistantSettingsAtom = atomWithStorage<GoodMovesSettingsValue>(
  "game-assistant-settings",
  {
    mode: "none",
    trigger: "automatic",
    threshold: DEFAULT_GOOD_MOVE_THRESHOLD,
    depth: DEFAULT_GOOD_MOVE_DEPTH,
    engineId: null,
  },
);

export function GoodMovesSettings({
  defaultEngine,
  disabled,
}: {
  defaultEngine: LocalEngine | null;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [settings, setSettings] = useAtom(gameAssistantSettingsAtom);
  const allEngines = useAtomValue(enginesAtom);
  const selectedEngine =
    allEngines?.find(
      (engine): engine is LocalEngine =>
        engine.type === "local" && engine.id === (settings.engineId ?? defaultEngine?.id),
    ) ?? null;

  return (
    <Stack gap="sm">
      <Divider variant="dashed" label={t("Board.Opponent.Assistance")} />
      <SegmentedControl
        value={settings.mode}
        disabled={disabled}
        onChange={(mode) => {
          if (mode === "none" || mode === "goodMoves" || mode === "handBrain") {
            setSettings((prev) => ({ ...prev, mode }));
          }
        }}
        data={[
          { value: "none", label: t("Board.Opponent.NoAssistance") },
          { value: "goodMoves", label: t("Board.Opponent.GoodMoves") },
          { value: "handBrain", label: t("Board.Opponent.BrainHand") },
        ]}
      />
      {settings.mode !== "none" && (
        <Stack>
          <Text size="sm" c="dimmed">
            {settings.mode === "goodMoves"
              ? t("Board.Opponent.GoodMovesHint")
              : t("Board.Opponent.BrainHandHint")}
          </Text>
          <EnginesSelect
            engine={selectedEngine}
            disabled={disabled}
            setEngine={(engine) =>
              setSettings((prev) => ({ ...prev, engineId: engine?.id ?? null }))
            }
          />
          <SegmentedControl
            value={settings.trigger}
            disabled={disabled}
            onChange={(trigger) =>
              setSettings((prev) => ({
                ...prev,
                trigger: trigger === "onDemand" ? "onDemand" : "automatic",
              }))
            }
            data={[
              { value: "automatic", label: t("Board.Opponent.AssistanceAutomatic") },
              { value: "onDemand", label: t("Board.Opponent.AssistanceOnDemand") },
            ]}
          />
          {settings.mode === "goodMoves" && (
            <NumberInput
              label={t("Board.Opponent.GoodMovesThreshold")}
              min={0}
              max={50}
              step={1}
              value={settings.threshold}
              disabled={disabled}
              onChange={(value) => {
                if (typeof value === "number" && Number.isFinite(value)) {
                  setSettings((prev) => ({
                    ...prev,
                    threshold: Math.max(0, Math.min(50, value)),
                  }));
                }
              }}
            />
          )}
          <NumberInput
            label={t("Board.Opponent.GoodMovesDepth")}
            description={t("Board.Opponent.GoodMovesDepthHint")}
            min={12}
            max={24}
            step={1}
            value={settings.depth}
            disabled={disabled}
            onChange={(value) => {
              if (typeof value === "number" && Number.isFinite(value)) {
                setSettings((prev) => ({
                  ...prev,
                  depth: Math.max(12, Math.min(24, Math.trunc(value))),
                }));
              }
            }}
          />
        </Stack>
      )}
    </Stack>
  );
}
