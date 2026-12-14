import {
    exactPlayer,
    frameMotion,
    MAX_FRAME_SCALE,
    MAX_FRAME_TURN,
    type ExactPath,
    type ExactShape,
    type RouteFrame,
    type XY as FieldXY,
} from "@openmarch/core";
import { pivotPoint } from "../frame/frame";
import { pivotOf } from "../frame/pivot";
import { shapeTurn } from "../frame/gestures";
import { drawnTurnOf, turnBetween } from "../frame/drawnTurn";
import type { KindLoop } from "../geometry/loop";
import { loopSpot, loopSpots } from "../geometry/loopWalk";
import { layoutOf } from "./layoutOf";
import { placedOf } from "./placedBox";
import { NO_TURN, type TurnMark } from "./turnPairs";

/**
 * **The bean** (#1174, bean council P8), the pure half: a walk round a shape whose own mark where
 * the walk ends differs from the one it walks round where it starts (turned, moved, made bigger or
 * smaller, a circle stretched into an oval) rides a frame (R-21) from the one to the other. The
 * walk stays the static exact path round the start mark's loop (D3); the resolver carries it,
 * `push(p, walk(A, pull(B), p))`, so each member lands on its end spot exactly. The database half
 * writes it (`db-functions/shapeWalkUpkeep.ts`).
 *
 * - **The frame** is the one change of pose that takes the start mark's spots onto the end mark's,
 *   slot by slot: worked out from the two loops' spots (a turn, a stretch along an axis, a drift),
 *   so a turned, moved, resized or stretched form lands exactly. Where the loops have different
 *   spot counts (a member added or taken out at one of them) it's read from the two marks' frames
 *   instead (`ToolKind.frameOf`): their turn, their sizes along the start mark's own axes and
 *   their centers.
 * - **The turn** is the end mark's turn as drawn when it agrees, else the shortest way
 *   (`turnBetween`), as a turning shape's is (#355).
 * - **The pivot** is the end mark's, placed in the start mark's frame (the center by default, and
 *   always in Basic): it goes straight to where the change takes it. A pivot that stays put gives
 *   `at` and `to` as the same numbers.
 * - **Another form** (another kind, another layout, a flip, a form with no loop, or a change past
 *   what a frame can hold) can't be carried: the walk unlinks and its members walk straight
 *   (`walkFrameBetween` says `anotherForm`). No change at all is no frame.
 *
 * A walk cut in two (Split at a count inside it) is one walk in parts: each part rides its share of
 * the frame (`framePart`, cut exactly by core's `splitFrame`), and the part from `u0` on walks its
 * stretch of the static walk carried into the pose at `u0` (`carryPath`), so the parts replay the
 * whole. Everything here is pure, in field units.
 */

/** What the move between a walk's start mark and its end mark does to the walk */
export type WalkFrame =
    /** The walk rides `frame` */
    | { readonly frame: RouteFrame }
    /** No change of pose: the walk is static */
    | { readonly frame: null }
    /** The end mark is another form: the walk unlinks and its members walk straight */
    | { readonly anotherForm: true };

/** Pivots closer than this (field units) are one pivot: the frame's `at` and `to` the same numbers */
const SAME_PIVOT = 1e-6;

/** A stretch closer to 1 than this, or two stretches closer to each other, are none, or one */
const SAME_SCALE = 1e-9;

/** Below this share of the spots' spread, spots stand in one line and only a turn and scale fit */
const IN_LINE = 1e-12;

/** A 2×2 matrix, row by row: `[m00, m01, m10, m11]` */
type Mat = readonly [number, number, number, number];

/** A change of pose: `y = q + M·(x − p)` */
interface PoseChange {
    readonly M: Mat;
    readonly p: FieldXY;
    readonly q: FieldXY;
}

const xy = (p: { x: number; y: number }): FieldXY => [p.x, p.y];

