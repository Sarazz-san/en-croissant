import { SegmentedControl, Stack } from "@mantine/core";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import Puzzles from "@/components/puzzles/Puzzles";
import LichessPuzzleDashboard from "./LichessPuzzleDashboard";
import { normalizePuzzleSource, puzzleSourceFamily } from "./puzzleSource";

export default function PuzzlesHub({ id }: { id: string }) {
    const { t } = useTranslation();
    const [source, setSource] = useAtom(puzzleSourceFamily(id));

    return (
        <Stack h="100%" gap={0}>
            <SegmentedControl
                aria-label={t("Puzzle.Source.Label")}
                data={[
                    { label: t("Puzzle.Source.Local"), value: "local" },
                    { label: t("Puzzle.Source.Lichess"), value: "lichess" },
                ]}
                value={normalizePuzzleSource(source)}
                onChange={(value) => setSource(normalizePuzzleSource(value))}
                m="md"
            />
            <Stack flex={1} mih={0} style={{ overflow: "auto" }}>
                {source === "lichess" ? (
                    <LichessPuzzleDashboard embedded />
                ) : (
                    <Puzzles id={id} />
                )}
            </Stack>
        </Stack>
    );
}
