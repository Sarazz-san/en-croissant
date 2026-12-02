import { createFileRoute } from "@tanstack/react-router";
import LichessPuzzleDashboard from "@/components/lichessPuzzles/LichessPuzzleDashboard";

export const Route = createFileRoute("/lichess-puzzles")({
  component: LichessPuzzleDashboard,
});
