import { expect, test } from "vitest";
import {
    getAvailableMaiaLevels,
    getDefaultMaiaLevel,
    isLc0Engine,
    maiaSettingsSchema,
    makeMaiaWeightsPath,
} from "../maia";

test("keeps only supported Maia levels returned by the weights-folder scan", () => {
    expect(getAvailableMaiaLevels([1100, 1500, 2000])).toEqual([1100, 1500]);
});

test("defaults variety to normal and safely migrates older or invalid preferences", () => {
    expect(maiaSettingsSchema.parse({ weightsDirectory: "C:\\maia" })).toEqual({
        weightsDirectory: "C:\\maia",
        variety: "normal",
    });
    expect(maiaSettingsSchema.parse({ weightsDirectory: "C:\\maia", variety: "wild" })).toEqual({
        weightsDirectory: "C:\\maia",
        variety: "normal",
    });
    expect(maiaSettingsSchema.parse(null)).toEqual({ weightsDirectory: "", variety: "normal" });
});

test("retains a selected available level and defaults to 1500 or the first available", () => {
    expect(getDefaultMaiaLevel([1100, 1500, 1900], 1900)).toBe(1900);
    expect(getDefaultMaiaLevel([1100, 1500])).toBe(1500);
    expect(getDefaultMaiaLevel([1300, 1700])).toBe(1300);
    expect(getDefaultMaiaLevel([])).toBeNull();
});

test("identifies lc0 only when its required policy options are advertised", () => {
    expect(isLc0Engine("Leela Chess Zero 0.30.0", ["WeightsFile", "VerboseMoveStats"])).toBe(true);
    expect(isLc0Engine("Stockfish 19", ["WeightsFile", "VerboseMoveStats"])).toBe(false);
    expect(isLc0Engine("lc0", ["WeightsFile"])).toBe(false);
});

test("joins Maia weight filenames on Windows and Unix paths", () => {
    expect(makeMaiaWeightsPath("C:\\Users\\Me\\maia\\", 1500)).toBe(
        "C:\\Users\\Me\\maia\\maia-1500.pb.gz",
    );
    expect(makeMaiaWeightsPath("/home/me/maia/", 1900)).toBe("/home/me/maia/maia-1900.pb.gz");
});
