import { Button, Group, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { BrainHandPiece } from "@/utils/brainHand";
import type { GoodMovesTrigger } from "./GoodMovesSettings";

export function BrainHandAssistant({
  piece,
  trigger,
  loading,
  disabled,
  onRequest,
}: {
  piece: BrainHandPiece | null;
  trigger: GoodMovesTrigger;
  loading: boolean;
  disabled: boolean;
  onRequest: () => void;
}) {
  const { t } = useTranslation();
  const pieceName = piece
    ? {
        pawn: t("Board.Opponent.PiecePawn"),
        knight: t("Board.Opponent.PieceKnight"),
        bishop: t("Board.Opponent.PieceBishop"),
        rook: t("Board.Opponent.PieceRook"),
        queen: t("Board.Opponent.PieceQueen"),
        king: t("Board.Opponent.PieceKing"),
      }[piece]
    : null;

  return (
    <Group gap="sm">
      {pieceName && (
        <Text role="status">{t("Board.Opponent.BrainHandAnnouncement", { piece: pieceName })}</Text>
      )}
      {trigger === "onDemand" && (
        <Button variant="light" loading={loading} disabled={disabled} onClick={onRequest}>
          {t("Board.Opponent.RequestPieceType")}
        </Button>
      )}
    </Group>
  );
}
