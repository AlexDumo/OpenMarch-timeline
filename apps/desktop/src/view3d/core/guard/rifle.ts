/**
 * The rifle family: its holds, positions and moves. The rifle's frame
 * (guard.ts): the origin at the wrist of the stock where the right hand
 * holds it, +Z toward the muzzle (0.61 m), the butt 0.3 m behind, +Y the
 * rifle's top. Frame and landmarks as in `holds.ts`. Pure: no three.js.
 */
import { add, armTo, mul, sub, unit } from "../instruments/arm";
import type { Hold, HoldState } from "../instruments/holds";
import type { Vec3 } from "../instruments/mesh";
import type { GuardFamily, HoldRef } from "./index";
import type { GuardMove, MoveKey } from "./move";
import { holdOfPose, poseOfKey } from "./pose";

/**
 * Where a hand goes on the rifle, meters up its +Z from the wrist of the
 * stock (`RIFLE_STATIONS` and the bolt plate in guard.ts).
 */
const ON = {
    /** Over the edge of the butt (the butt plate is at -0.3). */
    butt: -0.26,
    /** The wrist of the stock, where the right hand carries it. */
    neck: 0,
    /** The middle of the bolt plate (0.045 to 0.205): the balance point, which a toss turns about. */
    bolt: 0.125,
    /** A third of the rifle's length (0.91 m) back from the muzzle: where the left hand lifts a toss. */
    thirdFromTip: 0.307,
    /** Over the edge of the tip (the muzzle is at 0.61). */
    muzzle: 0.56,
} as const;

const PALM_UP: Vec3 = [0, 1, 0];
const PALM_DOWN: Vec3 = [0, -1, 0];
/**
 * A hand under the rifle, cradling it: the whole hand below the rifle's
 * line, the fingers reaching forward under it and a little up.
 */
const FINGERS_UNDER: Vec3 = [0, 0.2, 1];
/** A hand on top of the rifle: the whole hand above its line, the fingers forward over it and a little down. */
const FINGERS_OVER: Vec3 = [0, -0.2, 1];
/**
 * How far off the rifle's line a hand's middle is when it lies on the
 * wood, meters: the wood's edge there (`RIFLE_STATIONS`) and half a
 * hand's thickness. The line runs along the top of the butt and through
 * the middle of the fore-end.
 */
const LIFT = {
    overButt: 0.035,
    underNeck: -0.04,
    underForeEnd: -0.034,
    overTip: 0.026,
} as const;
/** How far in front of the body a toss turns, clear of the face. */
const TOSS_PLANE = 0.3;
/** Shoulder height: where the bolt is when a toss leaves the hands. */
const SHOULDER_HEIGHT = 1.4;

/**
 * The rifle in the plane across the body, muzzle to the performer's left:
 * its bolt at `height`, `plane` in front of the body (absent: where a
 * toss turns) and `side` to the performer's left of the center line
 * (absent: on it), the muzzle raised `tiltDeg` above level (the butt as far
 * below).
 */
function rifleAcross(
    height: number,
    tiltDeg: number,
    plane = TOSS_PLANE,
    side = 0,
): Hold["instrument"] {
    const a = (tiltDeg * Math.PI) / 180;
    const toMuzzle: Vec3 = [Math.cos(a), Math.sin(a), 0];
    return {
        origin: sub([side, height, plane], mul(toMuzzle, ON.bolt)),
        bellAxis: toMuzzle,
        capsAxis: [-Math.sin(a), Math.cos(a), 0],
    };
}

/**
 * Left flat's grips, which a toss leaves (owner, 2026-12-11,
 * docs/3d/technique.md): the left hand under the rifle, palm up, a third
 * of its length back from the tip; the right on top of the butt, palm
 * down. It lands in `RIGHT_FLAT`, the hands traded over and under.
 */
const LEFT_FLAT = {
    right: {
        on: ON.butt,
        lift: LIFT.overButt,
        fingers: FINGERS_OVER,
        palm: PALM_DOWN,
    },
    left: {
        on: ON.thirdFromTip,
        lift: LIFT.underForeEnd,
        fingers: FINGERS_UNDER,
        palm: PALM_UP,
    },
} as const;
/**
 * Right flat's grips, which a toss lands in (owner, 2026-12-11): the right
 * hand under the curve where the butt meets the middle (the neck), palm
 * up; the left on top of the edge of the tip, palm down; wrists below
 * elbows.
 */
const RIGHT_FLAT = {
    right: {
        on: ON.neck,
        lift: LIFT.underNeck,
        fingers: FINGERS_UNDER,
        palm: PALM_UP,
    },
    left: {
        on: ON.muzzle,
        lift: LIFT.overTip,
        fingers: FINGERS_OVER,
        palm: PALM_DOWN,
    },
} as const;

/**
 * The grips of the rifle's two flats, as hand keys on the rifle: the one
 * definition the positions and the toss's release and catch share.
 */
