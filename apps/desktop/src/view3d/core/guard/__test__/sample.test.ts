// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FOREARM, UPPER_ARM, add, dot, mul, sub } from "../../instruments/arm";
import {
    SHOULDER_L,
    SHOULDER_R,
    elbowFor,
    type Hold,
} from "../../instruments/holds";
import type { Vec3 } from "../../instruments/mesh";
import { RISE_MAX, RISE_MIN, airBucket, riseFor } from "../arc";
import { angleBetween, frameOf, toFrame } from "../frame";
import { holdOf } from "../index";
import type { GuardMove } from "../move";
import { READY_ARMS } from "../pose";
import {
    moveSpan,
    sampleChange,
    sampleMove,
    type MoveContext,
} from "../sample";
import {
    BALANCE,
    CATCH,
    DIP,
    RELEASE,
    SPIN,
    SPIN_CENTER,
    TOSS,
    tossWith,
} from "./fixtures";

const RIGHT_FLAT = holdOf("rifle", "rifle.rightFlat");
const VERTICAL = holdOf("rifle", "rifle.vertical");

const ctx = (length: number, secondsPerCount = 0.5): MoveContext => ({
    length,
    airSeconds: airBucket((length - 1) * secondsPerCount),
    from: RIGHT_FLAT,
    to: RIGHT_FLAT,
});
const spinCtx = (length: number): MoveContext => ({
    length,
    airSeconds: 0.25,
    from: RIGHT_FLAT,
    to: VERTICAL,
});
const balanceOf = (h: Hold): Vec3 =>
    add(h.instrument.origin, mul(h.instrument.bellAxis, BALANCE));
const close = (a: Vec3, b: Vec3, digits = 6) =>
    a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
const numbersOf = (v: unknown): number[] =>
    typeof v === "number"
        ? [v]
        : v && typeof v === "object"
          ? Object.values(v).flatMap(numbersOf)
          : [];
/** Whole turns of the piece's +Z about the forward axis over the air, counterclockwise as the performer sees it. */
function turnsSeen(move: GuardMove, c: MoveContext, until: number): number {
    let total = 0;
    let last: Vec3 | null = null;
    for (let i = 0; i <= 600; i++) {
        const z = sampleMove(move, c, (until * i) / 600).hold.instrument
            .bellAxis;
        // seen from behind, +X is on the left: the angle grows from left to down
        if (last)
            total += Math.atan2(
                -(last[0] * z[1] - last[1] * z[0]),
                last[0] * z[0] + last[1] * z[1],
            );
        last = z;
    }
    return total / (2 * Math.PI);
}

