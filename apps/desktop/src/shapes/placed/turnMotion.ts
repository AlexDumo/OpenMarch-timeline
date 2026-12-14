import {
    arcPoint,
    frameMotion,
    type FrameMotion,
    type RouteFrame,
    type SpanInfo,
} from "@openmarch/core";
import { withDrawnTurn } from "../frame/drawnTurn";
import type { AnyToolKind } from "../tool/toolKind";
import type { ShapeContext, XY } from "../types";
import type { KindLoop } from "../geometry/loop";
import { placedOf } from "./placedBox";
import { turnFrameBetween, type TurnMark } from "./turnPairs";

/**
 * **Seeing a turning shape** (#355, bean council P9), the pure half: where the shape stands part
 * way through a move between two of its marks that turns, and the walks its riders take, worked
 * out in memory with core's `push` and `pull` (R-21), as the resolver plays them. Nothing here
 * reads or writes the show.
 *
 * A rider walks `push(p, lerp(A, pull(B), p))` (`geom.ts` `walkedPoint`): the straight walk from
 * its start spot `A` to where its end spot `B` sits in the start pose, carried along by the turn.
 * The shape at progress `p` is the same thing for the whole form: the start mark's shape blended
 * toward the end mark's pulled into the start pose, then pushed. Its spots are the riders'
 * positions, so its outline runs where they stand.
 */

/** How close two counts must be to be one */
const SAME_COUNT = 1e-9;

/** How near two rotations must come to be one (radians) */
const SAME_ROTATION = 1e-6;

/** The longest piece of turn one segment of a drawn walk covers (radians): 7.5° */
const SEGMENT_TURN = Math.PI / 24;

/** The fewest and most segments a drawn walk has */
const MIN_SEGMENTS = 4;
const MAX_SEGMENTS = 96;

/** Params keys that are about how the shape is edited, not where its spots are */
const EDIT_ONLY_KEYS = new Set(["drawnTurn", "pivot"]);

/** Where a rider that walks from `A` to `B` in `motion`'s frame stands at progress `p` (R-21) */
export function riderAt(motion: FrameMotion, A: XY, B: XY, p: number): XY {
    if (p <= 0) return A;
    if (p >= 1) return B;
    const [bx, by] = motion.pull([B.x, B.y]);
    const [x, y] = motion.push(p, [A.x + (bx - A.x) * p, A.y + (by - A.y) * p]);
    return { x, y };
}

/**
 * A rider's whole walk from `A` to `B` in `motion`'s frame as a line to draw: its ends exactly,
 * and points between at most {@link SEGMENT_TURN} of turn apart
 */
export function riderLine(motion: FrameMotion, A: XY, B: XY): XY[] {
    return walkLine((p) => riderAt(motion, A, B, p), motion.frame.turn);
}

/**
 * A walk that turns by `turn` (radians) as a line to draw, from where `at` puts it at progress 0
 * to 1: its ends, and points between at most {@link SEGMENT_TURN} of turn apart
 */
export function walkLine(at: (p: number) => XY, turn: number): XY[] {
    const n = Math.min(
        MAX_SEGMENTS,
        Math.max(MIN_SEGMENTS, Math.ceil(Math.abs(turn) / SEGMENT_TURN)),
    );
    const line: XY[] = [];
    for (let i = 0; i <= n; i++) line.push(at(i / n));
    return line;
}

/** A turning shape part way through its move */
export interface ShapeBetween {
    readonly kind: AnyToolKind;
    /**
     * The shape as it stands in the start pose at progress `p`: the start mark's, blended toward
     * the end mark's pulled into the start pose. {@link ShapeBetween.place} carries it to where it is.
     */
    readonly params: unknown;
    readonly spots: number;
    /** How far through the move, 0 to 1 */
    readonly p: number;
    /** The move's frame; null for a walk round the shape, which stands still (bean council D3) */
    readonly frame: RouteFrame | null;
    /** Carries a point of {@link ShapeBetween.params}'s shape to where it is at `p`: `push(p, ·)` */
    place(x: XY): XY;
}

/**
 * The shape between marks `a` and `b` (the next mark of the same shape) at progress `p` of the
 * move between them, or null when the pair doesn't turn (`turnFrameBetween`) or a mark can't be
 * read. A pure turn (the end mark is the start mark turned and moved) gives the start mark's shape
 * carried by the turn; one that also grows or bends blends toward the end mark as the riders do.
 */
