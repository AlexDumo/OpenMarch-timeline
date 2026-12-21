/**
 * The swing flags: a swing flag, one short pole held in the right fist at
 * its end, and double swing flags, one in each hand. Two guard families
 * (`swingFlag`, `doubleSwingFlag`) that share their Position cue values
 * (`swing.*`), so a cue reads the same on one flag or two: each family
 * plays it with its own hands. Frame and landmarks as in `holds.ts`. Pure:
 * no three.js. The technique these follow, and what is a first take, is
 * in docs/3d/guard/swing.md.
 *
 * Every pose here is the right hand's: where its wrist is, which way the
 * pole points from the fist, and which way the silk's fly trails. The
 * silk's face and the fist's roll follow from those (`swingKey`). A
 * single swing flag's left arm hangs relaxed by the side. Double swing
 * flags put the left hand on the mirror image of the right's path at the
 * same instant (mirrored; `figure` says why not in canon): the second pole
 * rides the left hand (`doubleSwingFlag` in instruments/guard.ts),
 * so the left hand's targets are its pole's place.
 */
import { add, dot, elbowFor, mul, sub, unit } from "../instruments/arm";
import type { ArmTargets, Hold, HoldState } from "../instruments/holds";
import type { Vec3 } from "../instruments/mesh";
import { across, axisAngle, cross, rotate, type Quat } from "./frame";
import type { GuardFamily, HoldRef } from "./index";
import { FOOT } from "./arc";
import type { GuardFamilyId, GuardMove, HandKey, MoveKey } from "./move";
import { PALM, SHOULDER, holdOfPose, poseOfKey, type Side } from "./pose";

const INCH = 0.0254;
/**
 * The swing flag's pole, meters along its +Z from the fist's wrist (the
 * model's origin, `swingFlag` in instruments/guard.ts): the butt 6 cm
 * below, the tip at the end of the 52 in pole. A test holds these to the
 * model.
 */
export const SWING_POLE = {
    butt: -0.06,
    tip: 52 * INCH - 0.06,
} as const;

/** The other side of the body's center plane. */
const mirror = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];
const mirrorArm = (a: ArmTargets): ArmTargets => ({
    elbow: mirror(a.elbow),
    wrist: mirror(a.wrist),
    fingers: mirror(a.fingers),
});

/**
 * Swing flags wait at down 45 (owner, 2026-10-09), ready to start
 * swinging: the arm straight, out and down at 45 degrees from the shoulder
 * and a little forward, the pole running on along the arm from a short tab
 * in the fist. The silk trails back from the pole and a little down, so its
 * fly clears the ground. One swing flag rides the right hand with the left
 * arm relaxed at the side; a pair puts one in each hand, mirrored.
 */
const DOWN45_WRIST: Vec3 = [-0.5, 1.082, 0.086];
/**
 * The elbow bends a little back, at the arm's own lengths. (Until
 * 2026-12-19 it sat on the straight line from shoulder to wrist with the
 * forearm 1.4 cm short, so nothing said which way the arm's bones rolled,
 * and a swing out of down 45 turned the upper arm 100 degrees in a sample.)
 */
const DOWN45_RIGHT: ArmTargets = {
    elbow: elbowFor(SHOULDER.right, DOWN45_WRIST, [0, 0, -1]),
    wrist: DOWN45_WRIST,
    fingers: unit([-0.69, -0.69, 0.2]),
};
const DOWN45_LEFT = mirrorArm(DOWN45_RIGHT);
const SWING_INSTRUMENT: Hold["instrument"] = {
    origin: DOWN45_WRIST,
    // the pole along the arm; the silk's face, so its fly (+X) trails back
    bellAxis: unit([-0.69, -0.69, 0.2]),
    capsAxis: [0.719, -0.687, 0.109],
};
/**
 * A single swing flag's free left arm, relaxed at the side, the fingers a
 * touch out from straight down. (Straight down until 2026-12-19: that is
 * exactly away from a toss's waiting arm, straight up, and the hand flipped
 * over on the way, 168 degrees in a sample; a touch out, it turns out to
 * the side as the arm rises.)
 */