describe("a toss", () => {
    it("releases on the first click and catches on the last", () => {
        const L = 3;
        expect(sampleMove(TOSS, ctx(L), 0).inAir).toBe(false);
        expect(sampleMove(TOSS, ctx(L), 0.01).inAir).toBe(true);
        expect(sampleMove(TOSS, ctx(L), L - 1 - 0.01).inAir).toBe(true);
        expect(sampleMove(TOSS, ctx(L), L - 1).inAir).toBe(false);
    });

    it("says which hands hold the piece: both in the hand, neither in the air", () => {
        const c = ctx(3);
        const both = { right: true, left: true };
        for (const t of [-0.5, -0.4, -0.25, 0, 2, 2.5, 3, 4])
            expect(sampleMove(TOSS, c, t).on).toEqual(both);
        for (const t of [0.01, 1, 1.99])
            expect(sampleMove(TOSS, c, t).on).toEqual({
                right: false,
                left: false,
            });
    });

    it("a free hand at a key is not on the piece, nor on its way to or from one", () => {
        const free = {
            wrist: [0.2, 1.2, 0.2] as Vec3,
            fingers: [0, 0, 1] as Vec3,
        };
        const move: GuardMove = {
            ...TOSS,
            keys: [{ ...TOSS.keys[0], left: free }, TOSS.keys[1]],
        };
        const c = ctx(2);
        expect(sampleMove(move, c, -0.5).on.left).toBe(true); // right flat
        expect(sampleMove(move, c, -0.4).on.left).toBe(false);
        expect(sampleMove(move, c, -0.25).on.left).toBe(false);
        expect(sampleMove(move, c, -0.1).on).toEqual({
            right: true,
            left: false,
        });
        expect(sampleMove(move, c, 0).on.left).toBe(true); // the release key
    });

    it("starts in the position underneath and ends in the one after", () => {
        const c = { ...ctx(2), to: VERTICAL };
        expect(sampleMove(TOSS, c, -0.5).hold).toEqual(RIGHT_FLAT);
        expect(sampleMove(TOSS, c, 2).hold).toEqual(VERTICAL);
        expect(sampleMove(TOSS, c, 3).hold).toEqual(VERTICAL);
        expect(sampleMove(TOSS, c, 1.5).hold.state).toBe("rifle.vertical");
    });

    it("goes through its prep keys and leaves from the release key", () => {
        const dip = sampleMove(TOSS, ctx(2), -0.25).hold;
        close(dip.instrument.origin, DIP);
        const release = sampleMove(TOSS, ctx(2), 0).hold;
        close(release.instrument.origin, RELEASE);
        close(release.instrument.bellAxis, [1, 0, 0]);
        // just after the release the piece has barely left it
        const after = sampleMove(TOSS, ctx(2), 0.001).hold;
        expect(
            Math.hypot(...sub(after.instrument.origin, RELEASE)),
        ).toBeLessThan(0.01);
    });

    it("peaks halfway by riseFor", () => {
        const c = ctx(3); // two counts in the air at 0.5 s a count
        expect(c.airSeconds).toBe(1);
        const mid = balanceOf(sampleMove(TOSS, c, 1).hold);
        const line = (RELEASE[1] + CATCH[1]) / 2;
        expect(mid[1] - line).toBeCloseTo(riseFor(1), 6);
        expect(mid[0]).toBeCloseTo(RELEASE[0] + BALANCE, 6);
    });

    it("turns exactly once in the air", () => {
        const c = ctx(3);
        expect(turnsSeen(TOSS, c, 2)).toBeCloseTo(1, 6);
        expect(sampleMove(TOSS, c, 1).turnRate).toBeCloseTo(0.5, 9); // one turn in two counts
        expect(sampleMove(TOSS, c, 1).plane).toBe("toaster");
        close(sampleMove(TOSS, c, 2).hold.instrument.bellAxis, [1, 0, 0]);
        expect(sampleMove(TOSS, c, 0).turnRate).toBe(0);
        expect(sampleMove(TOSS, c, 2.5).turnRate).toBe(0);
    });

    it("a positive turn in the toaster plane is counterclockwise as the performer sees it: the tip, starting on the performer's left, goes down first", () => {
        // an eighth of the air is an eighth of a turn
        const tip = sampleMove(TOSS, ctx(2), 0.125).hold.instrument.bellAxis;
        expect(tip[0]).toBeGreaterThan(0.5); // still to the left
        expect(tip[1]).toBeLessThan(-0.5); // and now pointing down
        expect(tip[2]).toBeCloseTo(0, 9); // in the plane across the body
        const back = tossWith({ turns: -1 });
        const other = sampleMove(back, ctx(2), 0.125).hold.instrument.bellAxis;
        expect(other[1]).toBeGreaterThan(0.5); // a negative turn takes it up first
    });

    it("a positive turn in the parallel plane is counterclockwise seen from above: a tip that points forward goes to the performer's left first", () => {
        const flat = (origin: Vec3) => ({
            origin,
            bellAxis: [0, 0, 1] as Vec3,
            capsAxis: [0, 1, 0] as Vec3,
        });
        const move: GuardMove = {
            ...TOSS,
            keys: [{ ...TOSS.keys[1], piece: flat(RELEASE) }],
            air: {
                ...TOSS.air!,
                plane: "parallel",
                catch: { ...TOSS.air!.catch, piece: flat(CATCH) },
            },
        };
        const tip = sampleMove(move, ctx(2), 0.125).hold.instrument.bellAxis;
        expect(tip[0]).toBeGreaterThan(0.5); // +X is the performer's left
        expect(tip[1]).toBeCloseTo(0, 9); // level all the way round
        expect(sampleMove(move, ctx(2), 0.5).plane).toBe("parallel");
    });

    it("a positive turn in the 45 plane is counterclockwise seen from above too", () => {
        const move = tossWith({ plane: "45" });
        // the tip starts on the performer's left: an eighth of a turn takes it back, behind the plane across the body
        const tip = sampleMove(move, ctx(2), 0.125).hold.instrument.bellAxis;
        expect(tip[2]).toBeLessThan(-0.3);
        expect(tip[0]).toBeGreaterThan(0.5);
    });

    it("catches half a count early when the move says so", () => {
        const early = tossWith({ catchEarly: 0.5 });
        const c = ctx(3);
        expect(sampleMove(early, c, 1.49).inAir).toBe(true);
        const caught = sampleMove(early, c, 1.5);
        expect(caught.inAir).toBe(false);
        close(caught.hold.instrument.origin, CATCH);
        expect(sampleMove(early, c, 3).hold).toEqual(RIGHT_FLAT);
        // one turn in a count and a half
        expect(sampleMove(early, c, 1).turnRate).toBeCloseTo(1 / 1.5, 9);
    });

    it("settles from the catch into the position after it by the last click", () => {
        const c = ctx(2);
        close(sampleMove(TOSS, c, 1).hold.instrument.origin, CATCH);
        const half = sampleMove(TOSS, c, 1.5).hold.instrument.origin;
        close(half, mul(add(CATCH, RIGHT_FLAT.instrument.origin), 0.5));
        expect(sampleMove(TOSS, c, 2).hold).toEqual(RIGHT_FLAT);
    });

    it("treats a too-short cue as the minimum length", () => {
        const short = { ...ctx(2), length: 1 };
        for (const t of [-0.5, -0.1, 0.3, 1, 1.4, 2, 3])
            expect(sampleMove(TOSS, short, t)).toEqual(
                sampleMove(TOSS, ctx(2), t),
            );
        expect(sampleMove(TOSS, short, 0.5).inAir).toBe(true);
        expect(moveSpan(TOSS, 1)).toEqual({ lead: 0.5, total: 3.5 });
        expect(moveSpan(TOSS, 4)).toEqual({ lead: 0.5, total: 5.5 });
    });

    it("survives 40 bpm at length 6 and 220 bpm at length 2", () => {
        for (const [bpm, L, rise] of [
            [40, 6, RISE_MAX],
            [220, 2, RISE_MIN],
        ] as const) {
            const c = ctx(L, 60 / bpm);
            expect(riseFor(c.airSeconds)).toBe(rise);
            for (let t = -0.5; t <= L + 1; t += 1 / 60) {
                const s = sampleMove(TOSS, c, t);
                expect(numbersOf(s).every(Number.isFinite)).toBe(true);
            }
            const top = balanceOf(sampleMove(TOSS, c, (L - 1) / 2).hold);
            expect(top[1] - (RELEASE[1] + CATCH[1]) / 2).toBeCloseTo(rise, 6);
            expect(turnsSeen(TOSS, c, L - 1)).toBeCloseTo(1, 6);
        }
    });

    it("moves the hands to the ready pose while the piece is up, and looks up", () => {
        const s = sampleMove(TOSS, ctx(5), 2).hold; // mid-air of four counts
        close(s.right.wrist, [-0.2, 1.3, 0.28]);
        close(s.left.wrist, [0.2, 1.3, 0.28]);
        expect(s.head).toEqual({ pitch: 25, roll: 0, yaw: 0 });
        expect(sampleMove(TOSS, ctx(5), 0).hold.head).toBeUndefined();
    });

    it("waits with the shared arms when a toss gives none, and a toss may give one arm of its own", () => {
        const reach = UPPER_ARM + FOREARM;
        const up: Vec3 = [SHOULDER_L[0], SHOULDER_L[1] + reach, SHOULDER_L[2]];
        const down: Vec3 = [
            SHOULDER_R[0],
            SHOULDER_R[1] - reach,
            SHOULDER_R[2],
        ];
        // no `ready` at all: both arms wait as every toss's do
        const { ready: _, ...air } = TOSS.air!;
        const plain = sampleMove({ ...TOSS, air }, ctx(5), 2).hold;
        close(plain.left.wrist, up, 3);
        close(plain.right.wrist, down, 3);
        expect(plain.head).toBeUndefined();
        // the left arm its own, the right left out
        const own = sampleMove(
            tossWith({ ready: { left: TOSS.air!.ready!.left } }),
            ctx(5),
            2,
        ).hold;
        close(own.left.wrist, [0.2, 1.3, 0.28]);
        close(own.right.wrist, down, 3);
        expect(READY_ARMS.left).toMatchObject({ fingers: [0, 1, 0] });
    });
});