export const RIFLE_GRIPS = {
    leftFlat: LEFT_FLAT,
    rightFlat: RIGHT_FLAT,
} as const satisfies Record<string, Pick<MoveKey, "right" | "left">>;

/**
 * The line both flats hold the rifle on (owner, 2026-10-09, the line port
 * arms had): level across the front of the body at the waist, top up, the
 * neck in front of the right hip, the butt out past it and the tip to the
 * performer's left.
 */
const FLAT_LINE: Hold["instrument"] = {
    origin: [-0.15, 1.08, 0.22],
    bellAxis: [1, 0, 0],
    capsAxis: [0, 1, 0],
};

/**
 * Where the elbows go in a flat: down by the sides and a little back, the
 * arms hanging from the shoulders, not winged out.
 */
const FLAT_ELBOW_RIGHT: Vec3 = [-0.6, -1, -0.25];
const FLAT_ELBOW_LEFT: Vec3 = [0.6, -1, -0.25];

/** The rifle on the flat line in `grips`, as a hold of `state`. */
const flatHold = (
    state: HoldRef,
    { right, left }: Pick<MoveKey, "right" | "left">,
): Hold => ({
    ...holdOfPose(
        poseOfKey({
            at: 0,
            piece: FLAT_LINE,
            right: { ...right, out: FLAT_ELBOW_RIGHT },
            left: { ...left, out: FLAT_ELBOW_LEFT },
        }),
        { family: "rifle", state },
    ),
    // the line as written, not as it comes back through the piece's frame
    instrument: FLAT_LINE,
});

/**
 * Right flat (owner, 2026-12-12): the rifle's `up`, and so the hold of a
 * rifle performer with no Position cue, so it keeps that state. Carry and
 * trail are right flat too.
 */
const RIGHT_FLAT_HOLD = flatHold("up", RIGHT_FLAT);
/** Left flat (owner, 2026-12-12): the line right flat has, the hands traded over and under. */
const LEFT_FLAT_HOLD = flatHold("rifle.leftFlat", LEFT_FLAT);

export const RIFLE_HOLDS: Record<HoldState, Hold> = {
    up: RIGHT_FLAT_HOLD,
    carry: flatHold("carry", RIGHT_FLAT),
    trail: flatHold("trail", RIGHT_FLAT),
};

/**
 * Vertical, a first take (it was "present" until the owner's 2026-12-12
 * ruling retired the military names): the rifle vertical on the body's
 * center line, muzzle up, its top toward the performer and the sling out
 * front. The right hand holds the wrist of the stock near the belly
 * button, the left the fore-end at chest height, the rifle a hand's width
 * in front of the chest. Each hand wraps the rifle from its own side, the
 * fingers across the front.
 */
const VERTICAL_GRIP: Vec3 = [0, 1.06, 0.25];
const VERTICAL_UP: Vec3 = [0, 1, 0];
/** How far up the rifle the left hand holds the fore-end. */
const VERTICAL_FORE_END = 0.28;
/** From the wrist to where the hand closes on the rifle. */
const VERTICAL_PALM = 0.07;
const VERTICAL_RIGHT_FINGERS: Vec3 = unit([0.7, 0, 0.7]);
const VERTICAL_LEFT_FINGERS: Vec3 = unit([-0.7, 0, 0.7]);
const RIFLE_VERTICAL: Hold = {
    family: "rifle",
    state: "rifle.vertical",
    right: armTo(
        "right",
        sub(VERTICAL_GRIP, mul(VERTICAL_RIGHT_FINGERS, VERTICAL_PALM)),
        VERTICAL_RIGHT_FINGERS,
        [-1, -0.4, 0.2],
    ),
    left: armTo(
        "left",
        sub(
            add(VERTICAL_GRIP, mul(VERTICAL_UP, VERTICAL_FORE_END)),
            mul(VERTICAL_LEFT_FINGERS, VERTICAL_PALM),
        ),
        VERTICAL_LEFT_FINGERS,
        [1, -0.3, 0],
    ),
    instrument: {
        origin: VERTICAL_GRIP,
        bellAxis: VERTICAL_UP,
        capsAxis: [0, 0, -1],
    },
};

/**
 * Where the bolt is at the dip. Higher than the flats' line: the approved
 * grips are 0.57 m apart along the rifle, 0.4 m apart in height at 45
 * degrees, and the left hand, down under the dipped fore-end, is at the
 * end of its arm.
 */
const DIP_HEIGHT = FLAT_LINE.origin[1] + 0.12;
/** In front of the body, a little further out than the flats hold the rifle, so the right arm has room behind the raised butt. */
const DIP_PLANE = 0.28;
/**
 * And a little to the performer's right of the center line, so the right
 * hand, up on the butt, is out beside the shoulder and not against it.
 */
