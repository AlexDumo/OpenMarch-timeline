// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    FOREARM,
    SHOULDER_L,
    SHOULDER_R,
    UPPER_ARM,
    add,
    mul,
    sub,
    unit,
} from "../../instruments/arm";
import type { Hold } from "../../instruments/holds";
import type { Vec3 } from "../../instruments/mesh";
import { peakOf } from "../arc";
import { frameOf, toFrame } from "../frame";
import { guardMoveOf, holdOf } from "../index";
import { palmOf } from "../pose";
import {
    HANDS_EARLY,
    moveSpan,
    naturalCounts,
    nudgeOf,
    sampleMove,
    type MoveContext,
} from "../sample";
import { checkMove } from "./checkMove";

const RIGHT_FLAT = holdOf("rifle", "rifle.rightFlat");
const LEFT_FLAT = holdOf("rifle", "rifle.leftFlat");
const VERTICAL = holdOf("rifle", "rifle.vertical");
const TOSS = guardMoveOf("builtin:rifle.toss")!;
const AIR = TOSS.air!;

/** A toss of `turns` cued for `length` counts out of right flat, at 120 bpm unless told. */
const ctx = (
    length: number,
    turns = 1,
    secondsPerCount = 0.5,
): MoveContext => ({
    length,
    turns,
    nudge: nudgeOf(
        TOSS,
        { from: RIGHT_FLAT, to: RIGHT_FLAT, turns },
        length * secondsPerCount,
    ),
    from: RIGHT_FLAT,
    to: RIGHT_FLAT,
});
const at = (t: number, length = 1, turns = 1): Hold =>
    sampleMove(TOSS, ctx(length, turns), t).hold;
/** How far above level the rifle's muzzle is, degrees (below: negative). */
const tiltAt = (h: Hold): number =>
    (Math.asin(h.instrument.bellAxis[1]) * 180) / Math.PI;
/** A point `on` meters up the rifle from the wrist of the stock. */
const pointOn = (h: Hold, on: number): Vec3 =>
    add(h.instrument.origin, mul(h.instrument.bellAxis, on));
/** Whole turns of the rifle in the plane across the body from count 0 to `until`, clockwise as the performer sees it. */
function turnsSeen(c: MoveContext, until: number): number {
    let total = 0;
    let last: Vec3 | null = null;
    const n = 2400;
    for (let i = 0; i <= n; i++) {
        const z = sampleMove(TOSS, c, (until * i) / n).hold.instrument.bellAxis;
        if (last)
            total += Math.atan2(
                last[0] * z[1] - last[1] * z[0],
                last[0] * z[0] + last[1] * z[1],
            );
        last = z;
    }
    return total / (2 * Math.PI);
}
const FT = 0.3048;
/** How high the balance point gets in the air, meters above the floor. */
function peakHeight(c: MoveContext): number {
    let peak = -Infinity;
    for (let i = 0; i <= 600; i++)
        peak = Math.max(
            peak,
            pointOn(
                sampleMove(TOSS, c, (c.length * i) / 600).hold,
                AIR.balance,
            )[1],
        );
    return peak;
}
/** The counts a toss of `turns` out of right flat takes at `secondsPerCount`. */
const natural = (turns: number, secondsPerCount: number) =>
    naturalCounts(
        TOSS,
        { from: RIGHT_FLAT, to: RIGHT_FLAT, turns },
        secondsPerCount,
    );

