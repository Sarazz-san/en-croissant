import { Button, Group, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { getBrainHandPieceGlyph, type BrainHandPiece } from "@/utils/brainHand";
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
    <Group gap="sm" wrap="nowrap" style={{ minWidth: 0, maxWidth: "100%" }}>
      {piece && pieceName && (
        <Text
          component="div"
          role="status"
          style={{
            flex: "0 1 auto",
            minWidth: 0,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          <span aria-hidden="true">{getBrainHandPieceGlyph(piece)}</span>{" "}
          <span style={{ textTransform: "capitalize" }}>{pieceName}</span>
        </Text>
      )}
      {trigger === "onDemand" && (
        <Button variant="light" loading={loading} disabled={disabled} onClick={onRequest}>
          {t("Board.Opponent.RequestPieceType")}
        </Button>
      )}
    </Group>
  );
}
