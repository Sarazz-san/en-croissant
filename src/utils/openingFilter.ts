import type { OpeningCatalogEntry, OpeningFilter } from "@/bindings";

export function openingSelectionSummary(
    families: {
        name: string;
        defaultOpening: OpeningCatalogEntry;
        variants: OpeningCatalogEntry[];
    }[],
    selection: OpeningFilter | null,
): string | undefined {
    if (!selection) return undefined;
    const family = families.find((entry) => entry.name === selection.family);
    if (!family) return undefined;
    if (!selection.openingId) return family.name;
    const opening = [family.defaultOpening, ...family.variants].find(
        (entry) => entry.id === selection.openingId,
    );
    if (!opening) return undefined;
    return `${opening.eco} — ${opening.name}`;
}
