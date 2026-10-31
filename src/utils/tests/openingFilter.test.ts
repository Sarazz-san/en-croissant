import { expect, test } from "vitest";
import type { GameQuery, OpeningCatalogEntry } from "@/bindings";
import { normalizeGameQuery } from "../db";
import { openingSelectionSummary } from "../openingFilter";
import { groupOpeningCatalog } from "../openingStart";

const catalog: OpeningCatalogEntry[] = [
    {
        id: "B20:Sicilian Defense",
        eco: "B20",
        name: "Sicilian Defense",
        moves: ["e2e4", "c7c5"],
        finalFen: "fen-family",
        family: "Sicilian Defense",
        variant: null,
    },
    {
        id: "B90:Najdorf",
        eco: "B90",
        name: "Sicilian Defense: Najdorf Variation",
        moves: ["e2e4", "c7c5", "g1f3", "d7d6"],
        finalFen: "fen-najdorf",
        family: "Sicilian Defense",
        variant: "Najdorf Variation",
    },
];

test("opening filter summaries distinguish a whole family from one variant", () => {
    const families = groupOpeningCatalog(catalog);

    expect(
        openingSelectionSummary(families, {
            family: "Sicilian Defense",
            openingId: "",
        }),
    ).toBe("Sicilian Defense");
    expect(
        openingSelectionSummary(families, {
            family: "Sicilian Defense",
            openingId: "B90:Najdorf",
        }),
    ).toBe("B90 — Sicilian Defense: Najdorf Variation");
    expect(
        openingSelectionSummary(families, {
            family: "Missing family",
            openingId: "",
        }),
    ).toBeUndefined();
});

test("game query normalization preserves opening selection and existing filters", () => {
    const opening = { family: "Sicilian Defense", openingId: "" };
    const query: GameQuery = {
        opening,
        player1: "Carlsen",
        sides: "BlackWhite",
        position: { fen: "position", type_: "scoutfish" },
        range1: [2200, 3000],
        options: { skipCount: true, page: 3, pageSize: 50, sort: "date", direction: "asc" },
    };

    expect(normalizeGameQuery(query)).toMatchObject({
        opening,
        player1: "Carlsen",
        sides: "BlackWhite",
        position: { fen: "position", type_: "scoutfish" },
        range1: [2200, 3000],
        options: { skipCount: true, page: 3, pageSize: 50, sort: "date", direction: "asc" },
    });
});

test("query normalization leaves opening filtering disabled when absent", () => {
    expect(normalizeGameQuery({})).toMatchObject({
        opening: undefined,
    });
});
