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
import { airBucket } from "../arc";
import { guardMoveOf, holdOf } from "../index";
import { palmOf } from "../pose";
import { sampleMove, type MoveContext } from "../sample";
import { checkMove } from "./checkMove";

const RIGHT_FLAT = holdOf("rifle", "rifle.rightFlat");
const LEFT_FLAT = holdOf("rifle", "rifle.leftFlat");
const VERTICAL = holdOf("rifle", "rifle.vertical");
const TOSS = guardMoveOf("builtin:rifle.toss1")!;
const AIR = TOSS.air!;

/** A cue of `length` counts in right flat, at 120 bpm unless told. */
const ctx = (length: number, secondsPerCount = 0.5): MoveContext => ({
    length,
    airSeconds: airBucket((length - 1) * secondsPerCount),
    from: RIGHT_FLAT,
    to: RIGHT_FLAT,
});
const at = (t: number, length = 2): Hold =>
    sampleMove(TOSS, ctx(length), t).hold;
/** A point `on` meters up the rifle from the wrist of the stock. */
const pointOn = (h: Hold, on: number): Vec3 =>
    add(h.instrument.origin, mul(h.instrument.bellAxis, on));

describe("the rifle single toss", () => {
    it("is one turn in the toaster plane about the bolt, with half a count of prep", () => {
        expect(TOSS).toMatchObject({
            id: "rifle.toss1",
            family: "rifle",
            kind: "toss",
            lead: 0.5,
        });
        expect(Math.abs(AIR.turns)).toBe(1);
        expect(AIR).toMatchObject({
            plane: "toaster",
            catchEarly: 0,
            minLength: 2,
        });
        // the bolt plate runs from 0.045 to 0.205 m up the rifle (guard.ts)
        expect(AIR.balance).toBeGreaterThan(0.045);
        expect(AIR.balance).toBeLessThan(0.205);
    });

    it("passes the move checks in right flat", () =>
        checkMove(TOSS, {
            from: RIGHT_FLAT,
            to: RIGHT_FLAT,
            lengths: [2, 3, 6],
        }));

    it("passes the move checks from and into every rifle position", () => {
        const all = [RIGHT_FLAT, LEFT_FLAT, VERTICAL];
        for (const from of all)
            for (const to of all) checkMove(TOSS, { from, to });
    });

    it("releases at shoulder height and peaks about 1 ft above it at 120 bpm, length 2", () => {
        const release = pointOn(at(0), AIR.balance)[1];
        expect(release).toBeGreaterThan(1.3);
        expect(release).toBeLessThan(1.5);
        let peak = -Infinity;
        for (let t = 0; t <= 1; t += 1 / 240)
            peak = Math.max(peak, pointOn(at(t), AIR.balance)[1]);
        expect(peak - release).toBeGreaterThan(0.28);
        expect(peak - release).toBeLessThan(0.33);
    });

    it("rises through the prep without a dip", () => {
        let last = pointOn(at(-0.5), AIR.balance)[1];
        for (let t = -0.5 + 1 / 60; t <= 0; t += 1 / 60) {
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
        const caught = at(1);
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

    it("is caught level on count 2: right hand under at the neck, left over the muzzle end, wrists below elbows", () => {
        const s = sampleMove(TOSS, ctx(2), 1);
        expect(s.inAir).toBe(false);
        const h = s.hold;
        expect(h.instrument.bellAxis[0]).toBeGreaterThan(0.999); // level, muzzle to the performer's left
        expect(h.instrument.capsAxis[1]).toBeGreaterThan(0.999); // top up
        // each hand's middle is at the rifle: the right at the neck, on
        // the wood's underside just below the rifle's line, the left near
        // the muzzle
        const middle = (arm: Hold["right"]) =>
            add(arm.wrist, mul(arm.fingers, 0.075));
        expect(middle(h.right)[0]).toBeCloseTo(pointOn(h, 0)[0], 6);
        expect(middle(h.right)[2]).toBeCloseTo(pointOn(h, 0)[2], 6);
        expect(pointOn(h, 0)[1] - middle(h.right)[1]).toBeCloseTo(0.04, 6);
        expect(middle(h.left)[0]).toBeGreaterThan(pointOn(h, 0.5)[0]);
        expect(middle(h.left)[0]).toBeLessThan(pointOn(h, 0.61)[0]);
        // under and over
        expect(h.right.wrist[1]).toBeLessThan(h.instrument.origin[1]);
        expect(palmOf("right", h.right)[1]).toBeGreaterThan(0.95);
        expect(h.left.wrist[1]).toBeGreaterThan(h.instrument.origin[1]);
        expect(palmOf("left", h.left)[1]).toBeLessThan(-0.95);
        expect(h.right.wrist[1]).toBeLessThan(h.right.elbow[1]);
        expect(h.left.wrist[1]).toBeLessThan(h.left.elbow[1]);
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
            const air = length - 1;
            // the middle half of the air time
            for (let i = 0; i <= 20; i++) {
                const t = air * (0.25 + (0.5 * i) / 20);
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

    it("has the hands on the catch grips by the catch, not after it", () => {
        for (const length of [2, 3]) {
            const air = length - 1;
            const before = sampleMove(TOSS, ctx(length), air - 1e-6).hold;
            const caught = sampleMove(TOSS, ctx(length), air).hold;
            for (const side of ["right", "left"] as const)
                for (let i = 0; i < 3; i++)
                    expect(before[side].wrist[i]).toBeCloseTo(
                        caught[side].wrist[i],
                        4,
                    );
        }
    });

    it("looks up 25 degrees while the piece is up, and not before or after", () => {
        expect(at(1.5, 4).head).toEqual({ pitch: 25, roll: 0, yaw: 0 });
        expect(at(0, 4).head).toBeUndefined();
        expect(at(4, 4).head).toBeUndefined();
    });
});
