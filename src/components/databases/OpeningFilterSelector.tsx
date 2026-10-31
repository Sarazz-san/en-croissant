import { Select, Stack, Text } from "@mantine/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { OpeningCatalogEntry, OpeningFilter, Sides } from "@/bindings";
import { groupOpeningCatalog } from "@/utils/openingStart";

export function OpeningFilterSelector({
  catalog,
  loading,
  error,
  value,
  sides,
  onChange,
  onSidesChange,
}: {
  catalog: OpeningCatalogEntry[] | undefined;
  loading: boolean;
  error: unknown;
  value: OpeningFilter | null;
  sides: Sides | null | undefined;
  onChange: (selection: OpeningFilter | null) => void;
  onSidesChange: (sides: Sides) => void;
}) {
  const { t } = useTranslation();
  const families = useMemo(() => groupOpeningCatalog(catalog ?? []), [catalog]);
  const selectedFamily = families.find((family) => family.name === value?.family);
  const familyOptions = families.map((family) => ({
    value: family.name,
    label: `${family.name} (${family.ecoCodes.join(", ")})`,
  }));
  const variantOptions = (catalog ?? [])
    .filter((opening) => opening.family === selectedFamily?.name && opening.variant !== null)
    .map((opening) => ({
      value: opening.id,
      label: `${opening.variant} (${opening.eco})`,
    }));

  if (error) {
    return (
      <Text size="sm" c="red">
        {t("Databases.Game.Filters.OpeningCatalogError", {
          defaultValue: "Could not load the opening catalogue.",
        })}
      </Text>
    );
  }

  return (
    <Stack gap="sm">
      <Select
        label={t("Databases.Game.Filters.OpeningFamily", { defaultValue: "Opening family" })}
        placeholder={t("Databases.Game.Filters.SelectOpening", {
          defaultValue: "Search by name or ECO code",
        })}
        searchable
        clearable
        data={familyOptions}
        value={value?.family ?? null}
        onChange={(family) => onChange(family ? { family, openingId: "" } : null)}
        disabled={loading}
        comboboxProps={{ withinPortal: false }}
      />
      {value && selectedFamily && (
        <Select
          label={t("Databases.Game.Filters.OpeningVariant", {
            defaultValue: "Opening variation",
          })}
          placeholder={t("Databases.Game.Filters.AllOpeningVariants", {
            defaultValue: "All variants in family",
          })}
          searchable
          clearable
          data={variantOptions}
          value={value.openingId || null}
          onChange={(openingId) => onChange({ ...value, openingId: openingId ?? "" })}
          comboboxProps={{ withinPortal: false }}
        />
      )}
      <Select
        label={t("Databases.Game.Filters.OpeningPlayerColor", {
          defaultValue: "Player color",
        })}
        data={[
          {
            value: "WhiteBlack",
            label: t("Fen.White", { defaultValue: "White" }),
          },
          {
            value: "BlackWhite",
            label: t("Fen.Black", { defaultValue: "Black" }),
          },
          {
            value: "Any",
            label: t("Databases.Game.Filters.AnyColor", { defaultValue: "Either color" }),
          },
        ]}
        value={sides ?? "WhiteBlack"}
        onChange={(next) => {
          if (next === "WhiteBlack" || next === "BlackWhite" || next === "Any") {
            onSidesChange(next);
          }
        }}
        comboboxProps={{ withinPortal: false }}
      />
      <Text size="xs" c="dimmed">
        {t("Databases.Game.Filters.OpeningPlayerColorHint", {
          defaultValue: "Color applies to Player 1 when a player is selected.",
        })}
      </Text>
    </Stack>
  );
}
