import { describe, expect, it } from "vitest";
import {
    joinedShapeKey,
    joinedSpan,
    matchPreviousRefusal,
    previousShapeMark,
    shapeMarkAt,
    shapeMarkGlyph,
    shapeMarksOf,
    shapesByMarcher,
    shownShapeKeys,
    stackShapeMarks,
} from "../shapeMarks";
import { matchPreviousBlock } from "../useMatchPreviousPage";

/** A recipe as the marks read it: its id, count, shape, kind and the marchers it lists */
const recipe = (
    id: number,
    beat: number,
    shapeKey: number,
    kind = "block",
    marcherIds: readonly number[] = [],
) => ({
    id,
    beat,
    shapeKey,
    kind,
    members: marcherIds.map((marcherId, slot) => ({
        marcherId,
        slot,
        x: 0,
        y: 0,
    })),
});

// A box of marchers 1–4 placed on page 1 (count 9) and changed on page 3 (count 25), where it
// lists marcher 5 too: one shape, two marks. A circle of marchers 4 and 6 placed on page 2
// (count 17). An ungroup mark and order marks listing marcher 7, which are no shapes
const BOX_1 = recipe(1, 9, 1, "block", [1, 2, 3, 4]);
const CIRCLE = recipe(2, 17, 2, "circle", [4, 6]);
const BOX_3 = recipe(3, 25, 1, "block", [1, 2, 3, 4, 5]);
const UNGROUP = recipe(4, 33, 4, "ungrouped", [7]);
const ORDER = recipe(5, 33, 5, "order", [7]);
const CLEAR_ORDER = recipe(6, 41, 6, "orderClear", [7]);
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
});

describe("which shapes show: the selected marchers' and the selected shape's", () => {
    const byMarcher = shapesByMarcher(RECIPES);

    it("each marcher maps to the shapes listing them in any of their marks, read from the stored members", () => {
        expect(byMarcher.get(1)).toEqual([1]);
        expect(byMarcher.get(4)).toEqual([1, 2]);
        // Listed only in page 3's mark of the box: still the box's marcher
        expect(byMarcher.get(5)).toEqual([1]);
        // Ungroup and order marks are no shapes
        expect(byMarcher.has(7)).toBe(false);
    });

    it("nothing selected: no shape shows", () => {
        expect([...shownShapeKeys(byMarcher, [], null)]).toEqual([]);
        expect(joinedShapeKey(new Set(), null)).toBeNull();
    });

    it("selected marchers show every shape that lists one of them, on any page", () => {
        expect([...shownShapeKeys(byMarcher, [1], null)]).toEqual([1]);
        expect([...shownShapeKeys(byMarcher, [6], null)]).toEqual([2]);
        expect([...shownShapeKeys(byMarcher, [4], null)].sort()).toEqual([
            1, 2,
        ]);
        // A marcher in no shape adds none
        expect([...shownShapeKeys(byMarcher, [7, 99], null)]).toEqual([]);
    });

    it("a selected shape shows, with the shapes its marchers are in too", () => {
        expect([...shownShapeKeys(byMarcher, [], 2)]).toEqual([2]);
        expect([...shownShapeKeys(byMarcher, [1, 2, 3, 4], 1)].sort()).toEqual([
            1, 2,
        ]);
    });

    it("marchers and a shape selected together show both", () => {
        expect([...shownShapeKeys(byMarcher, [6], 1)].sort()).toEqual([1, 2]);
    });
});

describe("lit and joined", () => {
    const marks = shapeMarksOf(RECIPES);

    it("the selected shape is joined from its first count to its last", () => {
        expect(joinedShapeKey(new Set([1, 2]), 1)).toBe(1);
        expect(joinedSpan(marks, 1)).toEqual({ start: 9, end: 25 });
    });

    it("with no shape selected, exactly one shape shown is joined; two are not", () => {
        expect(joinedShapeKey(new Set([1]), null)).toBe(1);
        expect(joinedShapeKey(new Set([1, 2]), null)).toBeNull();
        expect(joinedSpan(marks, null)).toBeNull();
    });

    it("a joined shape with one mark has no line", () => {
        expect(joinedSpan(marks, 2)).toBeNull();
    });

    it("the selected shape's diamonds are lit; the others show at normal strength, never dimmed", () => {
        expect(stackShapeMarks(marks, 1).map((s) => s.state)).toEqual([
            "lit",
            "normal",
            "lit",
        ]);
        expect(stackShapeMarks(marks, null).map((s) => s.state)).toEqual([
            "normal",
            "normal",
            "normal",
        ]);
    });
});

describe("several shapes at one count: one diamond with a number", () => {
    const marks = shapeMarksOf([
        recipe(7, 9, 7, "line"),
        BOX_1,
        recipe(8, 9, 8, "circle"),
        CIRCLE,
    ]);

    it("one diamond per count holding every mark there, the first shape's glyph on top", () => {
        const stacks = stackShapeMarks(marks);
        expect(
            stacks.map((s) => [s.beat, s.marks.map((m) => m.id), s.state]),
        ).toEqual([
            [9, [1, 7, 8], "normal"],
            [17, [2], "normal"],
        ]);
        expect(stacks[0]!.marks[0]!.glyph).toBe("box");
    });

    it("the selected shape among them wins: its glyph on top, the diamond lit, its entry first", () => {
        const [at9] = stackShapeMarks(marks, 8);
        expect(at9!.marks.map((m) => m.id)).toEqual([8, 1, 7]);
        expect(at9!.marks[0]!.glyph).toBe("ring");
        expect(at9!.state).toBe("lit");
    });

    it("each shape in it gets its own Make … match previous page, with its own reason", () => {
        // At count 25 the box changes (it can run); a line placed there has no earlier mark
        const recipes = [BOX_1, BOX_3, recipe(9, 25, 9, "line", [8])];
        const [, at25] = stackShapeMarks(shapeMarksOf(recipes));
        expect(
            at25!.marks.map((m) => [
                m.kind,
                matchPreviousRefusal(recipes, m.shapeKey, at25!.beat),
            ]),
        ).toEqual([
            ["block", null],
            ["line", "firstMark"],
        ]);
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
