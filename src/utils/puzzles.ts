import { resolve } from "@tauri-apps/api/path";
import { readDir } from "@tauri-apps/plugin-fs";
import { commands, type PuzzleDatabaseInfo } from "@/bindings";
import { getPuzzlesDir } from "@/utils/directories";

export type Completion = "correct" | "incorrect" | "incomplete" | "abandoned";

export interface Puzzle {
    id: number;
    fen: string;
    moves: string[];
    rating: number;
    rating_deviation: number;
    popularity: number;
    nb_plays: number;
    completion: Completion;
    database?: string;
    sessionEntryId?: string;
    sessionPosition?: number;
    playerColor?: "white" | "black";
    hintsUsed?: number;
    solutionShown?: boolean;
    timeSpent?: number;
    themes?: string[];
}

export type PuzzleDatabaseLoadError = {
    title: string;
    message: string;
};

async function getPuzzleDatabase(
    name: string,
): Promise<{ database: PuzzleDatabaseInfo | null; error: PuzzleDatabaseLoadError | null }> {
    const puzzlesDir = await getPuzzlesDir();
    const path = await resolve(puzzlesDir, name);
    const result = await commands.getPuzzleDbInfo(path);
    if (result.status === "error") {
        return { database: null, error: { title: name, message: result.error } };
    }
    return { database: result.data, error: null };
}

export async function getPuzzleDatabases(): Promise<{
    databases: PuzzleDatabaseInfo[];
    errors: PuzzleDatabaseLoadError[];
}> {
    const puzzlesDir = await getPuzzlesDir();
    const files = await readDir(puzzlesDir);
    const dbs = files.filter((file) => /\.(duckdb|db3)$/i.test(file.name ?? ""));
    const results = await Promise.all(
        dbs.map(async (db) => {
            try {
                return await getPuzzleDatabase(db.name);
            } catch (error) {
                return {
                    database: null,
                    error: {
                        title: db.name,
                        message: error instanceof Error ? error.message : String(error),
                    },
                };
            }
        }),
    );
    return {
        databases: results.flatMap((result) => (result.database ? [result.database] : [])),
        errors: results.flatMap((result) => (result.error ? [result.error] : [])),
    };
}
