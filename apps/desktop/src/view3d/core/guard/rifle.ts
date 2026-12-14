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
import { PALM, SIDE_ARMS, holdOfPose, poseOfKey } from "./pose";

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
 * Right shoulder, a first take (2026-12-12): the carried rest. The rifle
 * stands upright on the right shoulder, muzzle up, leaning back a little
 * so it lies against the front of the shoulder, its top toward the
 * performer. The butt is in the right hand: the arm hangs nearly straight,
 * the hand cupped under the butt plate, palm up along the rifle, fingers
 * forward under the toe. The left arm hangs at the side.
 */
const SHOULDER_LEAN = (6 * Math.PI) / 180;
const SHOULDER_UP: Vec3 = [
    0,
    Math.cos(SHOULDER_LEAN),
    -Math.sin(SHOULDER_LEAN),
];
/** Where the butt plate's middle is: in front of the right hip, at the end of the hanging arm. */
const SHOULDER_BUTT: Vec3 = [-0.23, 1.0, 0.165];
const SHOULDER_PIECE: Hold["instrument"] = {
    origin: add(SHOULDER_BUTT, mul(SHOULDER_UP, 0.3)),
    bellAxis: SHOULDER_UP,
    capsAxis: [0, 0, -1],
};
const RIGHT_SHOULDER: Hold = {
    ...holdOfPose(
        poseOfKey({
            at: 0,
            piece: SHOULDER_PIECE,
            right: {
                // just under the butt plate, in the middle of it
                on: -0.31,
                lift: -0.035,
                fingers: [0, 0.25, 1],
                palm: SHOULDER_UP,
                out: [-0.3, 0, -1],
            },
            // The fingers a little forward of straight down, and the hand
            // a little in front of the leg: an arm that goes from here to
            // straight up for a toss then swings up in front of the body.
            left: {
                wrist: [0.25, 0.955, 0.07],
                fingers: [0, -0.92, 0.4],
                // bent a little out to the side, as the waiting arms of a toss are
                out: [1, 0, 0],
            },
        }),
        { family: "rifle", state: "rifle.rightShoulder" },
    ),
    instrument: SHOULDER_PIECE,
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
 * opens. Measured over the prep out of every rifle position: the arms turn
 * 28 degrees a sample at most with the whole prep and 30 with half a count
 * of it, under the prep's own 32.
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

/**
 * Counts a spin takes to change into its own flat's grips out of another
 * position, and out of them into another after: the half count a toss's
 * prep takes the hands to trade over and under.
 */
const SPIN_ENTERS = 0.5;
/** A spin's keys in each turn: a sixteenth of a turn apart, so the rifle's origin keeps to its circle. */
const SPIN_KEYS = 16;
/**
 * The rifle in the plane across the body, `turns` round from level with
 * its muzzle to the performer's left, counterclockwise as the performer
 * sees it (the muzzle goes down first; clockwise: negative), about the
 * point `pivotOn` meters up it, which stays at `pivot`.
 */
function rifleSpun(
    pivot: Vec3,
    pivotOn: number,
    turns: number,
): Hold["instrument"] {
    const a = 2 * Math.PI * turns;
    const toMuzzle: Vec3 = [Math.cos(a), -Math.sin(a), 0];
    return {
        origin: sub(pivot, mul(toMuzzle, pivotOn)),
        bellAxis: toMuzzle,
        capsAxis: [Math.sin(a), Math.cos(a), 0],
    };
}
const eased = (u: number) => {
    const c = Math.min(1, Math.max(0, u));
    return c * c * (3 - 2 * c);
};
/**
 * How far the spinning hand's palm has turned with the rifle `t` of the
 * way through a turn, in quarter turns: flat at the start (horizontal),
 * on its edge by a quarter of the way round (vertical), there until
 * halfway, and flat again by the end, where it has the rifle as it began.
 */
const palmTurned = (t: number) =>
    t <= 0.25 ? eased(t / 0.25) : t <= 0.5 ? 1 : 1 - eased((t - 0.5) / 0.4);
/**
 * Where the spinning hand's middle is, off the rifle's line toward its
 * top, half a turn on, when the rifle is the other way up: just inside
 * the wood's top face there (`RIFLE_STATIONS`: the top is 0.004 m off the
 * line at the neck and 0.021 m a third back from the tip). On the count
 * the hand lies under the rifle; as the rifle rolls over it the hand sinks
 * through the wood to here. So in the body's space it stays under the grip
 * while the rifle turns over it, and it never reaches the top face: it has
 * no face to trade mid-turn.
 */
const SPIN_SUNK = { neck: 0, thirdFromTip: 0.015 } as const;

/**
 * One turn of a spin in one hand, `sign` 1 counterclockwise as the
 * performer sees it and -1 clockwise, a count long.
 *
 * The rifle turns about the spinning hand's grip, which stays where the
 * flat it starts from has it: in front of the body at the waist, elbows
 * still. That hand stays under the grip and the rifle rolls over it: its
 * palm turns with the rifle from flat to on its edge over the first
 * quarter turn and comes back flat for the next turn. The other hand is on
 * top of its end of the rifle on the count and pushes it down. As it lets
 * go its arm drops to the performer's side, straight down outside the leg
 * (owner, 2026-12-12: "the drop spin for flag and rifle, the free arm
 * should be by their side"; for the left spin, the same rule mirrored, is
 * this file's reading). It comes back only to take the end again: up
 * beside the end's circle as the end comes over, and onto it for the last
 * sixteenth of the turn.
 */
function spinKeys(
    sign: 1 | -1,
    grips: Pick<MoveKey, "right" | "left">,
    spins: "right" | "left",
    sunk: number,
    palmTurns: boolean,
    turns: 1 | 2 = 1,
): MoveKey[] {
    const other = spins === "right" ? "left" : "right";
    const [held, pushed] = [grips[spins], grips[other]];
    if (!("on" in held && "on" in pushed)) return [];
    // the grip point of the spinning hand in the flat: the rifle turns about it
    const pivot = add(FLAT_LINE.origin, mul(FLAT_LINE.bellAxis, held.on));
    // toward the performer's own side of the pushing hand
    const outward = other === "left" ? 1 : -1;
    const pushedAt = add(FLAT_LINE.origin, mul(FLAT_LINE.bellAxis, pushed.on));
    const elbow = (side: "right" | "left") =>
        side === "right" ? FLAT_ELBOW_RIGHT : FLAT_ELBOW_LEFT;
    const pushing: MoveKey["right"] = { ...pushed, out: elbow(other) };
    // the pushing hand's wrist where it pushes: a palm's length back from its middle on the rifle's face
    const pushWrist = sub(
        add(pushedAt, [0, pushed.lift ?? 0, 0]),
        mul(unit(pushed.fingers ?? [0, 0, 1]), PALM),
    );
    type Free = Extract<MoveKey["right"], { wrist: Vec3 }>;
    /** The pushing hand off the rifle, its wrist `[out, up, forward]` from where it pushes. */
    const free = (by: Vec3): Free => ({
        wrist: add(pushWrist, [by[0] * outward, by[1], by[2]]),
        fingers: FINGERS_OVER,
        palm: PALM_DOWN,
        out: elbow(other),
    });
    // By the performer's side while it is off the rifle (owner,
    // 2026-12-12): straight down outside the leg, a relaxed blade hand.
    const side = SIDE_ARMS[other] as Free;
    // Lifted beside the end's circle as the end comes over, an eighth of
    // a turn before the count: from here the hand comes in on top of the
    // end and rides it down the last sixteenth.
    const over = free([0.005, 0.26, 0]);
    // the pushing hand just off its grip, the push begun
    const lets = free([0, -0.008, 0]);
    /** A free hand `u` of the way from `a` to `b`, eased. */
    const between = (a: Free, b: Free, u: number): Free => {
        const e = eased(u);
        const mix = (x: Vec3 | undefined, y: Vec3 | undefined): Vec3 =>
            add(mul(x ?? [0, 0, 0], 1 - e), mul(y ?? [0, 0, 0], e));
        return {
            wrist: mix(a.wrist, b.wrist),
            fingers: mix(a.fingers, b.fingers),
            palm: mix(a.palm, b.palm),
            out: mix(a.out, b.out),
        };
    };
    // a key every sixteenth of a turn, through the count's `turns`
    const KEYS = SPIN_KEYS * turns;
    /** Keys by which the arm is down at the side (five sixteenths of the count), and from which it comes back up (nine). */
    const [DOWN_BY, UP_FROM] = [(5 * KEYS) / 16, (9 * KEYS) / 16];
    // At two turns a count the end comes round too fast to ride (0.12 m a
    // sample, where a wrist may go 0.085): the hand comes in from just
    // above and behind its grip and is on the end only on the count.
    const lands = free([0, 0.03, -0.03]);
    // the pushing hand just above its grip, about to take the end
    const arrives = free([0, 0.004, 0]);
    /** The pushing hand at key `k` of the count. */
    const pusherAt = (k: number): MoveKey["right"] => {
        if (k === 0 || k === KEYS) return pushing;
        if (k < DOWN_BY) return between(lets, side, k / DOWN_BY);
        if (k <= UP_FROM) return side;
        if (turns === 1)
            return k === KEYS - 1
                ? pushing
                : between(side, over, (k - UP_FROM) / (KEYS - 2 - UP_FROM));
        return between(side, lands, (k - UP_FROM) / (KEYS - 1 - UP_FROM));
    };
    /** The spinning hand `t` of the way through the turn. */
    const spinningAt = (t: number): MoveKey["right"] => {
        const turned = palmTurns ? (palmTurned(t) * Math.PI) / 2 : 0;
        // on its face on the count, sunk into the wood's edge when the rifle is the other way up
        const sink = (1 - Math.cos(2 * Math.PI * t)) / 2;
        return {
            ...held,
            lift: (held.lift ?? 0) * (1 - sink) + sunk * sink,
            // from where the flat has it toward the way the rifle's top goes
            palm: [sign * Math.sin(turned), Math.cos(turned), 0],
            out: elbow(spins),
        };
    };
    const first = rifleSpun(pivot, held.on, 0);
    /** The key at count `t`: the rifle `turns * t` round, the spinning hand that far through its turn. */
    const keyAt = (t: number, pusher: MoveKey["right"], last = false) => {
        const round = turns * t;
        const spinning = spinningAt(round - Math.floor(round));
        return {
            at: t,
            // the last key is the first, exactly
            piece: last ? first : rifleSpun(pivot, held.on, sign * round),
            ...(spins === "right"
                ? { right: spinning, left: pusher }
                : { left: spinning, right: pusher }),
        };
    };
    const keys: MoveKey[] = [];
    for (let k = 0; k <= KEYS; k++) {
        // Off the rifle from the first instant after the count: the end
        // drops away faster than the arm can follow, and a hand still
        // counted on it would be dragged after it.
        if (k === 1) keys.push(keyAt(1 / (4 * KEYS), lets));
        // And at two turns a count, on it only at the last instant before
        // the count: a hand counted on the end sooner would be dragged up
        // to meet it as it comes over.
        if (k === KEYS && turns === 2)
            keys.push(keyAt(1 - 1 / (4 * KEYS), arrives));
        keys.push(keyAt(k / KEYS, pusherAt(k), k === KEYS));
    }
    return keys;
}

/**
 * The drop spin, a first take (2026-12-12): one turn a count right in
 * front of the body, the tip counterclockwise as the performer sees it
 * (owner, 2026-10-10). Out of right flat: the left hand pushes the nose
 * down, the rifle rolls over the right wrist at the neck and the right
 * hand has it again at the neck as the nose comes round; the right palm
 * goes horizontal, vertical, horizontal; the elbows stay still, and the
 * rifle turns at the waist, not the chest (`spinKeys`).
 *
 * What it does not show: the right hand stays at the neck all the way
 * round (one hand has to hold the rifle at every sample), so the letting
 * go and taking it again read only as the palm turning back.
 */
const DROP_SPIN: GuardMove = {
    id: "rifle.dropSpin",
    family: "rifle",
    kind: "spin",
    lead: 0,
    loop: 1,
    plane: "toaster",
    enters: SPIN_ENTERS,
    keys: spinKeys(1, RIGHT_FLAT, "right", SPIN_SUNK.neck, true),
};

/**
 * The left spin, a first take (2026-12-12): the drop spin's mirror, out of
 * left flat. The rifle turns in the left hand, a third of its length back
 * from the tip, the other way round (clockwise as the performer sees it):
 * the right hand pushes the butt down.
 *
 * The left palm stays flat under the rifle all the way round. In left
 * flat the model's left hand is already turned as far as its arm lets it
 * (172 degrees from its bend plane), so turning it on with the rifle, as
 * the drop spin's right palm turns, would wring the forearm.
 */
const LEFT_SPIN: GuardMove = {
    id: "rifle.leftSpin",
    family: "rifle",
    kind: "spin",
    lead: 0,
    loop: 1,
    plane: "toaster",
    enters: SPIN_ENTERS,
    keys: spinKeys(-1, LEFT_FLAT, "left", SPIN_SUNK.thirdFromTip, false),
};

/**
 * Double time, a first take (2026-12-14): the drop spin at twice its
 * speed, two turns a count, out of right flat. The left hand pushes the
 * nose down on each count and its arm is by the side between (the owner's
 * drop spin rule, 2026-12-12, applied here: this file's reading).
 *
 * The written technique has double time's grips alternate bottom, top. A
 * hand that is under the rifle one turn and on top of it the next trades
 * faces with no second hand holding, which the format can't say, so only
 * the palm shows it: flat under the rifle on the count and on the "and",
 * on its edge a quarter turn after each.
 */
const DOUBLE_TIME: GuardMove = {
    id: "rifle.doubleTime",
    family: "rifle",
    kind: "spin",
    lead: 0,
    loop: 1,
    plane: "toaster",
    enters: SPIN_ENTERS,
    keys: spinKeys(1, RIGHT_FLAT, "right", SPIN_SUNK.neck, true, 2),
};

/** Left double time, a first take (2026-12-14): the left spin at twice its speed, out of left flat. */
const LEFT_DOUBLE_TIME: GuardMove = {
    id: "rifle.leftDoubleTime",
    family: "rifle",
    kind: "spin",
    lead: 0,
    loop: 1,
    plane: "toaster",
    enters: SPIN_ENTERS,
    keys: spinKeys(-1, LEFT_FLAT, "left", SPIN_SUNK.thirdFromTip, false, 2),
};

export const RIFLE: GuardFamily = {
    positions: {
        "rifle.rightFlat": RIGHT_FLAT_HOLD,
        "rifle.leftFlat": LEFT_FLAT_HOLD,
        "rifle.vertical": RIFLE_VERTICAL,
        "rifle.rightShoulder": RIGHT_SHOULDER,
    },
    moves: {
        "rifle.toss": TOSS,
        "rifle.dropSpin": DROP_SPIN,
        "rifle.leftSpin": LEFT_SPIN,
        "rifle.doubleTime": DOUBLE_TIME,
        "rifle.leftDoubleTime": LEFT_DOUBLE_TIME,
    },
    defaultPosition: "rifle.rightFlat",
};
