// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    AIR_BUCKET_S,
    G,
    MAX_TOSS,
    RISE_BAND,
    TOSS_SECONDS,
    airBucket,
    arcPoint,
    nominalRise,
    riseFor,
    tossCounts,
    tossNumber,
} from "../arc";

describe("a toss's number", () => {
    it("is a whole number from 1 to 10, 1 when a cue gives none", () => {
        expect(MAX_TOSS).toBe(10);
        expect(tossNumber(undefined)).toBe(1);
        expect(tossNumber("six")).toBe(1);
        expect(tossNumber(NaN)).toBe(1);
        expect(tossNumber(0)).toBe(1);
        expect(tossNumber(-3)).toBe(1);
        expect(tossNumber(3.6)).toBe(4);
        expect(tossNumber(6)).toBe(6);
        expect(tossNumber(14)).toBe(10);
    });

    it("has a nominal time in the air that grows with the number", () => {
        expect(TOSS_SECONDS).toEqual([
            0.48, 0.71, 0.95, 1.19, 1.43, 1.75, 2.05, 2.35, 2.6, 2.85,
        ]);
    });

    it("tossCounts gives a six 6 counts at 200 bpm, 4 at 120 and 3 at 100", () => {
        expect(tossCounts(6, 60 / 200)).toBe(6);
        expect(tossCounts(6, 60 / 120)).toBe(4);
        expect(tossCounts(6, 60 / 100)).toBe(3);
    });

    it("tossCounts is never under a count, and takes any number a cue gives", () => {
        expect(tossCounts(1, 1)).toBe(1);
        expect(tossCounts(1, 60 / 120)).toBe(1);
        expect(tossCounts(1, 60 / 180)).toBe(1);
        expect(tossCounts(4, 60 / 180)).toBe(4);
        expect(tossCounts(10, 60 / 120)).toBe(6);
        expect(tossCounts(99, 60 / 120)).toBe(tossCounts(10, 60 / 120));
    });
});

describe("the toss arc", () => {
    it("has a nominal rise per number: free fall for its nominal time", () => {
        expect(nominalRise(6)).toBeCloseTo(3.755, 3);
        expect(nominalRise(1)).toBeCloseTo(0.283, 3);
        expect(nominalRise(4)).toBeCloseTo((G * 1.19 ** 2) / 8, 9);
    });

    it("rises by the time in the air, g t² / 8, inside the number's band", () => {
        expect(riseFor(1.75, 6)).toBeCloseTo(nominalRise(6), 9);
        expect(riseFor(2, 6)).toBeCloseTo((G * 4) / 8, 9);
        expect(riseFor(0.5, 1)).toBeCloseTo(0.307, 3);
    });

    it("stops at 0.6 and 1.5 times the number's nominal rise", () => {
        expect(RISE_BAND).toEqual([0.6, 1.5]);
        expect(riseFor(6, 6)).toBeCloseTo(1.5 * nominalRise(6), 9);
        expect(riseFor(0.5, 6)).toBeCloseTo(0.6 * nominalRise(6), 9);
        expect(riseFor(4, 1)).toBeCloseTo(1.5 * nominalRise(1), 9);
        expect(riseFor(0.01, 1)).toBeCloseTo(0.6 * nominalRise(1), 9);
    });

    it("rounds the time in the air to the bucket, never below one", () => {
        expect(airBucket(0.62, 1)).toBe(0.5);
        expect(airBucket(0.05, 1)).toBe(0.25);
        expect(airBucket(0, 1)).toBe(AIR_BUCKET_S);
        expect(airBucket(1.4, 6)).toBe(1.5);
    });

    it("caps the bucket where the band stops changing the rise, so tosses that bake alike share a row", () => {
        for (let n = 1; n <= MAX_TOSS; n++) {
            const top = airBucket(100, n);
            expect(riseFor(top, n)).toBeCloseTo(1.5 * nominalRise(n), 9);
            if (top > AIR_BUCKET_S)
                expect(riseFor(top - AIR_BUCKET_S, n)).toBeLessThan(
                    1.5 * nominalRise(n),
                );
            const bottom = airBucket(0, n);
            if (bottom > AIR_BUCKET_S)
                expect(riseFor(bottom, n)).toBeCloseTo(0.6 * nominalRise(n), 9);
        }
        // a six's band ends at 2.14 s: the first bucket there is 2.25 s
        expect(airBucket(6, 6)).toBe(2.25);
        expect(airBucket(3, 6)).toBe(2.25);
        expect(airBucket(2, 6)).toBe(2);
        // and starts at 1.36 s: every shorter air shares the 1.25 s bucket
        expect(airBucket(0.5, 6)).toBe(1.25);
    });

    it("carries the balance point from release to catch over the rise", () => {
        const release: [number, number, number] = [0, 1.3, 0.3];
        const caught: [number, number, number] = [0.2, 1.1, 0.4];
        expect(arcPoint(release, caught, 1, 0)).toEqual(release);
        expect(arcPoint(release, caught, 1, 1)).toEqual(caught);
        const mid = arcPoint(release, caught, 1, 0.5);
        expect(mid[0]).toBeCloseTo(0.1, 9);
        expect(mid[1]).toBeCloseTo(1.2 + 1, 9); // the line's middle plus the whole rise
        expect(mid[2]).toBeCloseTo(0.35, 9);
        // a quarter of the way it has three quarters of the rise
        expect(arcPoint(release, caught, 1, 0.25)[1]).toBeCloseTo(
            1.25 + 0.75,
            9,
        );
    });
});