const RELAXED_LEFT: ArmTargets = {
    elbow: [0.231, 1.202, -0.047],
    wrist: [0.25, 0.95, 0.03],
    fingers: unit([0.15, -1, 0.05]),
};
const SWING_FLAG = (state: HoldState): Hold => ({
    family: "swingFlag",
    state,
    right: DOWN45_RIGHT,
    left: RELAXED_LEFT,
    instrument: SWING_INSTRUMENT,
});
const DOUBLE_SWING_FLAG = (state: HoldState): Hold => ({
    family: "doubleSwingFlag",
    state,
    right: DOWN45_RIGHT,
    left: DOWN45_LEFT,
    instrument: SWING_INSTRUMENT,
});
export const SWING_FLAG_HOLDS: Record<HoldState, Hold> = {
    up: SWING_FLAG("up"),
    carry: SWING_FLAG("carry"),
    trail: SWING_FLAG("trail"),
};
export const DOUBLE_SWING_FLAG_HOLDS: Record<HoldState, Hold> = {
    up: DOUBLE_SWING_FLAG("up"),
    carry: DOUBLE_SWING_FLAG("carry"),
    trail: DOUBLE_SWING_FLAG("trail"),
};

/** The normal of an arm's bend plane, as the arm solver takes it (`poseArm` in armPose.ts). */
const bendNormal = (arm: ArmTargets, side: Side = "right"): Vec3 =>
    cross(sub(arm.elbow, SHOULDER[side]), sub(arm.wrist, arm.elbow));
/** The thumb side of a hand the arm solver leaves with no roll given: across the fingers, toward the bend plane's normal. */
const thumbOf = (side: Side, arm: ArmTargets): Vec3 =>
    unit(across(bendNormal(arm, side), unit(arm.fingers)));

/**
 * One swing pose of the right arm and its flag, every direction a unit
 * vector in body space: the arm from the shoulder, the pole from the fist,
 * the silk's face (`capsAxis`), the side the elbow bends to and the fist's
 * thumb.
 */
interface SwingAim {
    arm: Vec3;
    pole: Vec3;
    caps: Vec3;
    out: Vec3;
    thumb: Vec3;
}

/** Down 45 as an aim: every other pose is turned from it. */
const DOWN45: SwingAim = {
    arm: unit(sub(DOWN45_RIGHT.wrist, SHOULDER.right)),
    pole: unit(SWING_INSTRUMENT.bellAxis),
    caps: SWING_INSTRUMENT.capsAxis,
    // the side the elbow bends to, square to the arm, as the arm solver
    // reads down 45's own elbow: its bend plane's normal is the bones'
    // roll there, and so it is through every blend out of it
    out: unit(
        cross(
            unit(sub(DOWN45_RIGHT.wrist, SHOULDER.right)),
            bendNormal(DOWN45_RIGHT),
        ),
    ),
    thumb: thumbOf("right", DOWN45_RIGHT),
};

/** The least turn that takes unit `a` to unit `b`. */
function turnBetween(a: Vec3, b: Vec3): Quat {
    const axis = cross(a, b);
    const s = Math.hypot(...axis);
    const c = dot(a, b);
    if (s < 1e-9)
        return c > 0
            ? [0, 0, 0, 1]
            : axisAngle(unit(across([0, 0, 1], a)), Math.PI);
    return axisAngle(mul(axis, 1 / s), Math.atan2(s, c));
}

/**
 * The way every swing pose is turned from: out to the right. A right arm
 * and its pole point anywhere but to the performer's left, the one way
 * the least turn from here is not one turn, so each direction they point
 * has one roll: the same wherever the arm came from, and near for near
 * directions, so no blend from one pose to another turns the arm over.
 */
const OUT_RIGHT: Vec3 = [-1, 0, 0];
/** Down 45's elbow side, silk face and thumb, turned to point out to the right (`aimed` turns them back). */
const AT_RIGHT = (() => {
    const qa = turnBetween(DOWN45.arm, OUT_RIGHT);
    const qp = turnBetween(DOWN45.pole, OUT_RIGHT);
    return {
        out: rotate(qa, DOWN45.out),
        caps: rotate(qp, DOWN45.caps),
        thumb: rotate(qp, DOWN45.thumb),
    };
})();