describe("the rifle toss", () => {
    it("is thrown by its number in the toaster plane about the bolt, and ends in right flat", () => {
        expect(TOSS).toMatchObject({
            id: "rifle.toss",
            family: "rifle",
            kind: "toss",
            ends: "rifle.rightFlat",
        });
        // half a count into the dip and a count from the dip to the release
        expect(TOSS.lead).toBe(1.5);
        expect(TOSS.dip).toBe(45);
        expect(AIR).toMatchObject({ plane: "toaster", turns: "setting" });
        // the bolt plate runs from 0.045 to 0.205 m up the rifle (guard.ts)
        expect(AIR.balance).toBeGreaterThan(0.045);
        expect(AIR.balance).toBeLessThan(0.205);
    });

    it("passes the move checks out of right flat, at every number's natural length and a count either side", () => {
        for (const turns of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
            for (const spc of [60 / 90, 0.5, 60 / 180]) {
                const counts = natural(turns, spc);
                checkMove(TOSS, {
                    from: RIGHT_FLAT,
                    to: RIGHT_FLAT,
                    turns: [turns],
                    lengths: [Math.max(1, counts - 1), counts, counts + 1],
                });
            }
    });

    it("passes the move checks out of every rifle position", () => {
        for (const from of [RIGHT_FLAT, LEFT_FLAT, VERTICAL])
            checkMove(TOSS, { from, to: RIGHT_FLAT });
    });

    it("a 4 cued for 3 counts takes three counts and turns four times", () => {
        const c = ctx(3, 4);
        expect(sampleMove(TOSS, c, 0).inAir).toBe(false);
        expect(sampleMove(TOSS, c, 0.001).inAir).toBe(true);
        expect(sampleMove(TOSS, c, 2.999).inAir).toBe(true);
        expect(sampleMove(TOSS, c, 3).inAir).toBe(false);
        expect(turnsSeen(c, 3)).toBeCloseTo(4 - 30 / 360, 2);
        expect(sampleMove(TOSS, c, 1.5).turnRate).toBeCloseTo(-4 / 3, 9);
    });

    it("a 1 is caught one count after its release", () => {
        const c = ctx(1, 1);
        expect(sampleMove(TOSS, c, 0.999).inAir).toBe(true);
        expect(sampleMove(TOSS, c, 1).inAir).toBe(false);
        expect(sampleMove(TOSS, c, 1).hold).toEqual(RIGHT_FLAT);
    });

    it("is caught exactly in right flat, and the row ends there", () => {
        for (const [length, turns] of [
            [1, 1],
            [3, 4],
            [4, 6],
        ]) {
            const c = { ...ctx(length, turns), from: VERTICAL };
            const s = sampleMove(TOSS, c, length);
            expect(s.hold).toEqual(holdOf("rifle", "rifle.rightFlat"));
            expect(s.on).toEqual({ right: true, left: true });
            expect(sampleMove(TOSS, c, length + 0.5).hold).toEqual(RIGHT_FLAT);
            expect(moveSpan(TOSS, length)).toEqual({
                lead: TOSS.lead,
                total: TOSS.lead + length,
            });
            // the rifle comes down into the hands: no step at the catch beyond its fall
            const before = sampleMove(TOSS, c, length - 1e-6).hold;
            for (let i = 0; i < 3; i++) {
                expect(before.instrument.origin[i]).toBeCloseTo(
                    RIGHT_FLAT.instrument.origin[i],
                    4,
                );
                expect(before.instrument.bellAxis[i]).toBeCloseTo(
                    RIGHT_FLAT.instrument.bellAxis[i],
                    4,
                );
            }
        }
    });

    it("has the hands at the catch grips a quarter count before the catch, and still until it", () => {
        expect(HANDS_EARLY).toBe(0.25);
        // the shortest air the checks play, and longer ones
        for (const [length, turns] of [
            [1, 1],
            [1, 6],
            [2, 2],
            [4, 6],
        ])
            for (let i = 0; i <= 15; i++) {
                const t =
                    length - 0.25 + (0.25 * i) / 15 - (i === 15 ? 1e-9 : 0);
                const s = sampleMove(TOSS, ctx(length, turns), t);
                expect(s.inAir).toBe(true);
                for (const side of ["right", "left"] as const) {
                    for (let k = 0; k < 3; k++) {
                        expect(s.hold[side].wrist[k]).toBeCloseTo(
                            RIGHT_FLAT[side].wrist[k],
                            6,
                        );
                        expect(s.hold[side].elbow[k]).toBeCloseTo(
                            RIGHT_FLAT[side].elbow[k],
                            6,
                        );
                        expect(s.hold[side].fingers[k]).toBeCloseTo(
                            RIGHT_FLAT[side].fingers[k],
                            6,
                        );
                    }
                    expect(s.hold[side].handTurn).toBeCloseTo(
                        RIGHT_FLAT[side].handTurn!,
                        6,
                    );
                }
            }
    });

    it("every number peaks within 5% of its height in the table at its natural length, at 90, 120 and 180 bpm (owner, 2026-12-12)", () => {
        for (let turns = 1; turns <= 10; turns++)
            for (const bpm of [90, 120, 180]) {
                const spc = 60 / bpm;
                const peak = peakHeight(ctx(natural(turns, spc), turns, spc));
                expect(
                    Math.abs(peak - peakOf(turns)) / peakOf(turns),
                    `a ${turns} at ${bpm} bpm peaks at ${(peak / FT).toFixed(1)} ft`,
                ).toBeLessThan(0.05);
            }
    });

    it("takes its natural length from its height: a 1, a 4, a 6 and a 10 at 100, 120 and 180 bpm", () => {
        const at = (turns: number) =>
            [100, 120, 180].map((bpm) => natural(turns, 60 / bpm));
        expect(at(1)).toEqual([1, 1, 1]);
        expect(at(4)).toEqual([2, 2, 3]);
        expect(at(6)).toEqual([3, 3, 5]);
        expect(at(10)).toEqual([4, 5, 7]);
    });

    it("a 6 at 120 bpm peaks within 10% of 15 ft whether it is cued for 3 counts or 4", () => {
        const [three, four] = [3, 4].map(
            (length) => peakHeight(ctx(length, 6, 0.5)) / FT,
        );
        expect(Math.abs(three - 15) / 15).toBeLessThan(0.1);
        expect(Math.abs(four - 15) / 15).toBeLessThan(0.1);
        // both within a quarter of its natural time: the same height, in steps
        expect(four).toBeCloseTo(three, 3);
        // a good deal longer is a little higher, and no more than a tenth of the rise
        const six = peakHeight(ctx(6, 6, 0.5)) / FT;
        expect(six).toBeGreaterThan(four + 0.4);
        expect(six).toBeLessThan(15 * 1.1);
        expect(turnsSeen(ctx(4, 6, 0.5), 4)).toBeCloseTo(6 - 30 / 360, 2);
    });

    it("a 3 and a 4 cued for the same counts differ in height as well as spin", () => {
        const [three, four] = [3, 4].map((turns) => peakHeight(ctx(2, turns)));
        expect(four - three).toBeGreaterThan(0.4);
    });

    it("a 10 never peaks above 30 ft, cued for anything from 1 to 12 counts", () => {
        for (let length = 1; length <= 12; length++)
            for (const spc of [60 / 180, 0.5, 1])
                expect(
                    peakHeight(ctx(length, 10, spc)) / FT,
                    `${length} counts at ${spc} s`,
                ).toBeLessThan(30);
    });

    it("a 6 at 60 bpm cued for six counts is six seconds up: it still peaks near 15 ft, turns six times and nothing is NaN", () => {
        const c = ctx(6, 6, 1);
        expect(peakHeight(c) / FT).toBeLessThan(15 * 1.1);
        expect(peakHeight(c) / FT).toBeGreaterThan(15);
        expect(turnsSeen(c, 6)).toBeCloseTo(6 - 30 / 360, 2);
        const numbers = (v: unknown): number[] =>
            typeof v === "number"
                ? [v]
                : v && typeof v === "object"
                  ? Object.values(v).flatMap(numbers)
                  : [];
        for (let t = -2; t <= 7; t += 1 / 30)
            expect(
                numbers(sampleMove(TOSS, c, t).hold).every(Number.isFinite),
            ).toBe(true);
        expect(sampleMove(TOSS, c, 6).hold).toEqual(RIGHT_FLAT);
    });

    it("a toss with no time for its prep still reaches its number's height, from the position itself", () => {
        for (const turns of [2, 6]) {
            const length = natural(turns, 0.5);
            const peak = peakHeight({ ...ctx(length, turns), prep: 0 });
            expect(
                Math.abs(peak - peakOf(turns)) / peakOf(turns),
                `a ${turns} peaks at ${(peak / FT).toFixed(1)} ft`,
            ).toBeLessThan(0.05);
        }
    });

    it("releases at shoulder height", () => {
        const release = pointOn(at(0), AIR.balance)[1];
        expect(release).toBeGreaterThan(1.3);
        expect(release).toBeLessThan(1.5);
    });

    describe("the dip, on the count before the release (owner, 2026-12-12)", () => {
        const LEAD = 1.5;
        const sample = (t: number, from = RIGHT_FLAT) =>
            sampleMove(TOSS, { ...ctx(1), from }, t);

        it("is the position underneath a count and a half before the release", () => {
            for (const from of [RIGHT_FLAT, LEFT_FLAT, VERTICAL]) {
                expect(sample(-LEAD, from).hold).toEqual(from);
                expect(sample(-LEAD - 0.5, from).hold).toEqual(from);
            }
        });

        it("has the rifle 45 degrees to the ground on the count before: the tip and the left hand down, the butt and the right hand up, both hands on", () => {
            for (const from of [RIGHT_FLAT, LEFT_FLAT, VERTICAL]) {
                const s = sample(-1, from);
                const h = s.hold;
                // the muzzle, on the performer's left, 45 degrees below level, in the plane across the body
                expect(Math.abs(tiltAt(h) + 45)).toBeLessThan(3);
                expect(h.instrument.bellAxis[0]).toBeGreaterThan(0.6);
                expect(h.instrument.bellAxis[2]).toBeCloseTo(0, 6);
                // the tip below the butt
                expect(pointOn(h, 0.61)[1]).toBeLessThan(pointOn(h, -0.3)[1]);
                // the left hand below where right flat has it, the right above
                expect(h.left.wrist[1]).toBeLessThan(RIGHT_FLAT.left.wrist[1]);
                expect(h.right.wrist[1]).toBeGreaterThan(
                    RIGHT_FLAT.right.wrist[1],
                );
                // below and above the flats' line, too
                expect(h.left.wrist[1]).toBeLessThan(
                    RIGHT_FLAT.instrument.origin[1],
                );
                expect(h.right.wrist[1]).toBeGreaterThan(
                    RIGHT_FLAT.instrument.origin[1],
                );
                expect(s.on).toEqual({ right: true, left: true });
                expect(s.inAir).toBe(false);
            }
        });

        it("has the hands on the release grips at the dip: the left under a third back from the tip, the right on top of the butt", () => {
            const dip = sample(-1).hold;
            const release = sample(0).hold;
            const frame = (h: Hold) => frameOf(h.instrument);
            // each hand's middle is where it is at the release, on the rifle
            for (const side of ["right", "left"] as const) {
                const middle = (h: Hold) =>
                    toFrame(
                        frame(h),
                        add(h[side].wrist, mul(h[side].fingers, 0.075)),
                    );
                const [a, b] = [middle(dip), middle(release)];
                // along the rifle and off its line; the fingers' lean turns with the rifle
                expect(a[2]).toBeCloseTo(b[2], 6);
                expect(a[1]).toBeCloseTo(b[1], 6);
            }
        });

        it("swings up through level from the dip and reaches the release pose on the click, gathering speed", () => {
            const tilts: number[] = [];
            for (let i = 0; i <= 60; i++)
                tilts.push(tiltAt(sample(-1 + i / 60).hold));
            // only ever up
            for (let i = 1; i < tilts.length; i++)
                expect(tilts[i]).toBeGreaterThanOrEqual(tilts[i - 1] - 1e-9);
            // level somewhere between the dip and the release, and 30 degrees up at it
            expect(tilts[0]).toBeLessThan(-40);
            expect(tilts.some((v) => Math.abs(v) < 1.5)).toBe(true);
            expect(tilts[60]).toBeCloseTo(30, 6);
            // the throw: slow out of the dip, fastest into the release
            const first = tilts[15] - tilts[0];
            const last = tilts[60] - tilts[45];
            expect(last).toBeGreaterThan(3 * first);
            // and the air turns on the way the swing goes: the muzzle keeps coming up
            expect(tiltAt(sample(0.05).hold)).toBeGreaterThan(30);
        });

        it("barely tilts while the first hand is going round it: the rifle goes into the dip when that hand has it again", () => {
            // out of right flat the left hand goes first, for a little over the first quarter count
            let off = 0;
            for (let i = 1; i <= 60; i++) {
                const t = -LEAD + (0.5 * i) / 60;
                const s = sample(t);
                if (s.on.left) break;
                off = i;
                expect(s.on.right, `t=${t}`).toBe(true);
                expect(Math.abs(tiltAt(s.hold)), `t=${t}`).toBeLessThan(8);
            }
            // it is off for about half of the half count, and the rifle then tilts the rest of the way
            expect(off).toBeGreaterThan(24);
            expect(off).toBeLessThan(36);
            expect(tiltAt(sample(-1).hold)).toBeLessThan(-42);
        });

        it("has the right elbow out to the performer's right at the dip, the forearm near level, and out still at the release", () => {
            for (const from of [RIGHT_FLAT, LEFT_FLAT, VERTICAL]) {
                const dip = sample(-1, from).hold.right;
                // out beside the shoulder, at about its height
                expect(dip.elbow[0]).toBeLessThan(SHOULDER_R[0] - 0.15);
                expect(Math.abs(dip.elbow[1] - SHOULDER_R[1])).toBeLessThan(
                    0.06,
                );
                // the forearm within 20 degrees of level, from the elbow forward to the hand
                const forearm = unit(sub(dip.wrist, dip.elbow));
                expect(Math.abs(forearm[1])).toBeLessThan(
                    Math.sin(Math.PI / 9),
                );
                expect(forearm[2]).toBeGreaterThan(0.9);
            }
            const [dip, release] = [sample(-1).hold, sample(0).hold];
            // by the release it is out beside the shoulder, at about its height or below
            expect(release.right.elbow[0]).toBeLessThan(SHOULDER_R[0] - 0.12);
            expect(release.right.elbow[1]).toBeLessThan(SHOULDER_R[1] + 0.05);
            // the rifle is well in front of the body at the dip: clear of the chest by a forearm's width
            expect(dip.instrument.origin[2]).toBeGreaterThan(0.25);
        });

        it("keeps the rifle out of the head and the torso through the dip, and passes the checks from every position", () => {
            for (const from of [RIGHT_FLAT, LEFT_FLAT, VERTICAL])
                checkMove(TOSS, {
                    from,
                    to: RIGHT_FLAT,
                    lengths: [1],
                    turns: [1],
                });
        });
    });

    it("rises through the swing from the dip", () => {
        let last = pointOn(at(-1), AIR.balance)[1];
        for (let t = -1 + 1 / 60; t <= 0; t += 1 / 60) {
            const y = pointOn(at(t), AIR.balance)[1];
            expect(y).toBeGreaterThanOrEqual(last - 1e-9);
            last = y;
        }
    });

    it("turns the way the push sends it: the butt goes down and the muzzle comes up over the top", () => {
        // the prep: the right hand has pushed the butt below the muzzle by the release
        const release = at(0);
        expect(release.instrument.bellAxis[0]).toBeGreaterThan(0.5); // muzzle still to the performer's left
        expect(pointOn(release, -0.3)[1]).toBeLessThan(
            pointOn(release, 0.61)[1],
        );
        // a quarter of the way through the air the muzzle points up
        const quarter = at(0.25).instrument.bellAxis;
        expect(quarter[1]).toBeGreaterThan(0.8);
        // halfway, to the performer's right
        expect(at(0.5).instrument.bellAxis[0]).toBeLessThan(-0.8);
        // and it stays in the plane across the body
        for (const t of [0, 0.25, 0.5, 0.75, 1])
            expect(at(t).instrument.bellAxis[2]).toBeCloseTo(0, 9);
    });

    it("leaves the hands with the left under a third back from the tip and the right over the butt, and lands with them traded (owner, 2026-12-11)", () => {
        /** How far above the rifle's line a wrist is: along the rifle's top. */
        const above = (h: Hold, arm: Hold["right"]) =>
            arm.wrist.reduce(
                (sum, v, i) =>
                    sum +
                    (v - h.instrument.origin[i]) * h.instrument.capsAxis[i],
                0,
            );
        /** How far up the rifle from the wrist of the stock a hand's middle is. */
        const along = (h: Hold, arm: Hold["right"]) =>
            add(arm.wrist, mul(arm.fingers, 0.075)).reduce(
                (sum, v, i) =>
                    sum +
                    (v - h.instrument.origin[i]) * h.instrument.bellAxis[i],
                0,
            );
        /** The same for the fingertips, a hand's length (0.15 m) from the wrist. */
        const tipsAbove = (h: Hold, arm: Hold["right"]) =>
            above(h, {
                ...arm,
                wrist: add(arm.wrist, mul(arm.fingers, 0.15)),
            });
        const LENGTH = 0.91;
        const [BUTT, TIP] = [-0.3, 0.61];
        const release = at(0);
        // left under, palm up, a third of the rifle back from the tip
        expect(above(release, release.left)).toBeLessThan(-0.02);
        expect(tipsAbove(release, release.left)).toBeLessThan(0);
        expect(palmOf("left", release.left)[1]).toBeGreaterThan(0.9);
        expect(along(release, release.left)).toBeCloseTo(TIP - LENGTH / 3, 2);
        // right on top of the butt, palm down
        expect(above(release, release.right)).toBeGreaterThan(0.02);
        expect(tipsAbove(release, release.right)).toBeGreaterThan(0);
        expect(palmOf("right", release.right)[1]).toBeLessThan(-0.9);
        expect(along(release, release.right)).toBeLessThan(BUTT + 0.08);
        expect(along(release, release.right)).toBeGreaterThan(BUTT);
        const caught = at(1 - 1e-9);
        // left on top of the edge of the tip, palm down
        expect(above(caught, caught.left)).toBeGreaterThan(0.02);
        expect(tipsAbove(caught, caught.left)).toBeGreaterThan(0);
        expect(palmOf("left", caught.left)[1]).toBeLessThan(-0.9);
        expect(along(caught, caught.left)).toBeGreaterThan(TIP - 0.08);
        expect(along(caught, caught.left)).toBeLessThan(TIP);
        // right under the curve where the butt meets the middle, palm up
        expect(above(caught, caught.right)).toBeLessThan(-0.02);
        expect(tipsAbove(caught, caught.right)).toBeLessThan(0);
        expect(palmOf("right", caught.right)[1]).toBeGreaterThan(0.9);
        expect(along(caught, caught.right)).toBeCloseTo(0, 3);
    });

    it("waits with the left arm straight up and the right straight down by the leg while the rifle is up (owner, 2026-12-11)", () => {
        const REACH = UPPER_ARM + FOREARM;
        const above: Vec3 = [
            SHOULDER_L[0],
            SHOULDER_L[1] + REACH,
            SHOULDER_L[2],
        ];
        const below: Vec3 = [
            SHOULDER_R[0],
            SHOULDER_R[1] - REACH,
            SHOULDER_R[2],
        ];
        const gap = (a: Vec3, b: Vec3) =>
            Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        /** How far from straight an arm's elbow is, degrees. */
        const bend = (shoulder: Vec3, arm: Hold["right"]) => {
            const upper = unit(sub(arm.elbow, shoulder));
            const fore = unit(sub(arm.wrist, arm.elbow));
            return (
                (Math.acos(
                    Math.min(
                        1,
                        upper[0] * fore[0] +
                            upper[1] * fore[1] +
                            upper[2] * fore[2],
                    ),
                ) *
                    180) /
                Math.PI
            );
        };
        for (const length of [2, 3]) {
            const air = length;
            // after the arms have left the release, until they start down for the catch
            for (let i = 0; i <= 20; i++) {
                const t = 0.35 + ((air - 1.1) * i) / 20;
                const s = sampleMove(TOSS, ctx(length), t);
                const where = `L${length} t=${t.toFixed(3)}`;
                expect(s.inAir, where).toBe(true);
                expect(s.on, where).toEqual({ right: false, left: false });
                const { left, right } = s.hold;
                expect(gap(left.wrist, above), `${where} left`).toBeLessThan(
                    0.03,
                );
                expect(bend(SHOULDER_L, left), `${where} left`).toBeLessThan(5);
                // fingers in line with the forearm: a flat hand, straight up
                expect(left.fingers[1], where).toBeGreaterThan(0.99);
                // straight down, outside the thigh: no further in than the shoulder
                expect(gap(right.wrist, below), `${where} right`).toBeLessThan(
                    0.03,
                );
                expect(right.wrist[0], where).toBeLessThanOrEqual(
                    SHOULDER_R[0],
                );
                expect(bend(SHOULDER_R, right), `${where} right`).toBeLessThan(
                    5,
                );
                expect(right.fingers[1], where).toBeLessThan(-0.99);
                // palms in toward the body
                expect(palmOf("left", left)[0], where).toBeLessThan(-0.9);
                expect(palmOf("right", right)[0], where).toBeGreaterThan(0.9);
            }
        }
    });

    it("a toss right behind another leaves from where the performer is: with no time for a prep, from the position itself", () => {
        const none = { ...ctx(2, 2), prep: 0 };
        expect(moveSpan(TOSS, 2, 0)).toEqual({ lead: 0, total: 2 });
        expect(sampleMove(TOSS, none, 0).hold).toEqual(RIGHT_FLAT);
        const first = sampleMove(TOSS, none, 1e-6).hold;
        for (let i = 0; i < 3; i++)
            expect(first.instrument.origin[i]).toBeCloseTo(
                RIGHT_FLAT.instrument.origin[i],
                4,
            );
        // a count: it starts on the dip's count in right flat and goes straight into a quick dip and throw
        const count = { ...ctx(2, 2), prep: 1 };
        expect(sampleMove(TOSS, count, -1).hold).toEqual(RIGHT_FLAT);
        expect(tiltAt(sampleMove(TOSS, count, -0.5).hold)).toBeLessThan(-15);
        expect(sampleMove(TOSS, count, 0).hold).toEqual(at(0, 2, 2));
        // a quarter count: less than it takes to leave the position, so it is released part of the way up
        const quarter = { ...ctx(2, 2), prep: 0.25 };
        expect(sampleMove(TOSS, quarter, -0.25).hold).toEqual(RIGHT_FLAT);
        const release = pointOn(
            sampleMove(TOSS, quarter, 0).hold,
            AIR.balance,
        )[1];
        expect(release).toBeGreaterThan(1.08);
        expect(release).toBeLessThan(pointOn(at(0), AIR.balance)[1]);
    });

    it("looks up 25 degrees while the piece is up, and not before or after", () => {
        expect(at(1.5, 4).head).toEqual({ pitch: 25, roll: 0, yaw: 0 });
        expect(at(0, 4).head).toBeUndefined();
        expect(at(4, 4).head).toBeUndefined();
    });
});
