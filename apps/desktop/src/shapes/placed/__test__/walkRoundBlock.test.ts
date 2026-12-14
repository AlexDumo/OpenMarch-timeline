import { describe, expect, it } from "vitest";
import { circleTool } from "../../circle/circleTool";
import { outlineCircle } from "../../circle/circleGeometry";
import { lineTool } from "../../line/lineTool";
import type { CanvasEditPlan } from "@/timeline/timelineCoordinateWrites";
import type { PlacedBox } from "../placedBox";
import { lapOf, walkRoundBlock } from "../useWalkRoundShape";

/**
 * **Walk round shape** in the palette (P5's test hook, #1208): once round a loop shape by default,
 * greyed out with a reason otherwise.
 */

const N = 12;
const circle = outlineCircle({ x: 0, y: 0 }, 24, 0);

/** A circle of `N` placed at count `beat` as shape 7, or an open line */
const boxOf = (open = false): PlacedBox =>
    ({
        recipe: { shapeKey: 7, beat: 9 },
        kind: open ? lineTool : circleTool,
        params: open
            ? {
                  points: [
                      { x: 0, y: 0 },
                      { x: 80, y: 0 },
                  ],
              }
            : circle,
        spots: N,
    }) as unknown as PlacedBox;

/** The window (Expert) from count 9 to the playhead at 17 */
const plan: CanvasEditPlan = {
    ok: true,
    target: { kind: "range", start: 9, end: 17 },
    beat: 17,
};
const free = { isPlaying: false, toolOpen: false, isolated: false };
const marks = [{ shapeKey: 7, beat: 9 }];

describe("Walk round shape (palette)", () => {
    it("goes once round: a lap is the loop's spot count", () => {
        expect(lapOf(boxOf())).toBe(N);
        expect(lapOf(boxOf(true))).toBeNull();
    });

    it("runs for a loop shape placed at or before the window's start", () => {
        expect(walkRoundBlock(free, boxOf(), plan, marks)).toBeNull();
        // Placed earlier and carried here
        expect(
            walkRoundBlock(free, boxOf(), plan, [{ shapeKey: 7, beat: 1 }]),
        ).toBeNull();
    });

    it("says why it can't, in order", () => {
        expect(
            walkRoundBlock({ ...free, isPlaying: true }, boxOf(), plan, marks),
        ).toBe("playing");
        expect(
            walkRoundBlock({ ...free, toolOpen: true }, boxOf(), plan, marks),
        ).toBe("toolOpen");
        expect(walkRoundBlock(free, null, plan, marks)).toBe("noShape");
        expect(
            walkRoundBlock({ ...free, isolated: true }, boxOf(), plan, marks),
        ).toBe("isolated");
        expect(walkRoundBlock(free, boxOf(true), plan, marks)).toBe("noLoop");
        // Page 1, the starting spots: no move to walk in
        expect(
            walkRoundBlock(
                free,
                boxOf(),
                { ok: true, target: { kind: "home" }, beat: 0 },
                [{ shapeKey: 7, beat: 0 }],
            ),
        ).toBe("pageOne");
        // The shape changes inside the window (at its end here): a walk goes round it as it stands
        expect(
            walkRoundBlock(free, boxOf(), plan, [
                ...marks,
                { shapeKey: 7, beat: 17 },
            ]),
        ).toBe("changesHere");
        // Another shape changing there doesn't matter
        expect(
            walkRoundBlock(free, boxOf(), plan, [
                ...marks,
                { shapeKey: 8, beat: 17 },
            ]),
        ).toBeNull();
    });
});
