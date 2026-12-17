import {
  cardPositionFromGrid,
  gridFromSectionRect,
  pointIsInsideCard,
  pointIsInsideSection,
  sectionDragActionAtPoint,
  sectionIndexAtPoint,
  sectionMoveTargets,
  sectionRectFromGrid,
  sectionRectFromPoints,
  SKIA_BOARD_CARD_GAP,
  SKIA_BOARD_CARD_HEIGHT,
  SKIA_BOARD_RESOURCE_CARD_HEIGHT,
  skiaBoardCardHeight,
  SKIA_BOARD_MIN_SECTION_COL_SPAN,
  SKIA_BOARD_MIN_SECTION_ROW_SPAN,
  transformSectionRect,
} from "./skiaBoardSectionGeometry";

const section = { id: "section:1", x: 100, y: 80, width: 240, height: 160 };

describe("Skia board section geometry", () => {
  it("uses a shorter resource card without changing its persisted grid step", () => {
    expect(skiaBoardCardHeight("session")).toBe(SKIA_BOARD_CARD_HEIGHT);
    expect(skiaBoardCardHeight("directory")).toBe(SKIA_BOARD_RESOURCE_CARD_HEIGHT);
    expect(skiaBoardCardHeight("file")).toBe(SKIA_BOARD_CARD_HEIGHT * 2 / 3);
    const position = cardPositionFromGrid(0, 0, 270);
    expect(cardPositionFromGrid(0, 1, 270).y - position.y).toBe(SKIA_BOARD_CARD_HEIGHT + SKIA_BOARD_CARD_GAP);
    expect(pointIsInsideCard(position, 270, skiaBoardCardHeight("file"), 30, position.y + 70)).toBe(true);
    expect(pointIsInsideCard(position, 270, skiaBoardCardHeight("file"), 30, position.y + 90)).toBe(false);
    expect(pointIsInsideCard(position, 270, skiaBoardCardHeight("session"), 30, position.y + 90)).toBe(true);
  });

  it("keeps section geometry aligned with card grid positions when card width changes", () => {
    const wideRect = { id: "section:1", x: 306, y: 148, width: 558, height: 242 };
    const grid = gridFromSectionRect(wideRect, 270);
    const narrowRect = sectionRectFromGrid({ id: wideRect.id, ...grid }, 150);

    expect(wideRect.x).toBe(cardPositionFromGrid(grid.col, grid.row, 270).x);
    expect(narrowRect.x).toBe(cardPositionFromGrid(grid.col, grid.row, 150).x);
    expect(gridFromSectionRect(narrowRect, 150)).toEqual(grid);
    expect(narrowRect.width).toBe(
      grid.colSpan * (150 + SKIA_BOARD_CARD_GAP) - SKIA_BOARD_CARD_GAP
    );
  });

  it("keeps the smallest persisted spans positive at the rendering boundary", () => {
    const smallest = sectionRectFromGrid({
      id: "section:smallest",
      col: 0,
      row: 0,
      colSpan: SKIA_BOARD_MIN_SECTION_COL_SPAN,
      rowSpan: SKIA_BOARD_MIN_SECTION_ROW_SPAN,
    }, 150);

    expect(smallest.width).toBeCloseTo(1);
    expect(smallest.height).toBeCloseTo(1);
    expect(gridFromSectionRect(smallest, 150)).toMatchObject({
      colSpan: SKIA_BOARD_MIN_SECTION_COL_SPAN,
      rowSpan: SKIA_BOARD_MIN_SECTION_ROW_SPAN,
    });
  });

  it("normalizes a drawn rectangle in every direction", () => {
    expect(sectionRectFromPoints(300, 220, 100, 80)).toEqual({
      x: 100,
      y: 80,
      width: 200,
      height: 140,
    });
  });

  it("detects the interior and screen-sized resize edges", () => {
    expect(pointIsInsideSection(section, 200, 140)).toBe(true);
    expect(pointIsInsideSection(section, 99, 140)).toBe(false);
    expect(sectionDragActionAtPoint(section, 200, 140, 1)).toBe("move");
    expect(sectionDragActionAtPoint(section, 101, 81, 1)).toBe("resize-nw");
    expect(sectionDragActionAtPoint(section, 340, 160, 1)).toBe("resize-e");
    // 2倍ズームではボード座標上の判定幅を半分にして、画面上の幅を維持する。
    expect(sectionDragActionAtPoint(section, 110, 160, 2)).toBe("move");
  });

  it("selects nested sections regardless of creation order and preserves stacking for partial overlaps", () => {
    const inner = { id: "inner", x: 120, y: 80, width: 90, height: 100 };
    const peer = { ...section, id: "peer", x: 130 };
    expect(sectionIndexAtPoint([inner, section], 160, 130)).toBe(0);
    expect(sectionIndexAtPoint([section, inner], 160, 130)).toBe(1);
    expect(sectionIndexAtPoint([section, peer], 160, 130)).toBe(1);
  });

  it("follows touching sections once, skipping enclosing parents even through another section", () => {
    const rects = [
      section,
      { id: "outer", x: 0, y: 0, width: 700, height: 800 },
      { id: "nested", x: 370, y: 120, width: 60, height: 60 },
      { id: "overlap", x: 339, y: 80, width: 200, height: 150 },
      { id: "corner", x: 539, y: 230, width: 100, height: 100 },
      { id: "apart", x: 640, y: 230, width: 60, height: 100 },
    ];
    const targets = sectionMoveTargets(0, rects,
      [{ x: 340, y: 200 }, { x: 639, y: 330 }, { x: 640, y: 330 }],
      ["shared", "indirect", "outside"], 150, [112, 112, 112]);
    expect(targets.sections.map(({ rect }) => rect.id).sort()).toEqual(["corner", "nested", "overlap", "section:1"]);
    expect(targets.cards.map(({ id }) => id)).toEqual(["shared", "indirect"]);
    expect(sectionMoveTargets(1, rects, [], [], 150, []).sections).toHaveLength(rects.length);
  });

  it("uses actual file and directory heights and includes edge contact", () => {
    const top = section.y - skiaBoardCardHeight("file");
    const targets = sectionMoveTargets(0, [section],
      [{ x: 100, y: top }, { x: 100, y: top - 1 }, { x: 100, y: top - 1 }],
      ["file", "directory", "session"], 150,
      [skiaBoardCardHeight("file"), skiaBoardCardHeight("directory"), skiaBoardCardHeight("session")]);
    expect(targets.cards.map(({ id }) => id)).toEqual(["file", "session"]);
  });

  it("moves and resizes without crossing the minimum size", () => {
    expect(transformSectionRect(section, "move", -20, 30)).toEqual({
      ...section,
      x: 80,
      y: 110,
    });
    expect(transformSectionRect(section, "resize-se", 60, 40)).toEqual({
      ...section,
      width: 300,
      height: 200,
    });
    expect(transformSectionRect(section, "resize-nw", 500, 500)).toEqual({
      ...section,
      x: 292,
      y: 192,
      width: 48,
      height: 48,
    });
  });
});
