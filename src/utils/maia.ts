import { z } from "zod";

export const MAIA_LEVELS = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900] as const;
export const MAIA_VARIETIES = ["weak", "normal", "strong"] as const;

export const maiaSettingsSchema = z
    .object({
        weightsDirectory: z.string().catch(""),
        variety: z.enum(MAIA_VARIETIES).catch("normal"),
    })
    .catch({ weightsDirectory: "", variety: "normal" })
    .transform((settings) => ({
        weightsDirectory: settings.weightsDirectory,
        variety: settings.variety,
    }));

export type MaiaSettings = z.infer<typeof maiaSettingsSchema>;
export type MaiaVariety = (typeof MAIA_VARIETIES)[number];

export function getAvailableMaiaLevels(levels: readonly number[]): number[] {
    const available = new Set(levels);
    return MAIA_LEVELS.filter((level) => available.has(level));
}

export function getDefaultMaiaLevel(levels: readonly number[], selected?: number): number | null {
    if (selected !== undefined && levels.includes(selected)) return selected;
    return levels.includes(1500) ? 1500 : (levels[0] ?? null);
}

export function makeMaiaWeightsPath(directory: string, level: number): string {
    const separator = directory.includes("\\") ? "\\" : "/";
    return `${directory.replace(/[\\/]+$/, "")}${separator}maia-${level}.pb.gz`;
}

export function isLc0Engine(name: string, optionNames: readonly string[]): boolean {
    const normalizedName = name.toLowerCase();
    const identifiesLc0 =
        normalizedName.includes("lc0") || normalizedName.includes("leela chess zero");
    return (
        identifiesLc0 &&
        optionNames.includes("WeightsFile") &&
        optionNames.includes("VerboseMoveStats")
    );
}
