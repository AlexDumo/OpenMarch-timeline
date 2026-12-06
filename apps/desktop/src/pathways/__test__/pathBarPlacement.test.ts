import { describe, expect, it } from "vitest";
import { overlaps, type Rect } from "@/components/canvas/fieldLayers";
import { EDGE_GAP_PX, pathBarPlacement } from "../pathBarPlacement";

const FIELD = { fieldWidth: 1000, fieldHeight: 600 };
const BAR = { width: 240, height: 36 };

const rectOf = (place: { left: number; top: number }): Rect => ({
    left: place.left,
    top: place.top,
    ...BAR,
});

describe("pathBarPlacement while drawing (#1374)", () => {
    // Two marchers side by side at mid field: the pen's line starts there, and the next corner
    // usually goes just beside them, under them most of all
    const outline = [
        { x: 400, y: 300 },
        { x: 600, y: 300 },
    ];
    // Where a person clicks the next corner, a few steps under the marchers
    const nextCorner: Rect = { left: 380, top: 310, width: 240, height: 80 };

    it("keeps to the field's bottom edge, off the field under the marchers", () => {
        const place = pathBarPlacement(
            { outline, ...BAR, ...FIELD },
            null,
            true,
        );
        expect(place.top).toBe(FIELD.fieldHeight - BAR.height - EDGE_GAP_PX);
        expect(overlaps(rectOf(place), nextCorner)).toBe(false);
    });

    it("goes to the top edge, under the pen's banner, when the line reaches the bottom", () => {
        const low = [
            { x: 400, y: 560 },
            { x: 600, y: 580 },
        ];
        const banner: Rect = { left: 200, top: 12, width: 600, height: 30 };
        const place = pathBarPlacement(
            { outline: low, ...BAR, ...FIELD, layers: [banner] },
            null,
            true,
        );
        expect(place.above).toBe(true);
        expect(overlaps(rectOf(place), banner)).toBe(false);
        expect(place.top).toBeLessThan(200);
    });

    it("keeps clear of the field's controls along the bottom edge", () => {
        const zoomBox: Rect = { left: 380, top: 540, width: 240, height: 50 };
        const place = pathBarPlacement(
            {
                outline,
                ...BAR,
                ...FIELD,

                layers: [zoomBox],
            },
            null,
            true,
        );
        expect(overlaps(rectOf(place), zoomBox)).toBe(false);
    });

    it("sits beside the line, as before, once it isn't drawing", () => {
        const place = pathBarPlacement(
            { outline, ...BAR, ...FIELD },
            null,
            false,
        );
        expect(place.above).toBe(false);
        expect(place.top).toBeLessThan(360);
        expect(place.left).toBe(380);
    });
});