/** The spots of `loop` in slot order, or null when one is missing */
function spotsOf(loop: KindLoop): FieldXY[] | null {
    const out: FieldXY[] = [];
    for (let slot = 0; slot < loopSpots(loop); slot++) {
        const at = loopSpot(loop, slot);
        if (!at) return null;
        out.push(xy(at));
    }
    return out;
}

/**
 * The change of pose taking `from` onto `to` (the same count, in order) at least squares: a
 * general one, or for spots in one line (or two spots) a turn and scale alone. Null for no spots.
 */
function fitChange(
    from: readonly FieldXY[],
    to: readonly FieldXY[],
): PoseChange | null {
    const n = from.length;
    if (n === 0 || n !== to.length) return null;
    const mean = (pts: readonly FieldXY[]): FieldXY => [
        pts.reduce((s, q) => s + q[0], 0) / n,
        pts.reduce((s, q) => s + q[1], 0) / n,
    ];
    const p = mean(from);
    const q = mean(to);
    let cxx = 0;
    let cxy = 0;
    let cyy = 0;
    let dxx = 0;
    let dxy = 0;
    let dyx = 0;
    let dyy = 0;
    for (let i = 0; i < n; i++) {
        const ax = from[i]![0] - p[0];
        const ay = from[i]![1] - p[1];
        const bx = to[i]![0] - q[0];
        const by = to[i]![1] - q[1];
        cxx += ax * ax;
        cxy += ax * ay;
        cyy += ay * ay;
        dxx += bx * ax;
        dxy += bx * ay;
        dyx += by * ax;
        dyy += by * ay;
    }
    const spread = cxx + cyy;
    if (!(spread > 0)) return null;
    const det = cxx * cyy - cxy * cxy;
    if (det > IN_LINE * spread * spread) {
        // M = D · C⁻¹
        const i00 = cyy / det;
        const i01 = -cxy / det;
        const i11 = cxx / det;
        return {
            M: [
                dxx * i00 + dxy * i01,
                dxx * i01 + dxy * i11,
                dyx * i00 + dyy * i01,
                dyx * i01 + dyy * i11,
            ],
            p,
            q,
        };
    }
    // In one line: the turn and scale that fit best
    const a = (dxx + dyy) / spread;
    const b = (dyx - dxy) / spread;
    return { M: [a, -b, b, a], p, q };
}

/** The change of pose between two shape frames: their turn, sizes along `fa`'s axes and centers */
function frameChange(
    fa: {
        center: { x: number; y: number };
        halfWidth: number;
        halfDepth: number;
    },
    fb: {
        center: { x: number; y: number };
        halfWidth: number;
        halfDepth: number;
    },
    turn: number,
    axis: number,
): PoseChange {
    const ratio = (b: number, a: number) => (a > 1e-9 && b > 1e-9 ? b / a : 1);
    const kx = ratio(fb.halfWidth, fa.halfWidth);
    const ky = ratio(fb.halfDepth, fa.halfDepth);
    // R(turn) · R(axis) · diag(kx, ky) · R(−axis)
    const ca = Math.cos(axis);
    const sa = Math.sin(axis);
    const s00 = kx * ca * ca + ky * sa * sa;
    const s01 = (kx - ky) * ca * sa;
    const s11 = kx * sa * sa + ky * ca * ca;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    return {
        M: [
            c * s00 - s * s01,
            c * s01 - s * s11,
            s * s00 + c * s01,
            s * s01 + c * s11,
        ],
        p: xy(fa.center),
        q: xy(fb.center),
    };
}

/**
 * The frame of a change of pose (`M = R(turn) · S`, S symmetric: its polar form), about `at`,
 * with the turn's whole turns from `hint`. `anotherForm` for a mirror or a change past what a
 * frame holds; `frame: null` for none.
 */
