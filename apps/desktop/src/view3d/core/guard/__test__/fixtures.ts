/**
 * A small toss and a small spin for the sampler's own tests. The real
 * moves live in the family files; these only exercise the player.
 */
import { unit } from "../../instruments/arm";
import type { Hold } from "../../instruments/holds";
import type { Vec3 } from "../../instruments/mesh";
import type { GuardMove, MoveKey } from "../move";

const level = (origin: Vec3): Hold["instrument"] => ({
    origin,
    bellAxis: [1, 0, 0], // the tip to the performer's left
    capsAxis: [0, 1, 0],
});
/**
 * A rifle held level at the waist with both hands' wrists on its line, the
 * right at the origin and the left 0.36 m up it, no roll said: the rifle's
 * `up` before right flat (owner, 2026-12-12). The checks' own tests use it,
 * so they test the checks and not the rifle's positions.
 */
export const LEVEL: Hold = {
    family: "rifle",
    state: "up",
    right: {
        elbow: [-0.276, 1.217, 0.033],
        wrist: [-0.15, 1.08, 0.22],
        fingers: unit([0.5, 0, 0.85]),
    },
    left: {
        elbow: [0.301, 1.23, 0.022],
        wrist: [0.21, 1.08, 0.22],
        fingers: unit([-0.5, 0, 0.85]),
    },
    instrument: {
        origin: [-0.15, 1.08, 0.22],
        bellAxis: [1, 0, 0],
        capsAxis: [0, 1, 0],
    },
};

/** Both hands where `LEVEL` has them: the right at the origin, the left 0.36 m up the piece. */
const BOTH = { right: { on: 0 }, left: { on: 0.36 } } as const;

export const RELEASE: Vec3 = [-0.18, 1.3, 0.3];
/** Where `CAUGHT` holds the piece. */
export const CATCH: Vec3 = [-0.18, 1.2, 0.3];
/** A position to catch the test toss in: `LEVEL`, moved to `CATCH`. */
export const CAUGHT: Hold = {
    ...LEVEL,
    state: "rifle.caught" as Hold["state"],
    right: { ...LEVEL.right, wrist: CATCH },
    left: { ...LEVEL.left, wrist: [CATCH[0] + 0.36, CATCH[1], CATCH[2]] },
    instrument: { ...LEVEL.instrument, origin: CATCH },
};
export const DIP: Vec3 = [-0.15, 1.0, 0.25];
export const BALANCE = 0.18;

/** One turn in the toaster plane from a level rifle, half a count of prep, caught in the position after. */
export const TOSS: GuardMove = {
    id: "test.toss",
    family: "rifle",
    kind: "toss",
    lead: 0.5,
    keys: [
        { at: -0.25, piece: level(DIP), ...BOTH },
        { at: 0, piece: level(RELEASE), ...BOTH },
    ],
    air: {
        turns: 1,
        plane: "toaster",
        balance: BALANCE,
        ready: {
            right: { wrist: [-0.2, 1.3, 0.28], fingers: [0, 1, 0] },
            left: { wrist: [0.2, 1.3, 0.28], fingers: [0, 1, 0] },
            head: { pitch: 25, roll: 0 },
        },
    },
};

export const tossWith = (air: Partial<NonNullable<GuardMove["air"]>>) => ({
    ...TOSS,
    air: { ...TOSS.air!, ...air },
});

export const SPIN_CENTER: Vec3 = [0, 1.1, 0.25];
/** A level rifle at the belly, turned `turns` counterclockwise as the performer sees it. */
const spinKey = (at: number, turns: number): MoveKey => {
    const a = 2 * Math.PI * turns;
    return {
        at,
        piece: {
            origin: SPIN_CENTER,
            // from the performer's left (+X) round to down (-Y)
            bellAxis: [Math.cos(a), -Math.sin(a), 0],
            capsAxis: [Math.sin(a), Math.cos(a), 0],
        },
        right: { on: -0.1 },
        left: { on: 0.1 },
    };
};

/**
 * Half a turn per count about the piece's origin, counterclockwise as the
 * performer sees it: the tip goes from the performer's left to down,
 * right, up, and left again over two counts.
 */
export const SPIN: GuardMove = {
    id: "test.spin",
    family: "rifle",
    kind: "spin",
    lead: 0,
    loop: 2,
    plane: "toaster",
    keys: [0, 0.5, 1, 1.5, 2].map((at) => spinKey(at, at / 2)),
};
