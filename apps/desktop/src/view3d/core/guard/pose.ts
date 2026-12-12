/**
 * A pose mid-move: the piece's frame, where each hand reaches, and the
 * head. The sampler blends poses and turns the result into a `Hold`; the
 * elbows are solved last, from the blended wrists. Pure: no three.js.
 */
import {
    FOREARM,
    HEAD_UP,
    SHOULDER_L,
    SHOULDER_R,
    UPPER_ARM,
    add,
    dot,
    elbowFor,
    mul,
    sub,
    unit,
} from "../instruments/arm";
import type { ArmTargets, Hold } from "../instruments/holds";
import type { Vec3 } from "../instruments/mesh";
import {
    across,
    conj,
    cross,
    frameBetween,
    frameOf,
    instrumentOf,
    lerp,
    directionBetween,
    rotate,
    toBody,
    toFrame,
    type Frame,
} from "./frame";
import type { HandKey, MoveKey } from "./move";

/** From the wrist to the hand's middle, where it grips (as in `holds.ts`). */
export const PALM = 0.075;

export type Side = "right" | "left";
const SHOULDER: Record<Side, Vec3> = { right: SHOULDER_R, left: SHOULDER_L };
/** The elbow's default side: straight out to the hand's own side, and down. */
const OUT: Record<Side, Vec3> = { right: [-1, -0.5, 0], left: [1, -0.5, 0] };

type Head = Hold["head"];
/** The arm's targets that only the roll of its bones reads. */
type Roll = Omit<ArmTargets, "elbow" | "wrist" | "fingers">;
/** Where a hand reaches: an arm's targets before the elbow is solved. */
export interface Reach {
    wrist: Vec3;
    fingers: Vec3;
    /** The side the elbow bends to. */
    out: Vec3;
    roll: Roll;
}
export interface Pose {
    frame: Frame;
    right: Reach;
    left: Reach;
    head: Head;
    /** Whether each hand is holding the piece. */
    on: Record<Side, boolean>;
}
/** How far a reach's wrist is from its shoulder. */
export const reachLength = (r: Reach, side: Side): number =>
    Math.hypot(...sub(r.wrist, SHOULDER[side]));

/** A hold has a hand on the piece when its wrist is within a palm's length, and this much, of the piece's line. */
const HOLD_SLACK = 0.02;
/** Whether a hold's hand is on its piece: holds don't say, so the wrist's place does. */
function holdsPiece(arm: ArmTargets, frame: Frame): boolean {
    const [x, y] = toFrame(frame, arm.wrist);
    return Math.hypot(x, y) <= PALM + HOLD_SLACK;
}

function reachOfArm(arm: ArmTargets, side: Side): Reach {
    const { elbow, wrist, fingers, ...roll } = arm;
    // the elbow it has says which side it bends to
    return { wrist, fingers, out: sub(elbow, SHOULDER[side]), roll };
}
const armOfReach = (r: Reach, side: Side): ArmTargets => ({
    ...r.roll,
    elbow: elbowFor(SHOULDER[side], r.wrist, r.out),
    wrist: r.wrist,
    fingers: r.fingers,
});

export function poseOfHold(h: Hold): Pose {
    const frame = frameOf(h.instrument);
    return {
        frame,
        right: reachOfArm(h.right, "right"),
        left: reachOfArm(h.left, "left"),
        head: h.head,
        on: {
            right: holdsPiece(h.right, frame),
            left: holdsPiece(h.left, frame),
        },
    };
}
/** The pose as a hold of `like`'s family and state. */
export function holdOfPose(
    p: Pose,
    like: Pick<Hold, "family" | "state">,
): Hold {
    const h: Hold = {
        family: like.family,
        state: like.state,
        right: armOfReach(p.right, "right"),
        left: armOfReach(p.left, "left"),
        instrument: instrumentOf(p.frame),
    };
    if (p.head) h.head = p.head;
    return h;
}

