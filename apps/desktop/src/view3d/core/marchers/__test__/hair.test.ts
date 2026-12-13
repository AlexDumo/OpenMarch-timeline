import { describe, expect, it } from "vitest";
import {
    HAIR_COLORS,
    hairColor,
    hairPiece,
    hairlineAt,
    wearsHair,
} from "../hair";
import { SKIN_TONES, sectionUniform } from "../looks";

describe("hairPiece", () => {
    const hair = hairPiece();
    const points: [number, number, number][] = [];
    for (let i = 0; i < hair.positions.length; i += 3)
        points.push([
            hair.positions[i],
            hair.positions[i + 1],
            hair.positions[i + 2],
        ]);

    it("rides the head", () => expect(hair.bone).toBe("head"));

    it("sits on the crown, clear of the head's top and sides", () => {
        const top = Math.max(...points.map((p) => p[1]));
        // the om-pose crown is at 1.80 m
        expect(top).toBeGreaterThan(1.805);
        expect(top).toBeLessThan(1.83);
        const side = Math.max(...points.map((p) => Math.abs(p[0])));
        // the head's sides are ±0.094
        expect(side).toBeGreaterThan(0.095);
        expect(side).toBeLessThan(0.115);
    });

    it("stops above the brow in front, over the ears at the sides and at the nape", () => {
        expect(hairlineAt(0)).toBeGreaterThan(hairlineAt(Math.PI / 2));
        expect(hairlineAt(Math.PI / 2)).toBeGreaterThan(hairlineAt(Math.PI));
        // in front of the face (z > 0.07) nothing hangs below the brow, which is above the eyes
        for (const p of points)
            if (p[2] > 0.07) expect(p[1]).toBeGreaterThan(1.7);
        const low = Math.min(...points.map((p) => p[1]));
        expect(low).toBeGreaterThan(1.64);
    });

    it("faces its normals out from the skull", () => {
        for (let i = 0; i < hair.positions.length; i += 3) {
            const out =
                hair.positions[i] * hair.normals[i] +
                (hair.positions[i + 1] - 1.7) * hair.normals[i + 1] +
                (hair.positions[i + 2] + 0.004) * hair.normals[i + 2];
            expect(out).toBeGreaterThan(-1e-9);
        }
    });
});

describe("hairColor", () => {
    it("is the same for a performer every time", () => {
        expect(hairColor(SKIN_TONES[2], 17)).toBe(hairColor(SKIN_TONES[2], 17));
    });

    it("draws from the palette, dark for the darker skin tones", () => {
        const dark = new Set<number>();
        const light = new Set<number>();
        for (let seed = 0; seed < 400; seed++) {
            for (const t of SKIN_TONES.slice(3)) dark.add(hairColor(t, seed));
            for (const t of SKIN_TONES.slice(0, 3))
                light.add(hairColor(t, seed));
        }
        expect(
            [...dark].every((c) =>
                HAIR_COLORS.slice(0, 3).includes(c as never),
            ),
        ).toBe(true);
        expect(light.size).toBe(HAIR_COLORS.length);
    });
});

describe("wearsHair", () => {
    it("shows hair on the bare heads: the front ensemble and the guard", () => {
        for (const s of ["Marimba", "Synthesizer", "Color Guard", "Rifle"])
            expect(wearsHair(sectionUniform(s))).toBe(true);
    });

    it("hides it under a shako or a sousaphone's beret", () => {
        for (const s of ["Trumpet", "Snare", "Drum Major"])
            expect(wearsHair(sectionUniform(s))).toBe(false);
        expect(
            wearsHair(
                sectionUniform(
                    "Tuba",
                    "up",
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    {
                        tuba: "sousaphone",
                    },
                ),
            ),
        ).toBe(false);
    });
});
