import { describe, expect, it } from "vitest";
import { followWindowIn } from "../followTool";

/**
 * The window the Follow tool drags a trail in (`followWindowIn`, DL-2): in Basic the page box at
 * the playhead, and none at home, the count-in before page 1 included (it is home's).
 */

// Page 1 starts on beat 5: beats 2 to 5 are the count-in
const COUNT_IN_BOXES = [
    { start: 5, end: 9 },
    { start: 9, end: 17 },
];
const at = (end: number) => ({
    selection: { kind: "range" as const, start: 0, end },
    pageBoxes: COUNT_IN_BOXES,
});

describe("followWindowIn in a count-in before page 1", () => {
    it("Basic has no window there, as at home", () => {
        for (const beat of [2, 3, 5])
            expect(followWindowIn(at(beat), true)).toBeNull();
        expect(
            followWindowIn({ ...at(0), selection: { kind: "home" } }, true),
        ).toBeNull();
    });

    it("Basic takes page 1's box on its own counts", () => {
        expect(followWindowIn(at(7), true)).toEqual({ start: 5, end: 9 });
    });

    it("Expert keeps the window", () => {
        expect(followWindowIn(at(3), false)).toEqual({ start: 0, end: 3 });
    });
});