/** The head `u` of the way from `a` to `b`; an absent head is `HEAD_UP`. */
export function mixHead(a: Head, b: Head, u: number): Head {
    if (!a && !b) return undefined;
    const [p, q]: NonNullable<Head>[] = [a ?? HEAD_UP, b ?? HEAD_UP];
    const mix = (x: number, y: number) => x + (y - x) * u;
    return {
        pitch: mix(p.pitch, q.pitch),
        roll: mix(p.roll, q.roll),
        yaw: mix(p.yaw ?? 0, q.yaw ?? 0),
    };
}
/**
 * How far a hand with its palm facing `palm` is turned about its fingers
 * from where the arm's bend plane leaves it, degrees
 * (`ArmTargets.handTurn`), from -180 to 180.
 */
function handTurnOf(
    side: Side,
    wrist: Vec3,
    fingers: Vec3,
    out: Vec3,
    palm: Vec3,
): number {
    const shoulder = SHOULDER[side];
    const elbow = elbowFor(shoulder, wrist, out);
    // where the thumb side is left by the bend plane, and where the palm puts it
    const rest = across(
        cross(sub(elbow, shoulder), sub(wrist, elbow)),
        fingers,
    );
    // the thumb lies along fingers × palm on the right hand, palm × fingers on the left
    const thumb =
        side === "right" ? cross(fingers, palm) : cross(palm, fingers);
    if (Math.hypot(...rest) < 1e-9 || Math.hypot(...thumb) < 1e-9) return 0;
    return (
        (Math.atan2(dot(cross(rest, thumb), fingers), dot(rest, thumb)) * 180) /
        Math.PI
    );
}
/**
 * The way the palm of an arm with a `handTurn` faces: what `handTurnOf`
 * was given, as nearly as a palm square to the fingers can be.
 */
export function palmOf(side: Side, arm: ArmTargets): Vec3 {
    const shoulder = SHOULDER[side];
    const rest = unit(
        across(
            cross(sub(arm.elbow, shoulder), sub(arm.wrist, arm.elbow)),
            arm.fingers,
        ),
    );
    const a = ((arm.handTurn ?? 0) * Math.PI) / 180;
    const thumb = add(
        mul(rest, Math.cos(a)),
        mul(cross(arm.fingers, rest), Math.sin(a)),
    );
    return side === "right"
        ? cross(thumb, arm.fingers)
        : cross(arm.fingers, thumb);
}
/**
 * A reach's hand turn (`ArmTargets.handTurn`): the one it has, or the one
 * that puts the hand where its `palm` or `halfTurn` does. Undefined for a
 * reach that says nothing of its roll.
 */
function turnOf(r: Reach, side: Side): number | undefined {
    const { handTurn, palm, halfTurn } = r.roll;
    if (handTurn !== undefined) return handTurn;
    if (palm) return handTurnOf(side, r.wrist, r.fingers, r.out, palm);
    return halfTurn ? 180 : undefined;
}
/** An arm's hand turn, however the arm says its roll (`turnOf`); undefined when it doesn't. */
export const turnOfArm = (side: Side, arm: ArmTargets): number | undefined =>
    turnOf(reachOfArm(arm, side), side);
/**
 * The roll `u` of the way from reach `a` to `b`. When either says how its
 * hand is rolled, by a turn or by a palm, both are taken as turns and the
 * turn goes steadily from the one to the other, from the first instant to
 * the last and never past half a turn from the bend plane, so no bone of
 * the arm jumps on the way. A hand that says nothing is where the bend
 * plane leaves it, 0. The result is a turn alone: `upperArm` and `stick`
 * mean nothing to a hand on a guard piece, and the guard registry's tests
 * refuse a position that sets them.
 */
