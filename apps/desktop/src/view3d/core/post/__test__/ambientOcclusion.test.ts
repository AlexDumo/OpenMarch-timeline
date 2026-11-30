// @vitest-environment node
import { describe, expect, it } from "vitest";
import { aoJitter, aoTargetSize } from "../ambientOcclusion";

describe("aoJitter", () => {
    it("is deterministic and in range", () => {
        for (let k = 0; k < 64; k++) {
            const { angle, offset } = aoJitter(k);
            expect(angle).toBeGreaterThanOrEqual(0);
            expect(angle).toBeLessThan(Math.PI * 2);
            expect(offset).toBeGreaterThanOrEqual(0);
            expect(offset).toBeLessThan(1);
            expect(aoJitter(k)).toEqual({ angle, offset });
        }
        expect(aoJitter(-3)).toEqual(aoJitter(0));
    });

    it("spreads any first dozen frames evenly over the turn and the radius", () => {
        for (const n of [4, 8, 12, 16]) {
            const turns = Array.from(
                { length: n },
                (_, k) => aoJitter(k).angle / (Math.PI * 2),
            ).sort((a, b) => a - b);
            const offsets = Array.from(
                { length: n },
                (_, k) => aoJitter(k).offset,
            ).sort((a, b) => a - b);
            // No gap much wider than an even spacing would leave (a
            // Kronecker sequence has at most three gap sizes).
            for (const xs of [turns, offsets]) {
                const gaps = xs.slice(1).map((x, i) => x - xs[i]);
                gaps.push(1 - xs[xs.length - 1] + xs[0]);
                expect(Math.max(...gaps)).toBeLessThan(2.2 / n);
            }
        }
    });

    it("never repeats a frame's turn within the settling frames", () => {
        const angles = Array.from({ length: 16 }, (_, k) =>
            aoJitter(k).angle.toFixed(4),
        );
        expect(new Set(angles).size).toBe(16);
    });
});

describe("aoTargetSize", () => {
    it("is half the drawing buffer, rounded up", () => {
        expect(aoTargetSize(1920, 1080)).toEqual([960, 540]);
        expect(aoTargetSize(3841, 2161)).toEqual([1921, 1081]);
        expect(aoTargetSize(1, 1)).toEqual([1, 1]);
        expect(aoTargetSize(0, 0)).toEqual([1, 1]);
    });
});