describe("a hand on the piece", () => {
    it("has its wrist the palm's length back from the grip point, along the fingers", () => {
        const h = sampleMove(TOSS, ctx(2), 0).hold;
        const z = h.instrument.bellAxis;
        for (const [arm, on] of [
            [h.right, 0],
            [h.left, 0.36],
        ] as const) {
            const grip = add(h.instrument.origin, mul(z, on));
            close(add(arm.wrist, mul(arm.fingers, 0.075)), grip);
            expect(Math.hypot(...arm.fingers)).toBeCloseTo(1, 9);
            // by default the hand reaches across the piece
            expect(dot(arm.fingers, z)).toBeCloseTo(0, 9);
        }
    });

    it("takes the fingers the key gives it", () => {
        const under = { on: 0, fingers: [0, 1, 0] as Vec3 };
        const move: GuardMove = {
            ...TOSS,
            keys: [{ ...TOSS.keys[1], right: under }],
        };
        const h = sampleMove(move, ctx(2), 0).hold;
        close(h.right.fingers, [0, 1, 0]);
        close(h.right.wrist, sub(RELEASE, [0, 0.075, 0])); // under the piece
    });

    it("bends the elbow out to its side and down unless the key says where", () => {
        const h = sampleMove(TOSS, ctx(2), 0).hold;
        expect(h.right.elbow).toEqual(
            elbowFor(SHOULDER_R, h.right.wrist, [-1, -0.5, 0]),
        );
        expect(h.left.elbow).toEqual(
            elbowFor(SHOULDER_L, h.left.wrist, [1, -0.5, 0]),
        );
        const up: Vec3 = [-1, 1, 0];
        const move: GuardMove = {
            ...TOSS,
            keys: [{ ...TOSS.keys[1], right: { on: 0, out: up } }],
        };
        const lifted = sampleMove(move, ctx(2), 0).hold.right;
        expect(lifted.elbow).toEqual(elbowFor(SHOULDER_R, lifted.wrist, up));
        expect(lifted.elbow[1]).toBeGreaterThan(h.right.elbow[1]);
    });
});