function mixRoll(a: Reach, b: Reach, side: Side, u: number): Roll {
    const [from, to] = [turnOf(a, side), turnOf(b, side)];
    if (from === undefined && to === undefined)
        return u < 0.5 ? a.roll : b.roll;
    return { handTurn: (from ?? 0) + ((to ?? 0) - (from ?? 0)) * u };
}
/** Which hands hold the piece `u` of the way from one pose to another: at an end, that end's; between, a hand that holds it at both. */
function onBetween(a: Pose["on"], b: Pose["on"], u: number): Pose["on"] {
    if (u <= 0) return a;
    if (u >= 1) return b;
    return { right: a.right && b.right, left: a.left && b.left };
}
/** The reach `u` of the way from `a` to `b`, in body space. */
export const mixReach = (a: Reach, b: Reach, side: Side, u: number): Reach => ({
    wrist: lerp(a.wrist, b.wrist, u),
    fingers: directionBetween(a.fingers, b.fingers, u),
    out: lerp(a.out, b.out, u),
    roll: mixRoll(a, b, side, u),
});

/** The reach `u` of the way from `a` to `b`, each taken in its own piece frame and put back in `frame`. */
function carriedReach(
    [a, fa]: [Reach, Frame],
    [b, fb]: [Reach, Frame],
    frame: Frame,
    side: Side,
    u: number,
): Reach {
    const fingers = directionBetween(
        rotate(conj(fa.q), a.fingers),
        rotate(conj(fb.q), b.fingers),
        u,
    );
    return {
        wrist: toBody(
            frame,
            lerp(toFrame(fa, a.wrist), toFrame(fb, b.wrist), u),
        ),
        fingers: rotate(frame.q, fingers),
        out: lerp(a.out, b.out, u),
        roll: mixRoll(a, b, side, u),
    };
}
/**
 * The pose `u` of the way from `a` to `b` with the hands carried by the
 * piece: the frame goes the short way and each wrist keeps its place on
 * the piece, so a hand that holds it at both ends holds it all the way.
 * A hand that holds it at only one end is on its way to or from the piece.
 */
export function changePose(a: Pose, b: Pose, u: number): Pose {
    const frame = frameBetween(a.frame, b.frame, u);
    const hand = (side: Side) =>
        carriedReach([a[side], a.frame], [b[side], b.frame], frame, side, u);
    return {
        frame,
        right: hand("right"),
        left: hand("left"),
        head: mixHead(a.head, b.head, u),
        on: onBetween(a.on, b.on, u),
    };
}

const Z: Vec3 = [0, 0, 1];
/** Where a hand's middle is for a grip `on` meters up the piece and `lift` off its line toward its top. */
const gripPoint = (frame: Frame, on: number, lift = 0): Vec3 =>
    toBody(frame, [0, lift, on]);
/** A hand reaching across the piece from its own shoulder: the fingers square to the piece. */
function fingersAcross(side: Side, grip: Vec3, frame: Frame): Vec3 {
    const axis = rotate(frame.q, Z);
    const reach = across(sub(grip, SHOULDER[side]), axis);
    // the arm along the piece: reach across it going forward instead
    return Math.hypot(...reach) > 1e-6 ? unit(reach) : unit(across(Z, axis));
}
/** Where a key's hand reaches with the piece at `frame`. */
export function reachOfHand(hand: HandKey, frame: Frame, side: Side): Reach {
    const out = hand.out ?? OUT[side];
    if (!("on" in hand)) {
        const fingers = unit(hand.fingers);
        return {
            wrist: hand.wrist,
            fingers,
            out,
            roll: hand.palm
                ? {
                      handTurn: handTurnOf(
                          side,
                          hand.wrist,
                          fingers,
                          out,
                          hand.palm,
                      ),
                  }
                : {},
        };
    }
    const grip = gripPoint(frame, hand.on, hand.lift);
    const fingers = hand.fingers
        ? unit(hand.fingers)
        : fingersAcross(side, grip, frame);
    const wrist = sub(grip, mul(fingers, PALM));
    return {
        wrist,
        fingers,
        out,
        // as a turn of the hand, which blends without a jump where a palm can't
        roll: hand.palm
            ? { handTurn: handTurnOf(side, wrist, fingers, out, hand.palm) }
            : {},
    };
}
/**
 * How far short of the arm's full length a waiting arm reaches, meters. A
 * dead straight arm has no bend plane, so nothing says how its bones are
 * rolled; this much short, the elbow is about 3 degrees from straight and
 * bends where `out` says.
 */
