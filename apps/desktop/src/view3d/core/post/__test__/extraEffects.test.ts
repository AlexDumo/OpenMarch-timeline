// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    EXTRA_LOOK,
    MAX_BEAM_LIGHTS,
    beamCoreRadius,
    beamFalloff,
    beamLightsOf,
    type BeamSource,
} from "../extraEffects";

const lamp = (over: Partial<BeamSource> = {}): BeamSource => ({
    position: [0, 20, 0],
    target: [0, 0, 0],
    angle: 0.5,
    intensity: 100,
    color: [1, 0.5, 0.25],
    ...over,
});

describe("beamLightsOf", () => {
    it("aims a beam from the lamp at its target", () => {
        const [beam] = beamLightsOf([lamp({ target: [0, 0, 20] })]);
        expect(beam.position).toEqual([0, 20, 0]);
        expect(beam.range).toBeCloseTo(Math.hypot(20, 20));
        expect(Math.hypot(...beam.axis)).toBeCloseTo(1);
        expect(beam.axis[1]).toBeCloseTo(-Math.SQRT1_2);
        expect(beam.axis[2]).toBeCloseTo(Math.SQRT1_2);
    });

    it("draws the air's cone narrower than the lamp's, up to a limit", () => {
        const [narrow] = beamLightsOf([lamp({ angle: 0.5 })]);
        expect(narrow.halfAngle).toBeCloseTo(0.5 * EXTRA_LOOK.beamAngleShare);
        expect(narrow.lampHalfAngle).toBe(0.5);
        const [wide] = beamLightsOf([lamp({ angle: 1.4 })]);
        expect(wide.halfAngle).toBe(EXTRA_LOOK.beamMaxHalfAngle);
    });

    it("leaves out lamps that are off or aim nowhere", () => {
        expect(
            beamLightsOf([
                lamp({ intensity: 0 }),
                lamp({ target: [0, 20, 0] }),
            ]),
        ).toEqual([]);
    });

    it("weights each beam against the brightest, whatever the units", () => {
        const dim = beamLightsOf([lamp(), lamp({ intensity: 25 })]);
        const candela = beamLightsOf([
            lamp({ intensity: 4e5 }),
            lamp({ intensity: 1e5 }),
        ]);
        expect(dim[0].color).toEqual([1, 0.5, 0.25]);
        expect(dim[1].color[0]).toBeCloseTo(0.5);
        expect(candela[1].color[0]).toBeCloseTo(0.5);
    });

    it("keeps only the brightest the pass can draw", () => {
        const many = Array.from({ length: MAX_BEAM_LIGHTS + 4 }, (_, i) =>
            lamp({ intensity: i + 1, position: [i, 20, 0] }),
        );
        const beams = beamLightsOf(many);
        expect(beams).toHaveLength(MAX_BEAM_LIGHTS);
        expect(beams[0].position[0]).toBe(MAX_BEAM_LIGHTS + 3);
        expect(beams.at(-1)?.position[0]).toBe(4);
    });
});

describe("beamFalloff", () => {
    it("is full at the lamp and gone where the beam lands", () => {
        expect(beamFalloff(0, 40)).toBe(1);
        expect(beamFalloff(40, 40)).toBe(0);
        expect(beamFalloff(38, 40)).toBe(0);
    });

    it("only ever fades down the beam", () => {
        let last = 1;
        for (let r = 1; r <= 40; r++) {
            const now = beamFalloff(r, 40);
            expect(now).toBeLessThanOrEqual(last);
            last = now;
        }
    });

    it("keeps the bright core between a hall's and a stadium's size", () => {
        expect(beamCoreRadius(10)).toBe(3);
        expect(beamCoreRadius(50)).toBeCloseTo(7);
        expect(beamCoreRadius(400)).toBe(14);
    });
});
