import { describe, expect, it } from "vitest";
import { QUALITY_SETTINGS, type FieldQuality } from "@/field/fieldQuality";
import {
    createThreeFieldTestApi,
    type ThreeFieldState,
} from "../threeFieldTestApi";

/** Only what `marchersDrawn` reads: the beat the marchers were drawn at, and the quality. */
const fieldWith = (
    drawnBeat: number | null,
    quality: FieldQuality,
): ThreeFieldState =>
    ({
        marchers: { drawnBeat },
        quality: () => ({
            ...quality,
            settings: QUALITY_SETTINGS[quality.mode],
        }),
    }) as unknown as ThreeFieldState;

describe("the field test API's marchersDrawn", () => {
    it("is false until the field has drawn the show's marchers, then true", () => {
        const full: FieldQuality = { mode: "full", reason: null };
        expect(
            createThreeFieldTestApi(fieldWith(null, full)).marchersDrawn!(),
        ).toBe(false);
        expect(
            createThreeFieldTestApi(fieldWith(1, full)).marchersDrawn!(),
        ).toBe(true);
    });

    // The browser scenarios wait for it before they start: with no WebGL the field never
    // draws, it explains why instead (weak-machines, video-export "without WebGL")
    it("is true with no WebGL, where the field never draws marchers", () => {
        const api = createThreeFieldTestApi(
            fieldWith(null, { mode: "low", reason: "noWebGL" }),
        );
        expect(api.marchersDrawn!()).toBe(true);
    });
});