function frameOfChange(
    change: PoseChange,
    at: FieldXY,
    hint: number | undefined,
): WalkFrame {
    const [m00, m01, m10, m11] = change.M;
    if (!(m00 * m11 - m01 * m10 > 0)) return { anotherForm: true };
    const theta = Math.atan2(m10 - m01, m00 + m11);
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    // S = R(−θ) · M
    const s00 = c * m00 + s * m10;
    const s01 = (c * m01 + s * m11 + (-s * m00 + c * m10)) / 2;
    const s11 = -s * m01 + c * m11;
    const mid = (s00 + s11) / 2;
    const half = Math.hypot((s00 - s11) / 2, s01);
    const kx = mid + half;
    const ky = mid - half;
    if (!(ky > 0)) return { anotherForm: true };
    const uniform = half <= SAME_SCALE * mid;
    const stretch: Pick<RouteFrame, "scale" | "axis"> = uniform
        ? Math.abs(mid - 1) < SAME_SCALE
            ? {}
            : { scale: [mid, mid] }
        : {
              scale: [kx, ky],
              axis: Math.atan2(2 * s01, s00 - s11) / 2,
          };
    const k = stretch.scale;
    if (
        k &&
        (Math.max(k[0], k[1]) > MAX_FRAME_SCALE ||
            Math.min(k[0], k[1]) < 1 / MAX_FRAME_SCALE)
    )
        return { anotherForm: true };
    const drawn = turnBetween(0, theta, hint);
    const turn =
        Math.abs(drawn) < NO_TURN
            ? 0
            : Math.max(-MAX_FRAME_TURN, Math.min(MAX_FRAME_TURN, drawn));
    const dx = at[0] - change.p[0];
    const dy = at[1] - change.p[1];
    const moved: FieldXY = [
        change.q[0] + m00 * dx + m01 * dy,
        change.q[1] + m10 * dx + m11 * dy,
    ];
    const to: FieldXY =
        Math.hypot(moved[0] - at[0], moved[1] - at[1]) < SAME_PIVOT
            ? [at[0], at[1]]
            : moved;
    if (turn === 0 && !k && to[0] === at[0] && to[1] === at[1])
        return { frame: null };
    return {
        frame: { at: [at[0], at[1]], to, turn, ...stretch },
    };
}

/**
 * Mark `mark` laid out by its own numbers: the spots it stores, however many members it lists. The
 * walk's own end mark can list two members on one spot (one left the shape where the walk starts,
 * and the walkers' spots were numbered again), and that's no change of pose.
 */
function laidOut(mark: TurnMark): ReturnType<typeof placedOf> {
    const own = placedOf({ ...mark, members: [] });
    return own && own.spots > 0 ? own : placedOf(mark);
}

/**
 * What the move from a walk's start mark `start` to the shape's own mark `end` where it ends does
 * to the walk (see the module comment): the frame it rides, none, or another form.
 */
export function walkFrameBetween(start: TurnMark, end: TurnMark): WalkFrame {
    const pa = laidOut(start);
    const pb = laidOut(end);
    if (!pa || !pb || pa.kind !== pb.kind) return { anotherForm: true };
    const kind = pa.kind;
    const fa = kind.frameOf(pa.params, pa.spots);
    const fb = kind.frameOf(pb.params, pb.spots);
    if (fa.flipX !== fb.flipX || fa.flipY !== fb.flipY)
        return { anotherForm: true };
    if (
        layoutOf(kind, pa.params, pa.spots) !==
        layoutOf(kind, pb.params, pb.spots)
    )
        return { anotherForm: true };
    const la = kind.loop?.(pa.params, pa.spots) ?? null;
    const lb = kind.loop?.(pb.params, pb.spots) ?? null;
    if (!la || !lb) return { anotherForm: true };
    const from = spotsOf(la);
    const to = spotsOf(lb);
    if (!from || !to) return { anotherForm: true };
    const change =
        (from.length === to.length ? fitChange(from, to) : null) ??
        frameChange(
            fa,
            fb,
            shapeTurn(kind, pb.params, pb.spots) -
                shapeTurn(kind, pa.params, pa.spots),
            fa.rotation,
        );
    const at = xy(pivotPoint(fa, pivotOf(pb.params)));
    return frameOfChange(change, at, drawnTurnOf(end.params));
}

