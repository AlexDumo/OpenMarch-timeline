// @vitest-environment node
import { describe, expect, it } from "vitest";
import { circleSpots, outlineCircle } from "../../circle/circleGeometry";
import { circleTool } from "../../circle/circleTool";
import type { XY } from "../../types";
import type { KindLoop } from "../loop";
import {
    loopParamAt,
    loopParamNear,
    loopPointAt,
    loopTrack,
    loopWaysAt,
    maxSlide,
    nearestRound,
    slideDragTo,
    slideGrab,
    signedSpots,
    slidSpots,
    typedSlide,
} from "../loopSlide";

/**
 * The slide's drag (bean council D7, P7): how far round a loop a point is, in spots; a drag that
 * goes on round past a full loop gives laps, up to 8, and snaps to whole spots either way.
 */

const N = 12;
const circleParams = outlineCircle({ x: 400, y: 300 }, 24, 0);
const circle = circleTool.loop!(circleParams, N)!;
const spots = circleSpots(circleParams, N);

/** A square whose spots are its sides' middles: its corners hold none */
const square: KindLoop = {
    start: { x: 0, y: -10 },
    legs: [
        { at: { x: 10, y: -10 } },
        { at: { x: 10, y: 0 }, slot: 1 },
        { at: { x: 10, y: 10 } },
        { at: { x: 0, y: 10 }, slot: 2 },
        { at: { x: -10, y: 10 } },
        { at: { x: -10, y: 0 }, slot: 3 },
        { at: { x: -10, y: -10 } },
        { at: { x: 0, y: -10 }, slot: 0 },
    ],
};

const near = (a: XY, b: XY, tol = 1e-6) =>
    Math.hypot(a.x - b.x, a.y - b.y) <= tol;

describe("how far round a loop a point is", () => {
    it("is k on slot k's spot, all the way round a circle", () => {
        const track = loopTrack(circle)!;
        expect(track.n).toBe(N);
        spots.forEach((p, k) => {
            const { t, off } = loopParamAt(track, p);
            expect(off).toBeLessThan(1e-6);
            expect(Math.min(Math.abs(t - k), Math.abs(t - k - N))).toBeLessThan(
                1e-6,
            );
            expect(near(loopPointAt(track, k), p)).toBe(true);
        });
    });

    it("grows with the length walked between spots, so a corner between two counts halfway", () => {
        const track = loopTrack(square)!;
        expect(track.n).toBe(4);
        expect(loopParamAt(track, { x: 10, y: -10 }).t).toBeCloseTo(0.5, 9);
        expect(loopParamAt(track, { x: 10, y: -5 }).t).toBeCloseTo(0.75, 9);
        // Off the loop: the nearest point of it, and how far off
        const out = loopParamAt(track, { x: 14, y: 0 });
        expect(out.t).toBeCloseTo(1, 9);
        expect(out.off).toBeCloseTo(4, 9);
        expect(near(loopPointAt(track, 2.5), { x: -10, y: 10 })).toBe(true);
    });

    it("gives both ways along the loop at a spot, for the grab cue", () => {
        const ways = loopWaysAt(loopTrack(square)!, 1);
        expect(ways).toHaveLength(2);
        expect(ways[0]!.y).toBeCloseTo(1, 9);
        expect(ways[1]!.y).toBeCloseTo(-1, 9);
    });
});