/**
 * The aim with the arm along `arm` and the pole along `pole`, each turned
 * the least way from out to the right (`OUT_RIGHT`): the elbow's side with
 * the arm, the silk's face and the fist with the pole. Down 45 itself
 * comes out as it is. So the fist and the silk never turn apart, and the
 * arm's bones roll the same way every time it points one way.
 */
function aimed(arm: Vec3, pole: Vec3): SwingAim {
    const [a, p] = [unit(arm), unit(pole)];
    const qa = turnBetween(OUT_RIGHT, a);
    const qp = turnBetween(OUT_RIGHT, p);
    return {
        arm: a,
        pole: p,
        caps: rotate(qp, AT_RIGHT.caps),
        out: rotate(qa, AT_RIGHT.out),
        thumb: rotate(qp, AT_RIGHT.thumb),
    };
}
/** `aim` turned by `q` as a whole, about the shoulder. */
const turned = (aim: SwingAim, q: Quat): SwingAim => ({
    arm: rotate(q, aim.arm),
    pole: rotate(q, aim.pole),
    caps: rotate(q, aim.caps),
    out: rotate(q, aim.out),
    thumb: rotate(q, aim.thumb),
});

/** How far the wrist is from the shoulder when the arm swings: bent 40 degrees, so its bend plane stays put. */
const REACH = 0.45;

/** The pole's frame for an aim: in the fist at the wrist. */
const poleFrame = (aim: SwingAim): Hold["instrument"] => ({
    origin: add(SHOULDER.right, mul(aim.arm, REACH)),
    bellAxis: aim.pole,
    capsAxis: aim.caps,
});

/** The right hand of an aim, on its pole: the fist at the wrist, the fingers along the pole. */
const rightOn = (aim: SwingAim): HandKey => ({
    on: PALM,
    fingers: aim.pole,
    out: aim.out,
    // the thumb lies along fingers × palm on the right hand
    palm: cross(aim.thumb, aim.pole),
});
/**
 * A pair's left hand for the right's aim: on the mirror image of its
 * pole, the left pole fixed to it as at down 45. The left fist's thumb is
 * the mirror's opposite (a mirror turns the bend plane's normal over, so
 * mirrored targets put the left arm half a turn from the right's mirror
 * image: holds.ts, `ArmTargets.palm`).
 */
function leftMirror(aim: SwingAim): HandKey {
    const fingers = mirror(aim.pole);
    const thumb = mul(mirror(aim.thumb), -1);
    return {
        wrist: mirror(poleFrame(aim).origin),
        fingers,
        out: mirror(aim.out),
        // palm × fingers is the thumb on the left hand
        palm: cross(fingers, thumb),
    };
}
/** A left arm at rest as a move's key: its own targets, whatever the right hand does. */
const leftAtRest = (arm: ArmTargets): HandKey => ({
    wrist: arm.wrist,
    fingers: arm.fingers,
    out: sub(arm.elbow, SHOULDER.left),
});
/** A single flag's free left arm in its moves: as it hangs. */
const RELAXED_LEFT_KEY = leftAtRest(RELAXED_LEFT);

/** A key: the right's aim at `at`, and the left's (relaxed for a single flag, the mirrored aim for a pair). */
const swingKey = (
    at: number,
    aim: SwingAim,
    left: SwingAim | null,
): MoveKey => ({
    at,
    piece: poleFrame(aim),
    right: rightOn(aim),
    left: left ? leftMirror(left) : RELAXED_LEFT_KEY,
});

/** A direction: up from level by `up` degrees, round to the performer's left of straight ahead by `left` degrees. */
function heading(up: number, left: number): Vec3 {
    const [u, l] = [(up * Math.PI) / 180, (left * Math.PI) / 180];
    return [Math.cos(u) * Math.sin(l), Math.sin(u), Math.cos(u) * Math.cos(l)];
}
const DEG = Math.PI / 180;

/**
 * A circle: the arm and the pole swing round cones about `axis` from the
 * shoulder, the arm `arm` degrees off it and the pole, flaring from the
 * fist, `pole` degrees. It starts at its lowest point, the nearest to
 * down 45, and the whole arm and flag turn about the axis from there, so
 * the silk keeps trailing the pole and the fist keeps its roll. `sign` 1
 * turns right-handed about the axis.
 */
