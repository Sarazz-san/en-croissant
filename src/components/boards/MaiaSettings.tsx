import { Alert, Button, Group, Select, Stack, TextInput } from "@mantine/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { commands } from "@/bindings";
import { getAvailableMaiaLevels, type MaiaSettings as MaiaPreferences } from "@/utils/maia";

export function MaiaSettings({
  settings,
  setSettings,
  onLevelsChange,
  engineStatus,
  unsupportedMatch,
}: {
  settings: MaiaPreferences;
  setSettings: React.Dispatch<React.SetStateAction<MaiaPreferences>>;
  onLevelsChange: (levels: number[]) => void;
  engineStatus: "loading" | "available" | "missing";
  unsupportedMatch: boolean;
}) {
  const { t } = useTranslation();
  const [folderError, setFolderError] = useState<string | null>(null);
  const [availableLevels, setAvailableLevels] = useState<number[]>([]);

  useEffect(() => {
    let active = true;
    commands
      .getMaiaWeights(settings.weightsDirectory || null)
      .then((result) => {
        if (!active) return;
        if (result.status === "ok") {
          const levels = getAvailableMaiaLevels(result.data.levels);
          setAvailableLevels(levels);
          onLevelsChange(levels);
          setFolderError(null);
          if (!settings.weightsDirectory && result.data.directory) {
            setSettings((current) => ({ ...current, weightsDirectory: result.data.directory }));
          }
        } else {
          setAvailableLevels([]);
          onLevelsChange([]);
          setFolderError(result.error);
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        setAvailableLevels([]);
        onLevelsChange([]);
        setFolderError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      active = false;
    };
  }, [settings.weightsDirectory, setSettings, onLevelsChange]);

  async function chooseWeightsDirectory() {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected !== "string") return;
      setSettings((current) => ({ ...current, weightsDirectory: selected }));
    } catch (error) {
      setFolderError(error instanceof Error ? error.message : String(error));
    }
  }

  const messages: string[] = [];
  if (engineStatus === "loading") messages.push(t("Board.Maia.CheckingLc0"));
  if (engineStatus === "missing") messages.push(t("Board.Maia.Lc0Missing"));
  if (folderError) messages.push(t("Board.Maia.WeightsFolderError", { error: folderError }));
  if (!folderError && !settings.weightsDirectory)
    messages.push(t("Board.Maia.SelectWeightsFolder"));
  if (!folderError && settings.weightsDirectory && availableLevels.length === 0) {
    messages.push(t("Board.Maia.NoLevels"));
  }

  return (
    <Stack>
      <Group align="end" wrap="nowrap">
        <TextInput
          label={t("Board.Maia.WeightsFolder")}
          value={settings.weightsDirectory}
          readOnly
          style={{ flex: 1 }}
        />
        <Button variant="default" onClick={chooseWeightsDirectory}>
          {t("Board.Maia.Browse")}
        </Button>
      </Group>
      <Select
        label={t("Board.Maia.Variety")}
        data={[
          { value: "weak", label: t("Board.Maia.VarietyWeak") },
          { value: "normal", label: t("Board.Maia.VarietyNormal") },
          { value: "strong", label: t("Board.Maia.VarietyStrong") },
        ]}
        value={settings.variety}
        onChange={(value) => {
          if (value === "weak" || value === "normal" || value === "strong") {
            setSettings((current) => ({ ...current, variety: value }));
          }
        }}
        allowDeselect={false}
      />
      {messages.length > 0 && (
        <Alert color="yellow" title={t("Board.Maia.Requirements")}>
          {messages.join(" ")}
        </Alert>
      )}
      {unsupportedMatch && (
        <Alert color="red" title={t("Board.Maia.UnsupportedTitle")}>
          {t("Board.Maia.UnsupportedMatch")}
        </Alert>
      )}
    </Stack>
  );
}
