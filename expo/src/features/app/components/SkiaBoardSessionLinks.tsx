import { Path, Skia } from "@shopify/react-native-skia";
import { useMemo } from "react";
import { useDerivedValue, type SharedValue } from "react-native-reanimated";
import type { VisualTheme } from "../theme/visualThemes";
import type { SkiaBoardLink } from "../utils/skiaBoardState";
import { SKIA_BOARD_CARD_HEIGHT as HEIGHT } from "../utils/skiaBoardSectionGeometry";

export function SkiaBoardSessionLinks({ links, cardIds, positions, cardWidth, theme }: {
  links: SkiaBoardLink[];
  cardIds: string[];
  positions: SharedValue<{ x: number; y: number }[]>;
  cardWidth: number;
  theme: VisualTheme;
}) {
  const pairs = useMemo(() => {
    const indices = new Map(cardIds.map((id, i) => [id, i]));
    return links.flatMap(({ from, to }) => {
      const a = indices.get(`session:${from}`);
      const b = indices.get(`session:${to}`);
      return a === undefined || b === undefined ? [] : [{ a, b }];
    });
  }, [cardIds, links]);

  // Use the cards' live coordinates, including when a whole section is dragged.
  const path = useDerivedValue(() => {
    const result = Skia.PathBuilder.Make();
    for (const { a, b } of pairs) {
      const source = positions.value[a];
      const target = positions.value[b];
      if (!source || !target) continue;
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const gapX = Math.abs(dx) - cardWidth;
      const gapY = Math.abs(dy) - HEIGHT;
      if (Math.max(gapX, gapY) < 10) continue;
      const horizontal = gapX >= gapY;
      const ux = horizontal ? Math.sign(dx) : 0;
      const uy = horizontal ? 0 : Math.sign(dy);
      const x1 = source.x + (1 + ux) * cardWidth / 2;
      const y1 = source.y + (1 + uy) * HEIGHT / 2;
      const x2 = target.x + (1 - ux) * cardWidth / 2 - 2 * ux;
      const y2 = target.y + (1 - uy) * HEIGHT / 2 - 2 * uy;
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      result.moveTo(x1, y1);
      if (horizontal) result.cubicTo(midX, y1, midX, y2, x2, y2);
      else result.cubicTo(x1, midY, x2, midY, x2, y2);
      result.moveTo(x2 - ux * 6 - uy * 5, y2 - uy * 6 + ux * 5);
      result.lineTo(x2, y2);
      result.lineTo(x2 - ux * 6 + uy * 5, y2 - uy * 6 - ux * 5);
    }
    return result.detach();
  });

  return (
    <>
      <Path path={path} style="stroke" strokeWidth={5} color={theme.board.cardSurface} strokeJoin="round" />
      <Path path={path} style="stroke" strokeWidth={2.5} color={theme.colors.accentStrong} strokeJoin="round" strokeCap="round" />
    </>
  );
}
