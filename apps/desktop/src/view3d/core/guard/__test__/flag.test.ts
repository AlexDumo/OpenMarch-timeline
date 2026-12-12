// @vitest-environment node
import { describe, expect, it } from "vitest";
import { add, dot, mul, sub } from "../../instruments/arm";
import { SHOULDER_L, type Hold } from "../../instruments/holds";
import type { Vec3 } from "../../instruments/mesh";
import { guardMoveOf, holdOf } from "../index";
import { sampleMove, type MoveContext } from "../sample";
import { checkMove } from "./checkMove";

const UP = holdOf("flag", "up");
const SPIN = guardMoveOf("builtin:flag.dropSpin")!;
const BELLY: Vec3 = [0, 1.1, 0.2];
/** Along the pole from the right hand's grip (guard.ts): the bottom cap and the tip. */
const BOTTOM_CAP = -0.6;
const TIP = 1.23;
/** The tape where the silk starts. */
const TAB = 0.345;

const ctx = (length: number): MoveContext => ({
    length,
    from: UP,
    to: UP,
});
const sample = (t: number, length = 4) => sampleMove(SPIN, ctx(length), t);
const at = (t: number, length = 4): Hold => sample(t, length).hold;
const pole = (t: number, length = 4): Vec3 => at(t, length).instrument.bellAxis;
const dist = (a: Vec3, b: Vec3) => Math.hypot(...sub(a, b));
/** How far a wrist is from the pole, end to end. */
function offPole(h: Hold, wrist: Vec3): number {
    const d = sub(wrist, h.instrument.origin);
    const z = h.instrument.bellAxis;
    const along = dot(d, z);
    const past = Math.max(BOTTOM_CAP - along, 0, along - TIP);
    return Math.hypot(...sub(d, mul(z, along)), past);
}