export function shapeBetween(
    a: TurnMark,
    b: TurnMark,
    p: number,
    frame: RouteFrame | null = turnFrameBetween(a, b),
): ShapeBetween | null {
    const pa = placedOf(a);
    const pb = placedOf(b);
    if (!frame || !pa || !pb || pa.kind !== pb.kind) return null;
    const { kind } = pa;
    const motion = frameMotion(frame);
    const pulled = pulledInto(kind, pa, pb, frame, motion);
    const params =
        (pulled &&
            lerpParams(
                withDrawnTurn(pa.params, undefined),
                withDrawnTurn(pulled, undefined),
                p,
            )) ??
        pa.params;
    return {
        kind,
        params,
        spots: pa.spots,
        p,
        frame,
        place: (x) => {
            const [px, py] = motion.push(p, [x.x, x.y]);
            return { x: px, y: py };
        },
    };
}

/**
 * The shape of `mark` standing still at progress `p` of a walk round it (bean council D3: a walk
 * goes round the shape as it stands where it starts), or null when the mark can't be read
 */
export function shapeStanding(mark: TurnMark, p: number): ShapeBetween | null {
    const placed = placedOf(mark);
    if (!placed) return null;
    return {
        kind: placed.kind,
        params: placed.params,
        spots: placed.spots,
        p,
        frame: null,
        place: (x) => x,
    };
}

/**
 * The end mark's shape `pb` pulled into the start pose (`pull`, the inverse of the turn's whole
 * motion), facing as the start mark `pa` does; null when the frame stretches unevenly, which no
 * shape's own frame can say
 */
function pulledInto(
    kind: AnyToolKind,
    pa: { params: unknown; spots: number },
    pb: { params: unknown; spots: number },
    frame: RouteFrame,
    motion: FrameMotion,
): unknown {
    const [kx, ky] = frame.scale ?? [1, 1];
    if (kx !== ky) return null;
    const fa = kind.frameOf(pa.params, pa.spots);
    const fb = kind.frameOf(pb.params, pb.spots);
    const [cx, cy] = motion.pull([fb.center.x, fb.center.y]);
    const rotation = fb.rotation - frame.turn;
    const off = rotation - fa.rotation;
    const wrapped = off - 2 * Math.PI * Math.round(off / (2 * Math.PI));
    return kind.withFrame(pb.params, pb.spots, {
        ...fb,
        center: { x: cx, y: cy },
        // The same numbers as the start mark's when it's the same way round, so they blend as one
        rotation:
            Math.abs(wrapped) < SAME_ROTATION ? fa.rotation : fa.rotation + off,
        halfWidth: fb.halfWidth / kx,
        halfDepth: fb.halfDepth / kx,
    });
}

/**
 * `a` blended `p` of the way to `b`: every number between the two, everything else as `a` has it.
 * Null when they aren't laid out alike (another key, a longer list, another word), which a
 * blend can't follow. The pivot and turn as drawn are `a`'s: they say how the shape is edited.
 */
export function lerpParams(a: unknown, b: unknown, p: number): unknown {
    const out = lerpValue(a, b, p, true);
    return out === NO_BLEND ? null : out;
}

const NO_BLEND = Symbol("no blend");

function lerpValue(a: unknown, b: unknown, p: number, top: boolean): unknown {
    if (typeof a === "number" && typeof b === "number")
        return a === b ? a : a + (b - a) * p;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return NO_BLEND;
        const out: unknown[] = [];
        for (let i = 0; i < a.length; i++) {
            const v = lerpValue(a[i], b[i], p, false);
            if (v === NO_BLEND) return NO_BLEND;
            out.push(v);
        }
        return out;
    }
    if (a !== null && typeof a === "object") {
        if (b === null || typeof b !== "object" || Array.isArray(b))
            return NO_BLEND;
        const ao = a as Record<string, unknown>;
        const bo = b as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        // A key left out and one set to undefined are the same (a kind's frame may write either)
        for (const key of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
            const v =
                top && EDIT_ONLY_KEYS.has(key)
                    ? ao[key]
                    : lerpValue(ao[key], bo[key], p, false);
            if (v === NO_BLEND) return NO_BLEND;
            if (v !== undefined) out[key] = v;
        }
        return out;
    }
    return a === b ? a : NO_BLEND;
}

