import { describe, expect, it } from "vitest";
import {
    joinedSpan,
    markOffsets,
    matchPreviousRefusal,
    previousShapeMark,
    shapeMarkAt,
    shapeMarkGlyph,
    shapeMarksOf,
    shapeMarkState,
} from "../shapeMarks";
import { matchPreviousBlock } from "../useMatchPreviousPage";

/** A recipe as the marks read it: its id, count, shape and kind */
const recipe = (
    id: number,
    beat: number,
    shapeKey: number,
    kind = "block",
) => ({
    id,
    beat,
    shapeKey,
    kind,
});

// A box placed on page 1 (count 9) and changed on page 3 (count 25): one shape, two marks. A
// circle placed on page 2 (count 17). An ungroup mark and an order mark, which are no shapes
const BOX_1 = recipe(1, 9, 1);
const CIRCLE = recipe(2, 17, 2, "circle");
const BOX_3 = recipe(3, 25, 1);
const UNGROUP = recipe(4, 33, 4, "ungrouped");
const ORDER = recipe(5, 33, 5, "order");
const CLEAR_ORDER = recipe(6, 41, 6, "orderClear");
const RECIPES = [BOX_3, UNGROUP, CIRCLE, ORDER, BOX_1, CLEAR_ORDER];

describe("which counts get diamonds", () => {
    it("one per shape recipe, by count, none for ungroup or order marks", () => {
        expect(
            shapeMarksOf(RECIPES).map((m) => [m.beat, m.shapeKey, m.glyph]),
        ).toEqual([
            [9, 1, "box"],
            [17, 2, "ring"],
            [25, 1, "box"],
        ]);
    });

    it("none for a kind this app doesn't draw (one from a newer app)", () => {
        expect(shapeMarksOf([recipe(1, 9, 1, "spiral")])).toEqual([]);
    });

    it("a mark at the starting spots (count 0) gets one too", () => {
        expect(shapeMarksOf([recipe(1, 0, 1)]).map((m) => m.beat)).toEqual([0]);
    });

    it("each kind draws its glyph: boxes and groups a box, circles and arcs a ring, lines a line", () => {
        expect(
            ["block", "group", "circle", "arc", "line"].map(shapeMarkGlyph),
        ).toEqual(["box", "box", "ring", "ring", "line"]);
    });

    it("shapes at one count sit side by side, in shape order: the first on the count, the rest to its right", () => {
        const marks = shapeMarksOf([
            recipe(7, 9, 7, "line"),
            BOX_1,
            recipe(8, 9, 8),
            CIRCLE,
        ]);
        expect(marks.map((m) => m.id)).toEqual([1, 7, 8, 2]);
        expect(Object.fromEntries(markOffsets(marks))).toEqual({
            1: 0,
            7: 1,
            8: 2,
            2: 0,
        });
    });
});

describe("lit, joined and dim", () => {
    const marks = shapeMarksOf(RECIPES);

    it("with nothing selected, every diamond shows at normal strength and nothing is joined", () => {
        expect(marks.map((m) => shapeMarkState(m, null))).toEqual([
            "normal",
            "normal",
            "normal",
        ]);
        expect(joinedSpan(marks, null)).toBeNull();
    });

    it("the selected shape's marks light and join from its first count to its last; others dim", () => {
        expect(marks.map((m) => shapeMarkState(m, 1))).toEqual([
            "lit",
            "dim",
            "lit",
        ]);
        expect(joinedSpan(marks, 1)).toEqual({ start: 9, end: 25 });
    });

    it("a selected shape with one mark lights it, with no line", () => {
        expect(marks.map((m) => shapeMarkState(m, 2))).toEqual([
            "dim",
            "lit",
            "dim",
        ]);
        expect(joinedSpan(marks, 2)).toBeNull();
    });
});

describe("Make shape match previous page", () => {
    it("finds the shape's mark at the count and the one before it, by shape key", () => {
        expect(shapeMarkAt(RECIPES, 1, 25)).toBe(BOX_3);
        expect(shapeMarkAt(RECIPES, 1, 17)).toBeNull();
        expect(previousShapeMark(RECIPES, 1, 25)).toBe(BOX_1);
        // The circle at 17 is another shape: never the box's previous mark
        expect(previousShapeMark(RECIPES, 1, 9)).toBeNull();
    });

    it("can run on a count where the shape has a mark and an earlier one", () => {
        expect(matchPreviousRefusal(RECIPES, 1, 25)).toBeNull();
    });

    it("is refused with no shape selected", () => {
        expect(matchPreviousRefusal(RECIPES, null, 25)).toBe("noShape");
    });

    it("is refused on a count with no mark of its own (the page carries the shape)", () => {
        expect(matchPreviousRefusal(RECIPES, 1, 17)).toBe("noMarkHere");
    });

    it("is refused on the shape's first mark", () => {
        expect(matchPreviousRefusal(RECIPES, 1, 9)).toBe("firstMark");
        expect(matchPreviousRefusal(RECIPES, 2, 17)).toBe("firstMark");
    });

    const free = { isPlaying: false, toolOpen: false, isolated: false };

    it("is greyed out while playing, while the Shape tool is open and inside isolation", () => {
        expect(matchPreviousBlock(free, 1, 25, RECIPES)).toBeNull();
        expect(
            matchPreviousBlock({ ...free, isPlaying: true }, 1, 25, RECIPES),
        ).toBe("playing");
        expect(
            matchPreviousBlock({ ...free, toolOpen: true }, 1, 25, RECIPES),
        ).toBe("toolOpen");
        expect(
            matchPreviousBlock({ ...free, isolated: true }, 1, 25, RECIPES),
        ).toBe("isolated");
        // With no shape there's nothing to explain about isolation
        expect(
            matchPreviousBlock({ ...free, isolated: true }, null, 25, RECIPES),
        ).toBe("noShape");
    });
});