function circleAim(
    axis: Vec3,
    armDeg: number,
    poleDeg: number,
    sign: 1 | -1,
): (phase: number) => SwingAim {
    const z = unit(axis);
    const low = unit(across([0, -1, 0], z));
    const cone = (deg: number) =>
        add(mul(z, Math.cos(deg * DEG)), mul(low, Math.sin(deg * DEG)));
    const start = aimed(cone(armDeg), cone(poleDeg));
    return (phase) => turned(start, axisAngle(z, sign * 2 * Math.PI * phase));
}

/**
 * A figure eight lying on its side in front of the performer: the arm and
 * the pole sweep out to the right, up over the outer loop's top, back in
 * across the front under the middle, round the inner loop and back out.
 * Half its width and its height, degrees, for the arm and for the pole.
 */
function eightAim(
    axis: Vec3,
    arm: [number, number],
    pole: [number, number],
): (phase: number) => SwingAim {
    const z = unit(axis);
    const out = unit(across([-1, 0, 0], z));
    const up = cross(z, out);
    const sweep = ([w, h]: [number, number], a: number) =>
        add(
            z,
            add(
                mul(out, Math.tan(w * DEG * Math.cos(a))),
                mul(up, Math.tan(h * DEG * Math.sin(2 * a) * 0.5)),
            ),
        );
    return (phase) => {
        const a = 2 * Math.PI * phase;
        return aimed(sweep(arm, a), sweep(pole, a));
    };
}

/** Keys a figure plays a loop with: this many, so the piece cuts no corner worth seeing (3 mm at most). */
const KEYS_PER_LOOP = 32;

/**
 * A spin that plays `aimAt` (the right's aim a share of the way round, 0
 * to 1) once a loop of `loop` counts. For a pair, the left plays its
 * mirror image at the same instant.
 *
 * Not in canon (one hand half a figure behind the other): a spin's loop
 * starts and ends both hands at its first key, so the hand behind would
 * start and end half a figure from down 45, over a quarter count. Out of
 * down 45 into a windmill in canon that turned the left upper arm 111
 * degrees in a sample on the real body (the limit is 40).
 */
function figure(
    id: string,
    family: GuardFamilyId,
    loop: number,
    aimAt: (phase: number) => SwingAim,
    entersFor?: GuardMove["entersFor"],
): GuardMove {
    const keys = Array.from({ length: KEYS_PER_LOOP + 1 }, (_, i) => {
        const phase = i / KEYS_PER_LOOP;
        const aim = aimAt(phase);
        return swingKey(
            loop * phase,
            aim,
            family === "doubleSwingFlag" ? aim : null,
        );
    });
    return {
        id,
        family,
        kind: "spin",
        lead: 0,
        loop,
        plane: "toaster",
        keys,
        ...(entersFor ? { entersFor } : {}),
    };
}

/**
 * A position: the arm out along `arm` from the shoulder with the pole on
 * along it, turned from down 45 (`aimed`). Built as a key, so it is the
 * hold a figure's keys would make of it.
 */
function swingPosition(state: HoldRef, family: GuardFamilyId, arm: Vec3): Hold {
    const aim = aimed(arm, arm);
    const key = swingKey(0, aim, family === "doubleSwingFlag" ? aim : null);
    const hold = holdOfPose(poseOfKey(key), { family, state });
    // the single flag's free arm keeps its own hang
    return family === "swingFlag" ? { ...hold, left: RELAXED_LEFT } : hold;
}

/**
 * The front circle: forward and out to the right, a little up, so the
 * pole stays well on its own side of the middle and a pair's two silks,
 * trailing in over the top, don't meet (at 30 degrees out they did);
 * clockwise as the performer sees it (in under the bottom, up the inside,
 * out over the top).
 */
const FRONT_CIRCLE = circleAim(heading(10, -45), 25, 28, 1);
/**
 * The side circle (a forward windmill): out to the right, tipped up, so
 * the pole clears the turf at the bottom. Back past the hip and up behind,
 * forward over the top and down in front.
 */