const READY_SHORT = 0.0002;
const READY_REACH = UPPER_ARM + FOREARM - READY_SHORT;
/**
 * Where the arms wait while a piece is in the air (owner, 2026-12-11;
 * docs/3d/technique.md): the left arm straight up from the shoulder, the
 * right straight down by the outside of the right leg, each hand flat and
 * in line with its forearm (blade hands), the palms in toward the body.
 * Every toss waits like this unless its `air.ready` gives a hand of its
 * own. The elbows' little bend is out to the side, so the arm doesn't flip
 * on its way from or to a grip.
 */
export const READY_ARMS: Record<Side, HandKey> = {
    left: {
        wrist: add(SHOULDER_L, [0, READY_REACH, 0]),
        fingers: [0, 1, 0],
        out: [1, 0, 0],
        // toward the performer's right
        palm: [-1, 0, 0],
    },
    right: {
        wrist: add(SHOULDER_R, [0, -READY_REACH, 0]),
        fingers: [0, -1, 0],
        out: [-1, 0, 0],
        // toward the thigh
        palm: [1, 0, 0],
    },
};

/** A hand `u` of the way from key hand `a` to `b`, the piece at `frame`. */
function handBetween(
    a: HandKey,
    b: HandKey,
    frame: Frame,
    side: Side,
    u: number,
): Reach {
    const reach = mixReach(
        reachOfHand(a, frame, side),
        reachOfHand(b, frame, side),
        side,
        u,
    );
    if (!("on" in a && "on" in b)) return reach;
    // on the piece at both keys: the grip point slides along it and the hand stays on
    const grip = gripPoint(
        frame,
        a.on + (b.on - a.on) * u,
        (a.lift ?? 0) + ((b.lift ?? 0) - (a.lift ?? 0)) * u,
    );
    return { ...reach, wrist: sub(grip, mul(reach.fingers, PALM)) };
}

export const poseOfKey = (k: MoveKey): Pose => {
    const frame = frameOf(k.piece);
    return {
        frame,
        right: reachOfHand(k.right, frame, "right"),
        left: reachOfHand(k.left, frame, "left"),
        head: k.head,
        on: { right: "on" in k.right, left: "on" in k.left },
    };
};
/** The pose `u` of the way from key `a` to key `b`. */
function poseBetween(a: MoveKey, b: MoveKey, u: number): Pose {
    const frame = frameBetween(frameOf(a.piece), frameOf(b.piece), u);
    return {
        frame,
        right: handBetween(a.right, b.right, frame, "right", u),
        left: handBetween(a.left, b.left, frame, "left", u),
        head: mixHead(a.head, b.head, u),
        on: onBetween(
            { right: "on" in a.right, left: "on" in a.left },
            { right: "on" in b.right, left: "on" in b.left },
            u,
        ),
    };
}
/** The keys' pose at count `t`, at a steady rate from key to key; the first or last key outside them. */
export function trackPose(keys: readonly MoveKey[], t: number): Pose {
    const next = keys.findIndex((k) => k.at > t);
    if (next === 0) return poseOfKey(keys[0]);
    if (next < 0) return poseOfKey(keys[keys.length - 1]);
    const [a, b] = [keys[next - 1], keys[next]];
    return poseBetween(a, b, (t - a.at) / (b.at - a.at));
}

/** The balance point of a piece at `frame`, `balance` meters up its +Z. */
export const balancePoint = (frame: Frame, balance: number): Vec3 =>
    add(frame.o, mul(rotate(frame.q, Z), balance));