describe("the flag drop spin", () => {
    it("is a two-count loop in the toaster plane with no prep", () => {
        expect(SPIN).toMatchObject({
            id: "flag.dropSpin",
            family: "flag",
            kind: "spin",
            lead: 0,
            loop: 2,
        });
        expect(SPIN.plane ?? "toaster").toBe("toaster");
    });

    it("passes the move checks from the flag's up hold", () =>
        checkMove(SPIN, { from: UP, to: UP, lengths: [1, 2, 3, 4, 6] }));

    it("passes the move checks from and to the flag at the side", () => {
        const CARRY = holdOf("flag", "carry");
        checkMove(SPIN, { from: CARRY, to: CARRY });
        checkMove(SPIN, { from: UP, to: CARRY });
        checkMove(SPIN, { from: CARRY, to: UP });
    });

    it("is silk-down on count 1 and upright on count 2", () => {
        expect(pole(1)[1]).toBeLessThan(-0.95);
        expect(pole(2)[1]).toBeGreaterThan(0.95);
        expect(pole(3)[1]).toBeLessThan(-0.95);
    });

    it("turns half a turn a count, counterclockwise as the performer sees it: the tip goes to the performer's left first", () => {
        expect(pole(0.5)[0]).toBeGreaterThan(0.95); // +X is the performer's left
        expect(pole(1.5)[0]).toBeLessThan(-0.95);
        for (const t of [0.4, 1, 1.7, 2.5, 3.2]) {
            expect(sample(t).turnRate).toBeCloseTo(0.5, 6);
            expect(pole(t)[2]).toBeCloseTo(0, 9); // in the plane across the body
        }
    });

    it("spins two counts of a length-3 cue and stands on the third", () => {
        expect(pole(1, 3)[1]).toBeLessThan(-0.95);
        expect(pole(2, 3)[1]).toBeGreaterThan(0.95);
        const standing = at(2, 3);
        for (const t of [2.25, 2.5, 2.75]) {
            expect(sample(t, 3).turnRate).toBe(0);
            expect(at(t, 3).instrument).toEqual(standing.instrument);
        }
        expect(at(3, 3)).toEqual(UP);
    });

    it("turns about the tab at the belly button for the whole spin", () => {
        for (let t = 0.25; t <= 3.75; t += 1 / 60) {
            const { origin } = at(t).instrument;
            const tab = add(origin, mul(pole(t), TAB));
            expect(Math.hypot(tab[0], tab[1] - BELLY[1])).toBeLessThan(0.03);
        }
        // upright the bottom cap is near the ground, silk-down it is overhead
        const cap = (t: number) =>
            add(at(t).instrument.origin, mul(pole(t), BOTTOM_CAP))[1];
        expect(cap(2)).toBeLessThan(0.3);
        expect(cap(1)).toBeGreaterThan(1.9);
    });

    it("keeps both hands within 0.15 m of the belly button all the way round", () => {
        for (let t = 0.25; t <= 3.75; t += 1 / 60) {
            expect(dist(at(t).left.wrist, BELLY)).toBeLessThan(0.15);
            expect(dist(at(t).right.wrist, BELLY)).toBeLessThan(0.15);
        }
    });

    it("slides less than 0.05 m through a holding hand, at the keys and half way between them", () => {
        /** How far up the pole a hand's middle is. */
        const onPole = (h: Hold, arm: Hold["right"]) => {
            const middle = add(arm.wrist, mul(arm.fingers, 0.075));
            return dot(sub(middle, h.instrument.origin), h.instrument.bellAxis);
        };
        let held = 0;
        for (let t = 0.25; t < 3.75; t += 0.125)
            for (const side of ["right", "left"] as const) {
                const [a, b] = [sample(t), sample(t + 0.125)];
                if (!a.on[side] || !b.on[side]) continue;
                held++;
                const slid =
                    onPole(b.hold, b.hold[side]) - onPole(a.hold, a.hold[side]);
                expect(Math.abs(slid)).toBeLessThan(0.05);
            }
        expect(held).toBeGreaterThan(28); // a hand holds it across every eighth of a count
    });

    it("in the blend from the up hold the left hand lets go and goes straight to the tab, and the right stays on the pole", () => {
        // length 1 has no spin: the pole only drops to upright at the belly, so the left hand's target stands still
        expect(sample(0, 1).on).toEqual({ right: true, left: true });
        const target = at(0.5, 1).left.wrist;
        const far = Math.max(
            dist(UP.left.wrist, SHOULDER_L),
            dist(target, SHOULDER_L),
        );
        for (const t of [0.05, 0.1, 0.125, 0.2]) {
            const s = sample(t, 1);
            expect(s.on).toEqual({ right: true, left: false });
            const u = t / 0.25;
            const w = u * u * (3 - 2 * u);
            s.hold.left.wrist.forEach((v, i) =>
                expect(v).toBeCloseTo(
                    UP.left.wrist[i] + (target[i] - UP.left.wrist[i]) * w,
                    6,
                ),
            );
            expect(dist(s.hold.left.wrist, SHOULDER_L)).toBeLessThan(
                far + 1e-9,
            );
            expect(offPole(s.hold, s.hold.right.wrist)).toBeLessThan(0.08);
        }
        expect(sample(0.25, 1).on).toEqual({ right: true, left: true });
        expect(offPole(at(0.25, 1), at(0.25, 1).left.wrist)).toBeLessThan(0.08);
        // the same in a spinning cue, and on the way back out to the hold
        expect(sample(0.125, 2).on).toEqual({ right: true, left: false });
        expect(sample(1.9, 2).on.right).toBe(true);
    });

    it("says which hands hold the pole through the hand pass", () => {
        expect(sample(0.5).on).toEqual({ right: true, left: false });
        expect(sample(1).on).toEqual({ right: true, left: true });
        expect(sample(1.5).on).toEqual({ right: false, left: true });
        expect(sample(2).on).toEqual({ right: true, left: true });
    });

    it("passes the pole from hand to hand: the right turns it down, the left brings it up", () => {
        // on the way down the left hand has let go
        const down = at(0.5);
        expect(offPole(down, down.right.wrist)).toBeLessThan(0.08);
        expect(offPole(down, down.left.wrist)).toBeGreaterThan(0.1);
        // silk-down, both hands hold it
        const low = at(1);
        expect(offPole(low, low.right.wrist)).toBeLessThan(0.08);
        expect(offPole(low, low.left.wrist)).toBeLessThan(0.08);
        // on the way up the right hand has let go
        const up = at(1.5);
        expect(offPole(up, up.left.wrist)).toBeLessThan(0.08);
        expect(offPole(up, up.right.wrist)).toBeGreaterThan(0.1);
    });

    it("keeps both ends of the pole above the ground, blends included", () => {
        for (const length of [1, 2, 3, 4])
            for (let t = 0; t <= length; t += 1 / 120) {
                const { origin, bellAxis } = at(t, length).instrument;
                expect(origin[1] + bellAxis[1] * TIP).toBeGreaterThan(0.03);
                expect(origin[1] + bellAxis[1] * BOTTOM_CAP).toBeGreaterThan(
                    0.03,
                );
            }
    });
});