describe("a slide's drag", () => {
    /** The drag from slot 0's spot, followed through `ts` (spots round) */
    const dragThrough = (ts: number[], from = 0, t0 = 0) => {
        let drag = slideGrab(t0, from);
        let slid = from;
        for (const t of ts) {
            const next = slideDragTo(drag, ((t % N) + N) % N, N);
            drag = next.drag;
            slid = next.spots;
        }
        return slid;
    };

    it("snaps to the nearest spot", () => {
        expect(dragThrough([1.2, 2.4, 3.4])).toBe(3);
        expect(dragThrough([0.4])).toBe(0);
        expect(dragThrough([0.6])).toBe(1);
    });

    it("goes on round past a full loop: laps", () => {
        const round = Array.from({ length: 30 }, (_, i) => i * 0.5);
        expect(dragThrough(round)).toBe(Math.round(29 * 0.5));
        expect(dragThrough([...round, 16, 17, 18])).toBe(18);
    });

    it("goes the other way below 0, and back through it", () => {
        expect(dragThrough([-0.5, -1, -2])).toBe(-2);
        expect(dragThrough([-1, -2, -1, 0, 1])).toBe(1);
        expect(Object.is(dragThrough([0.2, -0.2]), -0)).toBe(false);
    });

    it("stops at 8 laps either way, and comes back as soon as the pointer does", () => {
        const far = Array.from({ length: 220 }, (_, i) => i * 0.5);
        expect(dragThrough(far)).toBe(maxSlide(N));
        // Held at 8 laps, with the pointer gone on past: one spot back is one spot back
        expect(dragThrough([...far, far.at(-1)! - 1])).toBe(maxSlide(N) - 1);
        const back = Array.from({ length: 220 }, (_, i) => -i * 0.5);
        expect(dragThrough(back)).toBe(-maxSlide(N));
    });

    it("holds at 8 laps while the pointer goes on round, never dropping back (8 spots)", () => {
        const n = 8;
        let drag = slideGrab(0, 0);
        const seen: number[] = [];
        for (let i = 1; i <= 12 * n * 4; i++) {
            const next = slideDragTo(drag, (((i / 4) % n) + n) % n, n);
            drag = next.drag;
            seen.push(next.spots);
        }
        expect(seen.at(-1)).toBe(maxSlide(n));
        seen.forEach((k, i) => {
            if (i > 0) expect(k).toBeGreaterThanOrEqual(seen[i - 1]!);
        });
    });

    it("starts from the slide shown: a slid shape grabbed again goes on from there", () => {
        // Grabbed on the member slid to slot 5 with the slide at 3, dragged two spots on
        expect(dragThrough([5.5, 6, 7], 3, 5)).toBe(5);
        // The limit counts from the shape's own spots, not from the grab
        const far = Array.from({ length: 220 }, (_, i) => 5 + i * 0.5);
        expect(dragThrough(far, 3, 5)).toBe(maxSlide(N));
    });

    it("follows a loop that crosses itself through the crossing, on the branch it's on", () => {
        // A bow tie: slot 0 at the bottom left, the legs crossing at the middle twice
        const bowTie: KindLoop = {
            start: { x: -10, y: -10 },
            legs: [
                { at: { x: 10, y: 10 }, slot: 1 },
                { at: { x: 10, y: -10 }, slot: 2 },
                { at: { x: -10, y: 10 }, slot: 3 },
                { at: { x: -10, y: -10 }, slot: 0 },
            ],
        };
        const track = loopTrack(bowTie)!;
        expect(track.n).toBe(4);
        // Both crossings are the same point: the whole loop's nearest can't tell them apart
        expect(near(loopPointAt(track, 0.5), loopPointAt(track, 2.5))).toBe(
            true,
        );
        let drag = slideGrab(0, 0);
        let slid = 0;
        for (let i = 1; i <= 40; i++) {
            const pointer = loopPointAt(track, i / 10);
            const { t } = loopParamNear(track, pointer, drag.at);
            const next = slideDragTo(drag, t, track.n);
            drag = next.drag;
            slid = next.spots;
            expect(drag.at).toBeCloseTo(i / 10, 9);
        }
        // Once round, crossing twice: a lap, not one short
        expect(slid).toBe(4);
    });

    it("takes the pointer where it went when another part of the loop is plainly nearer", () => {
        const track = loopTrack(circle)!;
        // From slot 0's spot straight to slot 6's, across the circle
        expect(loopParamNear(track, spots[6]!, 0).t).toBeCloseTo(6, 6);
        // Near where it was, the way round nearest it
        expect(loopParamNear(track, spots[11]!, 0.2).t).toBeCloseTo(-1, 6);
    });

    it("unwraps to the nearest way round", () => {
        expect(nearestRound(0.5, 11.9, N)).toBeCloseTo(12.5, 9);
        expect(nearestRound(11.5, 0.2, N)).toBeCloseTo(-0.5, 9);
    });
});

describe("where the slide puts the members", () => {
    it("on the spot that many on, round either way", () => {
        const starts = [0, 5, 11];
        for (const k of [3, -2, 12, 27, -30]) {
            const at = slidSpots(circle, starts, k);
            starts.forEach((slot, i) =>
                expect(near(at[i]!, spots[(((slot + k) % N) + N) % N]!)).toBe(
                    true,
                ),
            );
        }
    });
});

describe("a typed slide", () => {
    it("is a whole number of spots, 8 laps at most either way", () => {
        expect(typedSlide("3", N)).toBe(3);
        expect(typedSlide(" -2 ", N)).toBe(-2);
        expect(typedSlide("−2", N)).toBe(-2);
        expect(typedSlide("+15", N)).toBe(15);
        expect(typedSlide("0", N)).toBe(0);
        expect(typedSlide("96", N)).toBe(96);
        // Past 8 laps it's held there, as the drag is
        expect(typedSlide("97", N)).toBe(96);
        expect(typedSlide("−500", N)).toBe(-96);
        expect(typedSlide("99999999999999999999", N)).toBe(96);
        expect(typedSlide("1.5", N)).toBeNull();
        expect(typedSlide("", N)).toBeNull();
        expect(typedSlide("three", N)).toBeNull();
    });

    it("is written with a minus sign below 0, and reads back as typed", () => {
        expect(signedSpots(-3)).toBe("\u22123");
        expect(signedSpots(0)).toBe("0");
        expect(signedSpots(17)).toBe("17");
        expect(typedSlide(signedSpots(-3), N)).toBe(-3);
    });
});