const DIP_SIDE = -0.12;
/** How far above level the muzzle is when the rifle leaves the hands, degrees. */
const RELEASE_TILT = 30;
/**
 * The prep of a toss that dips `dip` degrees: its keys from the dip, on the
 * count before the release, to the release. On that count the rifle is
 * tilted `dip` degrees to the ground about its bolt, the tip and the left
 * hand down and the butt and the right hand up (owner, 2026-12-12), in
 * left flat's grips. From there the right hand drives the butt down and
 * the left lifts the tip: the rifle swings up through level and leaves the
 * hands a count later, on the click, the muzzle `RELEASE_TILT` above
 * level at shoulder height. The swing is the throw, so it gathers speed:
 * the keys follow the square of the time since the dip, closer together
 * toward the release, where the rifle moves fastest.
 */
function dipAndThrow(dip: number): MoveKey[] {
    /**
     * The right elbow `at` counts before the release: out to the
     * performer's right at the dip, level with the shoulder, the forearm
     * near level from it forward to the hand on the raised butt, and out
     * beside the shoulder still at the release.
     */
    const elbowAt = (at: number): Vec3 => {
        const through = Math.min(1, Math.max(0, 1 + at));
        return add(
            mul(DIP_ELBOW_RIGHT, 1 - through),
            mul(SWING_ELBOW_RIGHT, through),
        );
    };
    /** The rifle `at` counts before the release, that far through the swing. */
    const swing = (at: number): MoveKey => {
        const through = (1 + at) ** 2;
        return {
            at,
            piece: rifleAcross(
                DIP_HEIGHT + (SHOULDER_HEIGHT - DIP_HEIGHT) * through,
                -dip + (RELEASE_TILT + dip) * through,
                DIP_PLANE + (TOSS_PLANE - DIP_PLANE) * through,
                DIP_SIDE * (1 - through),
            ),
            ...LEFT_FLAT,
            right: { ...LEFT_FLAT.right, out: elbowAt(at) },
        };
    };
    return [-1, -0.75, -0.5, -0.375, -0.25, -0.125, 0].map(swing);
}

/** Where the right elbow is at the release: out to the performer's right, a little under shoulder height. */
const SWING_ELBOW_RIGHT: Vec3 = [-1, -0.3, 0];
/**
 * Where the right elbow is at the dip: out to the performer's right and
 * as far back. The lean back is what gets it there inside the arms' limits
 * (`guardArms.test.ts`). On its way up from under the neck to the raised
 * butt the right wrist passes close in front of its shoulder, the arm
 * folded, and the elbow has to stick out somewhere: with a side that
 * points only out, it whips round behind the wrist's line in two samples
 * (the hand turned 44 degrees in one, over the limit of 40). Leaning back,
 * it goes out and back steadily as the arm folds and comes level as it
 * opens: 28 degrees a sample at most, under the prep's own 32.
 */
const DIP_ELBOW_RIGHT: Vec3 = [-1, 0, -0.8];

/** The rifle toss's dip, degrees (owner, 2026-12-12). */
const TOSS_DIP = 45;

/**
 * The toss, thrown by its number (owner, 2026-12-12; docs/3d/technique.md):
 * the cue's `turns` setting is how many times the rifle turns in the air,
 * and sets how high it goes. It turns in the plane across the body, leaves
 * from left flat's grips and is caught directly in right flat, where the
 * performer stays.
 *
 * The prep is a count and a half. Over the first half count the hands
 * trade to left flat's grips, going round the rifle one at a time, as the
 * rifle goes into the dip. The dip is hit on the count before the release
 * (`dipAndThrow`): the tip and the left hand down 45 degrees, the butt and
 * the right hand up. Over the last count the right hand presses the butt
 * down while the left lifts under the fore-end, a third of the rifle back
 * from its tip, so the muzzle comes up on the performer's left and, in the
 * air, goes over the top: the air's turn carries on the way the swing
 * goes. Seen by the performer that is clockwise, so `turnSign` is -1.
 *
 * A first take: the direction follows the right hand pushing the butt down
 * from a flat (muzzle to the performer's left). The owner has not yet
 * checked it against video.
 */
const TOSS: GuardMove = {
    id: "rifle.toss",
    family: "rifle",
    kind: "toss",
    lead: 1.5,
    dip: TOSS_DIP,
    keys: dipAndThrow(TOSS_DIP),
    // caught in right flat's grips at the waist, the arms already down and waiting
    ends: "rifle.rightFlat",
    air: {
        turns: "setting",
        turnSign: -1,
        plane: "toaster",
        balance: ON.bolt,
        // the arms wait as every toss's do (`READY_ARMS`), the eyes on the rifle
        ready: { head: { pitch: 25, roll: 0 } },
    },
};

export const RIFLE: GuardFamily = {
    positions: {
        "rifle.rightFlat": RIGHT_FLAT_HOLD,
        "rifle.leftFlat": LEFT_FLAT_HOLD,
        "rifle.vertical": RIFLE_VERTICAL,
    },
    moves: { "rifle.toss": TOSS },
    defaultPosition: "rifle.rightFlat",
};