describe("a spin", () => {
    const tip = (length: number, t: number) =>
        sampleMove(SPIN, spinCtx(length), t).hold.instrument.bellAxis;

    it("loops its keys for the cue's length", () => {
        close(tip(4, 0.5), [0, -1, 0]); // from the left, down first
        close(tip(4, 1), [-1, 0, 0]); // to the performer's right on count 1
        close(tip(4, 1.5), [0, 1, 0]); // up
        close(tip(4, 2), [1, 0, 0]); // back where it started on count 2
        close(tip(4, 3), [-1, 0, 0]); // and round again
        const s = sampleMove(SPIN, spinCtx(4), 1.2);
        close(s.hold.instrument.origin, SPIN_CENTER);
        expect(s.inAir).toBe(false);
        expect(s.plane).toBe("toaster");
        expect(s.turnRate).toBeCloseTo(0.5, 6); // half a turn a count, counterclockwise
    });

    it("spins whole loops only: an odd length spins one count less and holds", () => {
        close(tip(3, 1), [-1, 0, 0]);
        close(tip(3, 2), [1, 0, 0]);
        close(tip(3, 2.5), [1, 0, 0]); // standing still on the third count
        expect(sampleMove(SPIN, spinCtx(3), 2.5).turnRate).toBe(0);
        expect(sampleMove(SPIN, spinCtx(3), 1.5).turnRate).toBeCloseTo(0.5, 6);
    });

    it("blends in from the position before over a quarter count and out to the one after", () => {
        const c = spinCtx(4);
        expect(sampleMove(SPIN, c, 0).hold).toEqual(RIGHT_FLAT);
        const start = sampleMove(SPIN, c, 0.125).hold.instrument.origin;
        close(start, mul(add(RIGHT_FLAT.instrument.origin, SPIN_CENTER), 0.5));
        close(sampleMove(SPIN, c, 0.25).hold.instrument.origin, SPIN_CENTER);
        close(sampleMove(SPIN, c, 3.75).hold.instrument.origin, SPIN_CENTER);
        const end = sampleMove(SPIN, c, 3.875).hold.instrument.origin;
        close(end, mul(add(VERTICAL.instrument.origin, SPIN_CENTER), 0.5));
        expect(sampleMove(SPIN, c, 4).hold).toEqual(VERTICAL);
        expect(sampleMove(SPIN, c, 5).hold).toEqual(VERTICAL);
        // both hands can stay on the rifle through the blends, and do
        for (const t of [0, 0.125, 0.25, 2, 3.875, 4])
            expect(sampleMove(SPIN, c, t).on).toEqual({
                right: true,
                left: true,
            });
        expect(moveSpan(SPIN, 4)).toEqual({ lead: 0, total: 5 });
    });

    it("keeps both hands on the turning pole", () => {
        for (let t = 0.25; t <= 3.75; t += 0.05) {
            const h = sampleMove(SPIN, spinCtx(4), t).hold;
            const z = h.instrument.bellAxis;
            close(
                add(h.right.wrist, mul(h.right.fingers, 0.075)),
                add(SPIN_CENTER, mul(z, -0.1)),
            );
            close(
                add(h.left.wrist, mul(h.left.fingers, 0.075)),
                add(SPIN_CENTER, mul(z, 0.1)),
            );
        }
    });
});