// ---------------------------------------------------------------------------
// A walk's stretch carried into a later pose (a part of a walk cut in two)
// ---------------------------------------------------------------------------

/** How long a piece of a carried path may be at most when it's followed by points, in field units */
const SAMPLE_LENGTH = 2;

/** The fewest and most points a carried path is followed by */
const MIN_SAMPLES = 8;
const MAX_SAMPLES = 1024;

/** Whether `frame`'s pose at every share is a turn, a drift and an even scale: no stretch */
const keepsShapes = (frame: RouteFrame): boolean =>
    !frame.scale || frame.scale[0] === frame.scale[1];

/**
 * `path` (a walk in the start pose of `frame`) carried into the pose at share `share` of its move:
 * `push(share, ·)` on every point. With no stretch that's exact: arcs stay arcs and the keys stay.
 * With a stretch an arc becomes part of an ellipse, so the path is followed by points at whole
 * ticks (a piece at most `SAMPLE_LENGTH` long) with a key at each, every corner kept. `path` itself
 * at share 0.
 */
export function carryPath(
    path: ExactPath,
    frame: RouteFrame,
    share: number,
): ExactPath {
    if (!(share > 0)) return path;
    const motion = frameMotion(frame);
    const map = (x: FieldXY): FieldXY => motion.push(share, x);
    if (keepsShapes(frame))
        return {
            v: 1,
            from: map(path.from),
            shapes: path.shapes.map((s): ExactShape => {
                if (s.kind === "points")
                    return { kind: "points", points: s.points.map(map) };
                if (s.kind === "arc")
                    return { kind: "arc", to: map(s.to), bend: s.bend };
                return {
                    kind: "cubic",
                    c1: map(s.c1),
                    c2: map(s.c2),
                    to: map(s.to),
                };
            }),
            keys: path.keys.map((k) => ({ ...k })),
        };
    return sampledCarry(path, frame, share, map);
}

/** {@link carryPath} under a stretch: points at whole ticks, a key at each, corners kept */
function sampledCarry(
    path: ExactPath,
    frame: RouteFrame,
    share: number,
    map: (x: FieldXY) => FieldXY,
): ExactPath {
    const player = exactPlayer(path);
    const last = path.keys[path.keys.length - 1]!.tick;
    const [kx, ky] = frame.scale ?? [1, 1];
    const reach = Math.max(1 + (kx - 1) * share, 1 + (ky - 1) * share, 1);
    const samples = Math.min(
        last,
        MAX_SAMPLES,
        Math.max(
            MIN_SAMPLES,
            Math.ceil((player.length * reach) / SAMPLE_LENGTH),
        ),
    );
    // Each sample's place on the path, and each corner's (where one piece meets the next)
    const events: { u: number; tick: number | null }[] = [];
    for (let i = 1; i <= samples; i++) {
        const tick = Math.round((i * last) / samples);
        events.push({ u: player.placeAt(player.distanceAtTick(tick)), tick });
    }
    for (let k = 1; k < player.pieces.length; k++)
        events.push({ u: k, tick: null });
    events.sort((a, b) => a.u - b.u || (a.tick === null ? -1 : 1));
    const points: FieldXY[] = [];
    const keys = [{ tick: 0, u: 0 }];
    let place: FieldXY = map(path.from);
    for (const e of events) {
        const at = map(player.pointAtPlace(e.u));
        // Two events on one place (a sample on a corner) are one point
        if (Math.hypot(at[0] - place[0], at[1] - place[1]) > 1e-9) {
            points.push(at);
            place = at;
        }
        if (e.tick !== null && e.tick > keys[keys.length - 1]!.tick)
            keys.push({ tick: e.tick, u: points.length });
    }
    if (keys[keys.length - 1]!.tick !== last)
        keys.push({ tick: last, u: points.length });
    return {
        v: 1,
        from: map(path.from),
        shapes: [{ kind: "points", points }],
        keys,
    };
}