const SIDE_CIRCLE = circleAim(heading(30, -90), 55, 55, -1);
/**
 * The overhead circle: the pole circles over the right side of the head,
 * never past straight up, so a pair's two never meet. Out, forward, up
 * over the head and back.
 */
const OVERHEAD_CIRCLE = circleAim(heading(68, -90), 20, 22, 1);
/** The figure eight: in front, a little to the right, starting out to the right; its inner loop crosses in front of the middle. */
const EIGHT = eightAim(heading(5, -20), [30, 40], [40, 60]);
/** A pair's figure eights: each on its own side of the middle, narrower, so the two poles never cross. */
const PAIR_EIGHT = eightAim(heading(5, -30), [20, 40], [25, 60]);

/** A swing toss's heights, the balance point above the floor: 8 and 11 ft for a 1 and a 2 (a first take). */
const TOSS_PEAKS = [8, 11].map((feet) => feet * FOOT);
/** Where a swing flag turns in the air: the middle of its pole, the silk's weight on it. */
const TOSS_BALANCE = 0.6;

/**
 * The swing toss: the arm sweeps up the right side from low and out,
 * through level, and lets the pole go above the shoulder with it turning
 * up and over toward the performer's left (counterclockwise as they see
 * it), in the plane across the body. Caught in down 45, the hand already
 * there. A pair throws the right flag and keeps the left at down 45; a
 * single flag's free arm stays by the side.
 */
function swingToss(family: GuardFamilyId): GuardMove {
    const key = (at: number, up: number) => {
        const d = heading(up, -85);
        return swingKey(at, aimed(d, d), null);
    };
    const keys = [key(-0.5, -25), key(-0.25, 10), key(0, 45)];
    // the left hand keeps what it has: a pair's left flag at down 45, a
    // single flag's free arm by the side (raised straight up, as every
    // other toss's waits, it went up and back down for a one-count toss
    // and the hand turned 63 degrees in a sample on the real body)
    const left =
        family === "doubleSwingFlag"
            ? leftAtRest(DOWN45_LEFT)
            : RELAXED_LEFT_KEY;
    return {
        id: "swing.toss",
        family,
        kind: "toss",
        lead: 1,
        keys: keys.map((k) => ({ ...k, left })),
        ends: "swing.down45",
        air: {
            turns: "setting",
            turnSign: 1,
            plane: "toaster",
            balance: TOSS_BALANCE,
            peaks: TOSS_PEAKS,
            ready: { left, head: { pitch: 25, roll: 0 } },
        },
    };
}

function swingFamily(family: "swingFlag" | "doubleSwingFlag"): GuardFamily {
    const up =
        family === "swingFlag"
            ? SWING_FLAG_HOLDS.up
            : DOUBLE_SWING_FLAG_HOLDS.up;
    const position = (id: string, arm: Vec3) =>
        swingPosition(id as HoldRef, family, arm);
    const moves = [
        figure("swing.frontCircle", family, 1, FRONT_CIRCLE),
        figure("swing.sideCircle", family, 2, SIDE_CIRCLE),
        // front is far below the circle: a quarter count turns the upper
        // arm 71 degrees in a sample on the real body, half a count less
        figure("swing.overheadCircle", family, 1, OVERHEAD_CIRCLE, {
            "swing.front": 0.5,
        }),
        // up 45's silk trails the other way from the eight's start: a
        // quarter count turns the pole 20 degrees in a sample, half a count 12
        figure(
            "swing.figureEight",
            family,
            2,
            family === "swingFlag" ? EIGHT : PAIR_EIGHT,
            { "swing.up45": 0.5 },
        ),
        swingToss(family),
    ];
    return {
        positions: {
            "swing.down45": up,
            "swing.up45": position("swing.up45", heading(45, -45)),
            "swing.side": position("swing.side", heading(0, -85)),
            "swing.front": position("swing.front", heading(0, -15)),
        },
        moves: Object.fromEntries(moves.map((m) => [m.id, m])),
        defaultPosition: "swing.down45",
    };
}

export const SWING: GuardFamily = swingFamily("swingFlag");
export const DOUBLE_SWING: GuardFamily = swingFamily("doubleSwingFlag");
