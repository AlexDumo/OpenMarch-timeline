import { describe, expect, it } from "vitest";
import { CALIBRATION_CLICKS, tapLag } from "../tapCalibration";

const clicks = Array.from(
    { length: CALIBRATION_CLICKS },
    (_, i) => 1000 + i * 600,
);

describe("tap calibration", () => {
    it("measures how late the taps land after the clicks", () => {
        const taps = clicks.slice(4).map((c, i) => c + 40 + (i % 2 ? 8 : -8));
        expect(tapLag(taps, clicks)).toBe(40);
    });

    it("ignores taps during the first clicks and stray taps", () => {
        const taps = [
            clicks[0]! + 300,
            clicks[1]! + 10,
            ...clicks.slice(4).map((c) => c - 20),
            clicks[10]! + 290,
        ];
        expect(tapLag(taps, clicks)).toBe(-20);
    });

    it("says nothing with too few taps on the clicks", () => {
        expect(tapLag(clicks.slice(4, 8), clicks)).toBeNull();
    });
});