describe("a change between two positions", () => {
    it("a change keeps both hands on the piece", () => {
        const mid = sampleChange(RIGHT_FLAT, VERTICAL, 0.5);
        const [a, b, m] = [RIGHT_FLAT, VERTICAL, mid].map((h) =>
            frameOf(h.instrument),
        );
        for (const side of ["right", "left"] as const) {
            const from = toFrame(a, RIGHT_FLAT[side].wrist);
            const to = toFrame(b, VERTICAL[side].wrist);
            close(toFrame(m, mid[side].wrist), mul(add(from, to), 0.5));
        }
        close(
            mid.instrument.origin,
            mul(
                add(RIGHT_FLAT.instrument.origin, VERTICAL.instrument.origin),
                0.5,
            ),
        );
    });

    it("is the first position at 0 and the second at 1", () => {
        expect(sampleChange(RIGHT_FLAT, VERTICAL, 0)).toEqual(RIGHT_FLAT);
        expect(sampleChange(RIGHT_FLAT, VERTICAL, 1)).toEqual(VERTICAL);
        expect(sampleChange(RIGHT_FLAT, VERTICAL, 0.3).state).toBe(
            "rifle.vertical",
        );
    });

    it("turns the piece the short way, eased at both ends", () => {
        const turnAt = (u: number) =>
            angleBetween(
                frameOf(RIGHT_FLAT.instrument).q,
                frameOf(sampleChange(RIGHT_FLAT, VERTICAL, u).instrument).q,
            );
        const whole = turnAt(1);
        expect(whole).toBeGreaterThan(Math.PI / 2 - 1e-6); // level to upright, at least
        expect(whole).toBeLessThan(Math.PI);
        expect(turnAt(0.5)).toBeCloseTo(whole / 2, 6);
        // smoothstep: a tenth of the time is 2.8% of the turn
        expect(turnAt(0.1)).toBeCloseTo(whole * 0.028, 6);
        const tip = sampleChange(RIGHT_FLAT, VERTICAL, 0.37).instrument
            .bellAxis;
        expect(Math.hypot(...tip)).toBeCloseTo(1, 9);
    });
});
