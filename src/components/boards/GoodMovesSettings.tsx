import { Divider, NumberInput, SegmentedControl, Stack, Text } from "@mantine/core";
import { useAtom, useAtomValue } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { enginesAtom } from "@/state/atoms";
import { createZodStorage } from "@/state/utils";
import {
  DEFAULT_GAME_ASSISTANT_SETTINGS,
  hasPlayerAssistance,
  normalizeGameAssistantSettings,
  type AssistancePlayerLabel,
  resolvePlayerAssistance,
  updatePlayerAssistance,
  type GameAssistantSettingsValue,
  type PlayerAssistance,
  type PlayerSlot,
} from "@/utils/playerAssistance";
import type { LocalEngine } from "@/utils/engines";
import { EnginesSelect } from "./EnginesSelect";

export type { GameAssistantMode, GoodMovesTrigger } from "@/utils/playerAssistance";

const gameAssistantSettingsSchema: z.ZodType<GameAssistantSettingsValue, z.ZodTypeDef, unknown> = z
  .unknown()
  .transform(normalizeGameAssistantSettings);

export const gameAssistantSettingsAtom = atomWithStorage<GameAssistantSettingsValue>(
  "game-assistant-settings",
  DEFAULT_GAME_ASSISTANT_SETTINGS,
  createZodStorage(gameAssistantSettingsSchema, localStorage),
);

const modeOptions = [{ value: "none" }, { value: "goodMoves" }, { value: "handBrain" }] as const;

function PlayerAssistanceControl({
  slot,
  playerLabel,
  value,
  onChange,
}: {
  slot: PlayerSlot;
  playerLabel: AssistancePlayerLabel;
  value: PlayerAssistance;
  onChange: (slot: PlayerSlot, value: PlayerAssistance) => void;
}) {
  const { t } = useTranslation();
  const playerName =
    playerLabel.type === "name"
      ? playerLabel.name
      : playerLabel.type === "color"
        ? playerLabel.color === "white"
          ? t("Board.Opponent.White")
          : t("Board.Opponent.Black")
        : t("Board.Opponent.PlayerNumber", { number: playerLabel.number });

  return (
    <Stack gap="xs">
      <Text size="sm" fw="bold">
        {t("Board.Opponent.AssistanceForPlayer", {
          player: playerName,
        })}
      </Text>
      <SegmentedControl
        value={value.mode}
        onChange={(mode) => {
          if (mode === "none" || mode === "goodMoves" || mode === "handBrain") {
            onChange(slot, { ...value, mode });
          }
        }}
        data={modeOptions.map(({ value: mode }) => ({
          value: mode,
          label:
            mode === "none"
              ? t("Board.Opponent.NoAssistance")
              : mode === "goodMoves"
                ? t("Board.Opponent.GoodMoves")
                : t("Board.Opponent.BrainHand"),
        }))}
      />
      {value.mode !== "none" && (
        <>
          <Text size="sm" c="dimmed">
            {value.mode === "goodMoves"
              ? t("Board.Opponent.GoodMovesHint")
              : t("Board.Opponent.BrainHandHint")}
          </Text>
          <SegmentedControl
            value={value.trigger}
            onChange={(trigger) =>
              onChange(slot, {
                ...value,
                trigger: trigger === "onDemand" ? "onDemand" : "automatic",
              })
            }
            data={[
              { value: "automatic", label: t("Board.Opponent.AssistanceAutomatic") },
              { value: "onDemand", label: t("Board.Opponent.AssistanceOnDemand") },
            ]}
          />
        </>
      )}
    </Stack>
  );
}

export function GoodMovesSettings({
  defaultEngine,
  player1IsHuman,
  player2IsHuman,
  player1Label,
  player2Label,
}: {
  defaultEngine: LocalEngine | null;
  player1IsHuman: boolean;
  player2IsHuman: boolean;
  player1Label: AssistancePlayerLabel;
  player2Label: AssistancePlayerLabel;
}) {
  const { t } = useTranslation();
  const [settings, setSettings] = useAtom(gameAssistantSettingsAtom);
  const allEngines = useAtomValue(enginesAtom);
  const players = resolvePlayerAssistance(settings, player1IsHuman, player2IsHuman);
  const hasAssistance = hasPlayerAssistance(players);
  const selectedEngine =
    allEngines?.find(
      (engine): engine is LocalEngine =>
        engine.type === "local" && engine.id === (settings.engineId ?? defaultEngine?.id),
    ) ?? null;

  function updatePlayer(slot: PlayerSlot, value: PlayerAssistance) {
    setSettings((previous) =>
      updatePlayerAssistance(previous, slot, value, player1IsHuman, player2IsHuman),
    );
  }

  return (
    <Stack gap="sm">
      <Divider variant="dashed" label={t("Board.Opponent.Assistance")} />
      {player1IsHuman && (
        <PlayerAssistanceControl
          slot="player1"
          playerLabel={player1Label}
          value={players.player1}
          onChange={updatePlayer}
        />
      )}
      {player2IsHuman && (
        <PlayerAssistanceControl
          slot="player2"
          playerLabel={player2Label}
          value={players.player2}
          onChange={updatePlayer}
        />
      )}
      {hasAssistance && (
        <Stack>
          <EnginesSelect
            engine={selectedEngine}
            setEngine={(engine) =>
              setSettings((previous) => ({
                ...previous,
                engineId: engine?.id ?? null,
              }))
            }
          />
          <NumberInput
            label={t("Board.Opponent.GoodMovesThreshold")}
            min={0}
            max={50}
            step={1}
            value={settings.threshold}
            onChange={(value) => {
              if (typeof value === "number" && Number.isFinite(value)) {
                setSettings((previous) => ({
                  ...previous,
                  threshold: Math.max(0, Math.min(50, value)),
                }));
              }
            }}
          />
          <NumberInput
            label={t("Board.Opponent.GoodMovesDepth")}
            description={t("Board.Opponent.GoodMovesDepthHint")}
            min={12}
            max={24}
            step={1}
            value={settings.depth}
            onChange={(value) => {
              if (typeof value === "number" && Number.isFinite(value)) {
                setSettings((previous) => ({
                  ...previous,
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