/** The spots of `between` where they stand at its progress, by slot */
export function spotsBetween(between: ShapeBetween, ctx: ShapeContext): XY[] {
    return between.kind.shape
        .generate(between.params, between.spots, ctx)
        .map((s) => between.place({ x: s.x, y: s.y }));
}

/**
 * The counts a member walks between two marks of its shape, at counts `from` and `to`: its moves
 * there as one unbroken run of founding moves (holds before or after are fine), as a rider rides
 * them (`riderRun`), or null when it doesn't walk them so: no move, a hold between two, a join or
 * resume, or a move past either mark
 */
export function moveRun(
    spans: readonly SpanInfo[],
    from: number,
    to: number,
): { start: number; end: number } | null {
    const moving = spans
        .filter(
            (s) =>
                s.kind !== "hold" &&
                s.start < to - SAME_COUNT &&
                s.end > from + SAME_COUNT,
        )
        .sort((x, y) => x.start - y.start);
    if (moving.length === 0) return null;
    let end = moving[0]!.start;
    for (const s of moving) {
        if (
            s.kind !== "founding" ||
            s.start < from - SAME_COUNT ||
            s.end > to + SAME_COUNT ||
            Math.abs(s.start - end) > SAME_COUNT
        )
            return null;
        end = s.end;
    }
    const start = moving[0]!.start;
    return end > start ? { start, end } : null;
}

/** How far through a run from `start` to `end` count `beat` is, 0 to 1 (R-5: linear in counts) */
export const runProgress = (
    run: { start: number; end: number },
    beat: number,
): number =>
    Math.min(1, Math.max(0, (beat - run.start) / (run.end - run.start)));

/** How far apart, in radians round an arc, the points of a walk round a shape are drawn */
const DRAWN_ARC_STEP = Math.PI / 24;

/**
 * Each leg of `loop` as a walk round it is drawn: the points after the leg's start up to where it
 * arrives (exactly), round an arc every `DRAWN_ARC_STEP` (core `arcPoint`). Worked out once for a
 * loop, for every walk round it.
 */
export function loopLegLines(loop: KindLoop): XY[][] {
    const L = loop.legs.length;
    return loop.legs.map((leg, i) => {
        const from = i === 0 ? loop.start : loop.legs[i - 1]!.at;
        const k = leg.bulge ?? 0;
        if (k === 0 || L === 0) return [leg.at];
        const sweep = 4 * Math.atan(2 * Math.abs(k));
        const steps = Math.min(
            48,
            Math.max(2, Math.ceil(sweep / DRAWN_ARC_STEP)),
        );
        const points: XY[] = [];
        for (let j = 1; j < steps; j++) {
            const [x, y] = arcPoint(
                [from.x, from.y],
                [leg.at.x, leg.at.y],
                k,
                j / steps,
            );
            points.push({ x, y });
        }
        points.push(leg.at);
        return points;
    });
}

/**
 * The points a walk `spots` spots round `loop` from slot `slot` passes between its ends, drawn
 * from `lines` (`loopLegLines`): forward through the legs after the one arriving on the spot, or
 * back through that one and those before (the walk `loopWalkPath` writes). One of more than a lap
 * draws a lap and then the rest, as the line only goes round the same way again. Null when the
 * loop has no spot `slot`.
 */
export function loopWalkVia(
    loop: KindLoop,
    lines: readonly (readonly XY[])[],
    slot: number,
    spots: number,
): XY[] | null {
    const legs = loop.legs;
    const L = legs.length;
    const arriving =
        slot === 0 ? L - 1 : legs.findIndex((l) => l.slot === slot);
    if (arriving < 0 || L === 0) return null;
    const n = legs.filter((l) => l.slot !== undefined).length;
    const all = Math.abs(spots);
    const drawn = all <= n ? all : n + (all % n);
    const via: XY[] = [];
    let passed = 0;
    if (spots > 0)
        for (let i = (arriving + 1) % L; passed < drawn; i = (i + 1) % L) {
            via.push(...lines[i]!);
            if (legs[i]!.slot !== undefined) passed++;
        }
    else
        for (let i = arriving; passed < drawn; i = (i - 1 + L) % L) {
            const back = legs[(i - 1 + L) % L]!;
            const line = lines[i]!;
            for (let j = line.length - 2; j >= 0; j--) via.push(line[j]!);
            via.push(i === 0 ? loop.start : back.at);
            if (back.slot !== undefined) passed++;
        }
    via.pop();
    return via;
}
