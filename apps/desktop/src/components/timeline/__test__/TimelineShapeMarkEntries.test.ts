import { describe, expect, it } from "vitest";
import { describePerformers, type LabelMarcher } from "@/cues/cueLabel";
import { shapeMarksOf, stackShapeMarks } from "@/shapes/placed/shapeMarks";
import { matchPreviousEntryLabel } from "../TimelineShapeMarks";

/**
 * A numbered diamond (several shapes changed at one count) lists Make … match previous page once
 * per shape. Two shapes of one kind must read apart, so each entry names who the shape lists, the
 * way a cue names its performers.
 */

/** Trumpets T1–T8 and baritones B1–B4 */
const MARCHERS: LabelMarcher[] = [
    ...Array.from({ length: 8 }, (_, i) => ({
        id: i + 1,
        section: "Trumpet",
        drill_prefix: "T",
        drill_order: i + 1,
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
        id: i + 9,
        section: "Baritone",
        drill_prefix: "B",
        drill_order: i + 1,
    })),
];

const whoOf = (ids: readonly number[]) =>
    describePerformers({
        ids,
        marchers: MARCHERS,
        words: { performers: (n) => `${n} performers` },
    });

const recipe = (id: number, kind: string, marcherIds: number[]) => ({
    id,
    beat: 17,
    shapeKey: id,
    kind,
    members: marcherIds.map((marcherId, slot) => ({
        marcherId,
        slot,
        x: 0,
        y: 0,
    })),
});

describe("a numbered diamond's Make … match previous page entries", () => {
    it("tell two boxes at one count apart by who they list", () => {
        const [stack] = stackShapeMarks(
            shapeMarksOf([
                recipe(1, "block", [1, 2, 3, 4]),
                recipe(2, "block", [5, 6, 7, 8]),
            ]),
        );
        expect(
            stack!.marks.map((m) => matchPreviousEntryLabel(m, whoOf)),
        ).toEqual([
            "Make box (T1–T4) match previous page",
            "Make box (T5–T8) match previous page",
        ]);
    });

    it("name a whole section by its name, and keep each shape's kind", () => {
        const [stack] = stackShapeMarks(
            shapeMarksOf([
                recipe(1, "block", [1, 2, 3, 4, 5, 6, 7, 8]),
                recipe(2, "line", [9, 10, 11, 12]),
            ]),
        );
        expect(
            stack!.marks.map((m) => matchPreviousEntryLabel(m, whoOf)),
        ).toEqual([
            "Make box (Trumpet) match previous page",
            "Make line (Baritone) match previous page",
        ]);
    });
});
