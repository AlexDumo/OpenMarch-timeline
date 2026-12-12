// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Vec3 } from "../../instruments/mesh";
import { holdOf } from "../index";
import type { Hold } from "../../instruments/holds";
import type { GuardMove } from "../move";
import { sampleMove } from "../sample";
import { checkChange, checkMove } from "./checkMove";
import { LEVEL, SPIN, TOSS, tossWith } from "./fixtures";

const VERTICAL = holdOf("rifle", "rifle.vertical");
const rifle = { from: LEVEL, to: LEVEL };

const level = (origin: Vec3) => ({ ...TOSS.keys[1].piece, origin });
/** The fixture toss released and caught at `release` and `caught`. */
const tossAt = (release: Vec3, caught: Vec3): GuardMove => ({
    ...TOSS,
    keys: [{ ...TOSS.keys[1], piece: level(release) }],
    air: {
        ...TOSS.air!,
        catch: { ...TOSS.air!.catch, piece: level(caught) },
    },
});

describe("checkMove", () => {
    it("passes a sound toss between any two positions", () => {
        checkMove(TOSS, rifle);
        checkMove(TOSS, { from: VERTICAL, to: LEVEL });
        checkMove(TOSS, { from: LEVEL, to: VERTICAL });
        checkMove(tossWith({ catchEarly: 0.5, turns: 2 }), rifle);
    });

    it("passes a sound spin", () => {
        checkMove(SPIN, rifle);
        checkMove(SPIN, { from: VERTICAL, to: LEVEL });
    });

    it("says which move, length, tempo and count failed", () => {
        const high = tossAt([-0.18, 2.2, 0.3], [-0.18, 1.2, 0.3]);
        expect(() => checkMove(high, rifle)).toThrow(
            /^test\.toss L=2 0\.25s\/count t=-?\d+\.\d{3}: the right wrist is .* out of reach/,
        );
    });

    it("runs only the lengths it is given", () => {
        expect(() => checkMove(TOSS, { ...rifle, lengths: [] })).not.toThrow();
        const high = tossAt([-0.18, 2.2, 0.3], [-0.18, 1.2, 0.3]);
        expect(() => checkMove(high, { ...rifle, lengths: [4] })).toThrow(
            /^test\.toss L=4 /,
        );
    });

    it("fails a toss whose balance point goes through the head", () => {
        const close = tossAt([-0.18, 1.45, 0.12], [-0.18, 1.4, 0.12]);
        expect(() => checkMove(close, rifle)).toThrow(/inside the head/);
    });

    /** The sampler under test: `sampleMove`, with the rifle's origin put through `shift` while `when`. */
    const shifted =
        (
            when: (t: number, inAir: boolean) => boolean,
            shift: (origin: Vec3) => Vec3,
        ): typeof sampleMove =>
        (move, ctx, t) => {
            const s = sampleMove(move, ctx, t);
            if (!when(t, s.inAir)) return s;
            const { instrument } = s.hold;
            return {
                ...s,
                hold: {
                    ...s.hold,
                    instrument: {
                        ...instrument,
                        origin: shift(instrument.origin),
                    },
                },
            };
        };

    it("fails a piece whose fore-end goes through the head, though its balance point is clear of it", () => {
        // in the air the rifle is at the eyes, its balance point 0.2 m to the right of the head
        const through = shifted(
            (_, inAir) => inAir,
            ([, , z]) => [-0.38, 1.62, z - 0.25],
        );
        expect(() => checkMove(TOSS, { ...rifle, sample: through })).toThrow(
            /the piece is inside the head, 0\.\d+ m up it from its origin/,
        );
    });

    it("fails a piece that is in the torso while it is in the air", () => {
        // in the air the rifle turns 5 cm off the chest
        const tight = shifted(
            (_, inAir) => inAir,
            ([x, y]) => [x, y, 0.05],
        );
        expect(() => checkMove(TOSS, { ...rifle, sample: tight })).toThrow(
            /t=0\.\d{3}: the piece is inside the torso/,
        );
    });

    /** `TOSS` with its dip key `gap` counts before the release, 0.3 m under it. */
    const rushed = (gap: number): GuardMove => ({
        ...TOSS,
        keys: [{ ...TOSS.keys[0], at: -gap }, TOSS.keys[1]],
    });

    it("fails a hand that moves further in one sample than any honest move does", () => {
        // 0.3 m in a twentieth of a count: 0.1 m a sample, where today's fastest hand does 0.06
        expect(() => checkMove(rushed(0.05), rifle)).toThrow(
            /the (right|left) wrist moves 0\.\d{3} m in one sample/,
        );
        // and in a fiftieth the piece is too fast as well
        expect(() => checkMove(rushed(0.02), rifle)).toThrow(
            /moves 0\.\d{3} m in one sample/,
        );
        checkMove(rushed(0.25), rifle);
    });

    it("fails a piece that jumps 3 cm in one sample, slow as it is", () => {
        // the rifle hops forward half a count into its settle, and back a little later
        const hop = shifted(
            (t) => t >= 1.5 && t < 1.7,
            ([x, y, z]) => [x, y, z + 0.03],
        );
        expect(() => checkMove(TOSS, { ...rifle, sample: hop })).toThrow(
            /^test\.toss L=2 0\.25s\/count t=1\.500: the piece jumps 0\.0[23]\d m/,
        );
    });

    it("fails a piece that turns too far in one sample", () => {
        // level to the performer's left, then 60 degrees up, in a twentieth of a count:
        // 20 degrees a sample, where today's fastest turn is 11.5. Hands by the origin,
        // so they don't go far.
        const a = (60 * Math.PI) / 180;
        const hands = { right: { on: 0 }, left: { on: 0.05 } };
        const swung: GuardMove = {
            ...TOSS,
            keys: [
                { ...TOSS.keys[1], ...hands, at: -0.05 },
                {
                    ...TOSS.keys[1],
                    ...hands,
                    piece: {
                        ...TOSS.keys[1].piece,
                        bellAxis: [Math.cos(a), Math.sin(a), 0],
                        capsAxis: [-Math.sin(a), Math.cos(a), 0],
                    },
                },
            ],
        };
        expect(() => checkMove(swung, rifle)).toThrow(
            /the piece turns 20 degrees in one sample/,
        );
    });

    it("fails a move out of a position with no hand on the piece", () => {
        // the level hold with both hands 0.15 m behind the rifle, at the belly
        const back = (wrist: Vec3): Vec3 => [
            wrist[0],
            wrist[1],
            wrist[2] - 0.15,
        ];
        const off: Hold = {
            ...LEVEL,
            right: { ...LEVEL.right, wrist: back(LEVEL.right.wrist) },
            left: { ...LEVEL.left, wrist: back(LEVEL.left.wrist) },
        };
        expect(() => checkMove(TOSS, { from: off, to: LEVEL })).toThrow(
            /^test\.toss L=2 0\.25s\/count t=-0\.500: no hand is on the piece/,
        );
    });

    it("fails a sampler that says a hand is on the piece while it is in the air", () => {
        const clinging: typeof sampleMove = (move, ctx, t) => {
            const s = sampleMove(move, ctx, t);
            return s.inAir ? { ...s, on: { ...s.on, right: true } } : s;
        };
        expect(() => checkMove(TOSS, { ...rifle, sample: clinging })).toThrow(
            /the right hand is on the piece in the air/,
        );
    });

    it("fails a lead of a count or more, which a change of piece would clip to nothing", () => {
        expect(() => checkMove({ ...TOSS, lead: 1 }, rifle)).toThrow(
            /^test\.toss: its lead is 1: a lead must be under a count/,
        );
        expect(() => checkMove({ ...TOSS, lead: 1.5 }, rifle)).toThrow(
            /a lead must be under a count/,
        );
    });

    it("fails a spin inside the torso", () => {
        const inside: GuardMove = {
            ...SPIN,
            keys: SPIN.keys.map((k) => ({
                ...k,
                piece: { ...k.piece, origin: [0, 1.2, 0.05] as Vec3 },
            })),
        };
        expect(() => checkMove(inside, rifle)).toThrow(/inside the torso/);
    });

    it("fails a move that lets go of the piece outside the air", () => {
        const free = {
            wrist: [0.2, 1.0, 0.1] as Vec3,
            fingers: [0, -1, 0] as Vec3,
        };
        const dropped = tossWith({
            catch: { ...TOSS.air!.catch, right: free, left: free },
        });
        expect(() => checkMove(dropped, rifle)).toThrow(
            /^test\.toss: the catch has no hand on the piece/,
        );
    });

    it("fails a hand in line with the piece but a meter past its tip", () => {
        // the rifle is off to the performer's right; the hands hold thin air on its line
        const beyond = { right: { on: 1.3 }, left: { on: 1.66 } };
        const far: GuardMove = {
            ...TOSS,
            keys: [
                {
                    ...TOSS.keys[1],
                    ...beyond,
                    piece: level([-1.48, 1.3, 0.3]),
                },
            ],
            air: {
                ...TOSS.air!,
                catch: {
                    ...TOSS.air!.catch,
                    ...beyond,
                    piece: level([-1.48, 1.2, 0.3]),
                },
            },
        };
        expect(() => checkMove(far, rifle)).toThrow(
            /the (right|left) hand is on the piece by the sample, but its wrist is \d\.\d{3} m from it/,
        );
    });

    it("fails a hand said to be on the piece that is past its end, though the other hand holds it", () => {
        // the right hand is on the fore-end; the left is on the rifle's line 0.4 m past the muzzle
        const hands = { right: { on: 0.3 }, left: { on: 1.0 } };
        const half: GuardMove = {
            ...TOSS,
            keys: [
                {
                    ...TOSS.keys[1],
                    ...hands,
                    piece: level([-0.5, 1.3, 0.3]),
                },
            ],
            air: {
                ...TOSS.air!,
                catch: {
                    ...TOSS.air!.catch,
                    ...hands,
                    piece: level([-0.5, 1.2, 0.3]),
                },
            },
        };
        expect(() => checkMove(half, rifle)).toThrow(
            /the left hand is on the piece by the sample, but its wrist is \d\.\d{3} m from it/,
        );
    });

    it("fails a toss whose first key is at the start of its lead, where the position before would hide it", () => {
        const masked = {
            ...TOSS,
            keys: [{ ...TOSS.keys[0], at: -TOSS.lead }, TOSS.keys[1]],
        };
        expect(() => checkMove(masked, rifle)).toThrow(
            /^test\.toss: the first key must come after the lead starts/,
        );
        const early = {
            ...TOSS,
            keys: [{ ...TOSS.keys[0], at: -1 }, TOSS.keys[1]],
        };
        expect(() => checkMove(early, rifle)).toThrow(
            /^test\.toss: the first key must come after the lead starts/,
        );
    });

    it("fails a spin with a lead, which the player would ignore", () => {
        expect(() => checkMove({ ...SPIN, lead: 0.5 }, rifle)).toThrow(
            /^test\.spin: a spin has no prep: its lead must be 0/,
        );
    });

    it("fails keys half a turn apart, which could turn either way", () => {
        const coarse = {
            ...SPIN,
            keys: [SPIN.keys[0], SPIN.keys[2], SPIN.keys[4]],
        };
        expect(() => checkMove(coarse, rifle)).toThrow(
            /^test\.spin: keys 0 and 1 are half a turn apart/,
        );
    });

    it("fails a spin whose loop does not close", () => {
        const open = { ...SPIN, keys: SPIN.keys.slice(0, 4), loop: 1.5 };
        expect(() => checkMove(open, rifle)).toThrow(
            /^test\.spin: the loop's last key is not its first/,
        );
    });

    it("fails a toss that turns the wrong number of times", () => {
        // the catch is half a turn from the release: the piece lands the wrong way up
        const flipped = tossWith({
            catch: {
                ...TOSS.air!.catch,
                piece: { ...TOSS.air!.catch.piece, bellAxis: [-1, 0, 0] },
            },
        });
        expect(() => checkMove(flipped, rifle)).toThrow(
            /^test\.toss: the catch is .* from the release/,
        );
    });

    it("fails a toss with no time in the air", () => {
        expect(() => checkMove(tossWith({ minLength: 1 }), rifle)).toThrow(
            /^test\.toss: no time in the air at its minimum length/,
        );
    });
});

