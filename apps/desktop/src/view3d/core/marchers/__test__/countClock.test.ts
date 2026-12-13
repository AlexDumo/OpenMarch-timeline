// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    buildCountClock,
    countAt,
    msAtCount,
    countBefore,
} from "../countClock";

// beat 0 has no duration (the first page's start), then 4 at 120 bpm and 2 at 60
const beats = [
    { timestamp: 0, duration: 0 },
    { timestamp: 0, duration: 0.5 },
    { timestamp: 0.5, duration: 0.5 },
    { timestamp: 1, duration: 0.5 },
    { timestamp: 1.5, duration: 0.5 },
    { timestamp: 2, duration: 1 },
    { timestamp: 3, duration: 1 },
];
const clock = buildCountClock(beats);

describe("count clock", () => {
    it("has one count per beat with a duration, and its tempo", () => {
        expect(clock.counts).toBe(6);
        expect([...clock.bpm]).toEqual([120, 120, 120, 120, 60, 60]);
        expect([...clock.boundariesMs]).toEqual([
            0, 500, 1000, 1500, 2000, 3000, 4000,
        ]);
    });

    it("counts beats at each beat's own tempo", () => {
        expect(countAt(clock, 0)).toBe(0);
        expect(countAt(clock, 250)).toBeCloseTo(0.5, 12);
        expect(countAt(clock, 1750)).toBeCloseTo(3.5, 12);
        expect(countAt(clock, 2500)).toBeCloseTo(4.5, 12); // a 60 bpm beat: half of it
        expect(countAt(clock, 3999)).toBeCloseTo(5.999, 12);
    });

    it("clamps before the start and after the end", () => {
        expect(countAt(clock, -100)).toBe(0);
        expect(countAt(clock, 9999)).toBe(6);
        expect(countAt(clock, Number.NaN)).toBe(0);
    });

    it("gives the same answer with any hint", () => {
        for (const hint of [0, 2, 5, 99, -3])
            expect(countAt(clock, 2500, hint)).toBeCloseTo(4.5, 12);
    });
});

describe("show time at a count", () => {
    it("inverts countAt across tempos", () => {
        for (const c of [0, 0.5, 2.25, 4.5, 5.999])
            expect(countAt(clock, msAtCount(clock, c))).toBeCloseTo(c, 9);
        expect(msAtCount(clock, 4.5)).toBeCloseTo(2500, 9);
    });

    it("clamps to the show's start and end", () => {
        expect(msAtCount(clock, -1)).toBe(0);
        expect(msAtCount(clock, 99)).toBe(4000);
    });
});

describe("a moment before a count", () => {
    it("goes back through the tempo map: the same time on either side of a tempo change", () => {
        // 4 counts at 120 bpm, then 2 at 60 bpm: the change is at count 4
        // inside one tempo
        expect(countBefore(clock, 2, 0.3)).toBeCloseTo(1.4, 12);
        expect(countBefore(clock, 5.5, 0.3)).toBeCloseTo(5.2, 12);
        // just after the change, 0.3 s back is still in the fast counts
        expect(countBefore(clock, 4.1, 0.3)).toBeCloseTo(3.6, 12);
        // the time between is what was asked, wherever it lands
        for (const c of [0.7, 3.9, 4, 4.05, 4.2, 4.4, 5.9])
            for (const s of [0.12, 0.3])
                expect(
                    msAtCount(clock, c) -
                        msAtCount(clock, countBefore(clock, c, s)),
                ).toBeCloseTo(s * 1000, 9);
        // and it has no jump at the change
        expect(countBefore(clock, 4 - 1e-9, 0.3)).toBeCloseTo(
            countBefore(clock, 4 + 1e-9, 0.3),
            6,
        );
    });

    it("runs on at the first and last tempo outside the show", () => {
        expect(countBefore(clock, 0.1, 0.3)).toBeCloseTo(-0.5, 12);
        expect(countBefore(clock, -1, 0.5)).toBeCloseTo(-2, 12);
        // past the end, 60 bpm goes on
        expect(countBefore(clock, 7, 0.5)).toBeCloseTo(6.5, 12);
        expect(countBefore(clock, 6.2, 0.5)).toBeCloseTo(5.7, 12);
        // no beats at all: 120 bpm
        expect(countBefore(buildCountClock([]), 3, 0.25)).toBeCloseTo(2.5, 12);
    });
});
