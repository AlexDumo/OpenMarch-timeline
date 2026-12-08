import { describe, expect, it } from "vitest";
import { CALIBRATION_CLICKS, CLICK_GAP, tapLag } from "../tapCalibration";

const clicks = Array.from(
    { length: CALIBRATION_CLICKS },
    (_, i) => 1000 + i * CLICK_GAP * 1000,
);

describe("tap calibration", () => {
    it("measures how late the taps land after the clicks", () => {
        const taps = clicks.slice(4).map((c, i) => c + 40 + (i % 2 ? 8 : -8));
        expect(tapLag(taps, clicks)).toBe(40);
    });

    it("ignores taps during the first clicks and stray taps", () => {
        const taps = [
            clicks[0]! + 500,
            clicks[1]! + 10,
            ...clicks.slice(4).map((c) => c - 20),
            clicks[10]! + 490,
        ];
        expect(tapLag(taps, clicks)).toBe(-20);
    });

    it.each([200, 280, 350, 420])(
        "measures a large delay (%i ms, Bluetooth) against its own click",
        (late) => {
            const taps = clicks.slice(4).map((c) => c + late);
            expect(tapLag(taps, clicks)).toBe(late);
        },
    );

    it("says nothing with too few taps on the clicks", () => {
        expect(tapLag(clicks.slice(4, 8), clicks)).toBeNull();
    });
});