describe("checkChange", () => {
    /** The level hold moved by `by`, hands and all. */
    const moved = (by: Vec3): Hold => {
        const at = (p: Vec3): Vec3 => [
            p[0] + by[0],
            p[1] + by[1],
            p[2] + by[2],
        ];
        return {
            ...LEVEL,
            right: { ...LEVEL.right, wrist: at(LEVEL.right.wrist) },
            left: { ...LEVEL.left, wrist: at(LEVEL.left.wrist) },
            instrument: {
                ...LEVEL.instrument,
                origin: at(LEVEL.instrument.origin),
            },
        };
    };

    it("passes a sound change, each way", () => {
        checkChange(LEVEL, VERTICAL);
        checkChange(VERTICAL, LEVEL);
    });

    it("says which change failed and how far through it", () => {
        // the rifle pushed half a meter further forward than the arms are long
        expect(() => checkChange(LEVEL, moved([0, 0, 0.5]))).toThrow(
            /^rifle up to up u=\d\.\d{3}: the (right|left) wrist is .* out of reach/,
        );
    });

    it("fails a change that takes the piece through the body", () => {
        // from in front of the waist to behind the back
        expect(() => checkChange(LEVEL, moved([0, 0, -0.42]))).toThrow(
            /the piece is inside the torso/,
        );
        // and up in front of the chest into the face
        expect(() => checkChange(LEVEL, moved([0, 0.54, -0.1]))).toThrow(
            /the piece is inside the head/,
        );
    });

    it("fails a hand that holds the piece at both ends but not on the way", () => {
        // the sampler under test lifts the right hand off the rifle halfway
        const lifted: Parameters<typeof checkChange>[2] = (from, to, u) => {
            const h = u === 0 ? from : u === 1 ? to : LEVEL;
            if (u < 0.4 || u > 0.6) return h;
            const [x, y, z] = h.right.wrist;
            return { ...h, right: { ...h.right, wrist: [x, y + 0.15, z] } };
        };
        expect(() => checkChange(LEVEL, LEVEL, lifted)).toThrow(
            /the right hand holds the piece at both ends, but its wrist is 0\.150 m from it/,
        );
    });
});
