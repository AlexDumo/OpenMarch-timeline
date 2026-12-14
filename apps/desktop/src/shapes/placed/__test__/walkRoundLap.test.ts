import { describe, expect, it } from "vitest";
import { circleTool } from "../../circle/circleTool";
import { outlineCircle } from "../../circle/circleGeometry";
import { lineTool } from "../../line/lineTool";
import type { PlacedBox } from "../placedBox";
import { lapOf } from "../walkRoundBlock";

/**
 * A walk round a placed shape (#1208): a lap is the loop's spot count, and a shape whose outline
 * doesn't close has none, so the Follow tool's slide won't go round it.
 */

const N = 12;
const circle = outlineCircle({ x: 0, y: 0 }, 24, 0);

/** A circle of `N`, or an open line */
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

describe("A lap round a placed shape", () => {
    it("is the loop's spot count; an open line has none", () => {
        expect(lapOf(boxOf())).toBe(N);
        expect(lapOf(boxOf(true))).toBeNull();
    });
});
