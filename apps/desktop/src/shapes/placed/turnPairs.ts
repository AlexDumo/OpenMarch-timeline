import {
    frameMotion,
    MAX_FRAME_TURN,
    splitFrame,
    type RouteFrame,
    type SpanInfo,
    type XY as FieldXY,
} from "@openmarch/core";
import { pivotPoint } from "../frame/frame";
import { pivotOf } from "../frame/pivot";
import { shapeTurn } from "../frame/gestures";
import { drawnTurnOf, shortestTurn, turnBetween } from "../frame/drawnTurn";
import type { XY } from "../types";
import { layoutOf } from "./layoutOf";
import { placedOf } from "./placedBox";

/**
 * **Turning shapes** (#355, bean council D1 and D5), the pure half: when the move between two marks
 * of one shape turns, the frame it turns in, and who rides it. The database half lays the riders'
 * routes (`db-functions/shapeTurnUpkeep.ts`).
 *
 * - **A pair blends** when it is two consecutive marks of one shape with the same kind, the same
 *   layout (`layoutOf`), the same flips (a flip is another form: a frame never mirrors) and a turn
 *   that isn't zero. Scale and translate alone write nothing: a straight walk already keeps every
 *   marcher's place in the form.
 * - **The turn** is the later mark's turn as drawn when it agrees with the two marks' rotations,
 *   else the shortest way (`turnBetween`).
 * - **The pivot** is the later mark's, placed in each mark's frame: `at` in the earlier one, `to`
 *   in the later one. A pivot that stays put (a gate turn about a line's end) gives `at` and `to`
 *   as the same numbers, so the riders export as true arcs.
 * - **A member rides** when both marks list it at the same slot, and from the earlier mark to the
 *   later one it walks one unbroken run of founding moves (holds before or after are fine), each
 *   over its whole transition, none follow-the-leader. Each move of the run takes its share of the
 *   turn by counts (`framePart`). Everyone else walks straight.
 * - **A move with another lane** (a drawn path, Straight or Arc on one half of a cut, a group
 *   path) keeps it; the run's other moves still ride their parts.
 * - **A stop of its own** inside the run (D5, "no other lane") means it walks straight. Where one
 *   move of the run ends and the next starts, it must stand on the turn's walk, as a cut at a count
 *   or a page split leaves it. Between two moves with lanes of their own (a drawn path cut in two)
 *   it stays, since no ride starts or ends there. Otherwise, off the walk, the stop is its own when
 *   the edit wrote it (set there by hand). Next to a move with its own lane it stays, and the
 *   riding move rides its part from it. Between two rides that the edit didn't write (a cut's stop that a change to the marks left
 *   behind) it's carried onto the walk as the walk now runs, and the member rides on. Any other
 *   stop off the walk is its own.
 */

/** Below this a turn is no turn (radians), so float noise never writes a frame */
export const NO_TURN = 1e-9;

/** Pivots closer than this (field units) are one pivot: the frame's `at` and `to` are the same numbers */
const SAME_PIVOT = 1e-6;

/** How close two counts must be to be one */
const SAME_COUNT = 1e-9;

/** How near the turn's walk a stop inside it must stand to be on it (field units) */
const ON_WALK = 1e-6;

/** A mark as the planner reads it */
export interface TurnMark {
    readonly id: number;
    readonly beat: number;
    readonly shapeKey: number;
    readonly kind: string;
    readonly kindVersion: number;
    readonly params: unknown;
    readonly members: readonly {
        readonly marcherId: number;
        readonly slot: number;
    }[];
}

const fieldXY = (p: XY): FieldXY => [p.x, p.y];

/** How far a mark's shape is turned, as its editor reads it; null when no kind draws it */
export function markTurn(mark: TurnMark): number | null {
    const placed = placedOf(mark);
    return placed ? shapeTurn(placed.kind, placed.params, placed.spots) : null;
}

/**
 * The frame the move from mark `a` to the next mark `b` of the same shape turns in (see the module
 * comment), or null when the pair doesn't blend
 */
export function turnFrameBetween(a: TurnMark, b: TurnMark): RouteFrame | null {
    const pa = placedOf(a);
    const pb = placedOf(b);
    if (!pa || !pb || pa.kind !== pb.kind) return null;
    const kind = pa.kind;
    const fa = kind.frameOf(pa.params, pa.spots);
    const fb = kind.frameOf(pb.params, pb.spots);
    if (fa.flipX !== fb.flipX || fa.flipY !== fb.flipY) return null;
    if (
        layoutOf(kind, pa.params, pa.spots) !==
        layoutOf(kind, pb.params, pb.spots)
    )
        return null;
    // A turn as drawn may sit a hair past two whole turns (it's kept within a millionth of a
    // radian); a frame may not (E-R1), so it stops at two
    const turn = Math.max(
        -MAX_FRAME_TURN,
        Math.min(
            MAX_FRAME_TURN,
            turnBetween(
                shapeTurn(kind, pa.params, pa.spots),
                shapeTurn(kind, pb.params, pb.spots),
                drawnTurnOf(b.params),
            ),
        ),
    );
    if (!(Math.abs(turn) >= NO_TURN)) return null;
    const pivot = pivotOf(pb.params);
    const at = fieldXY(pivotPoint(fa, pivot));
    const moved = fieldXY(pivotPoint(fb, pivot));
    const to: FieldXY =
        Math.hypot(moved[0] - at[0], moved[1] - at[1]) < SAME_PIVOT
            ? [at[0], at[1]]
            : moved;
    return { at, to, turn };
}

/**
 * The part of `frame` from share `u0` to share `u1` of its move (0 <= u0 < u1 <= 1), cut exactly
 * by core's `splitFrame`, so the parts of a run of moves replay the whole
 */
export function framePart(
    frame: RouteFrame,
    u0: number,
    u1: number,
): RouteFrame {
    const start = u0 <= SAME_COUNT ? 0 : u0;
    const end = u1 >= 1 - SAME_COUNT ? 1 : u1;
    let part = frame;
    if (start > 0) part = splitFrame(part, start)[1];
    if (end < 1) part = splitFrame(part, (end - start) / (1 - start))[0];
    return part === frame
        ? {
              at: [frame.at[0], frame.at[1]],
              to: [frame.to[0], frame.to[1]],
              turn: frame.turn,
              ...(frame.scale
                  ? { scale: [frame.scale[0], frame.scale[1]] }
                  : {}),
              ...(frame.axis === undefined ? {} : { axis: frame.axis }),
          }
        : part;
}

/** A move of a rider's run, with its part of the turn */
export interface RiderPart {
    readonly marcherId: number;
    readonly assignmentId: number;
    readonly transitionId: number;
    readonly slot: number;
    /** The move's counts */
    readonly start: number;
    readonly end: number;
    readonly frame: RouteFrame;
    /** Where it walks from and to: its spots as they stand once any carried stop has moved */
    readonly from: FieldXY;
    readonly to: FieldXY;
    /**
     * Where its end spot goes: a stop between two of the shape's rides that the edit didn't write,
     * carried onto the turn's walk as it now runs. Absent when the stop stays where it is.
     */
    readonly stop?: FieldXY;
}

/** What the planner reads of a transition */
export interface TurnTransition {
    readonly start: number;
    readonly end: number;
    readonly followsLeader: boolean;
}

/**
 * The moves member `marcherId` rides from count `from` to count `to` (see the module comment), each
 * with its part of `frame`, or null when it walks straight. `spans` are its spans as the resolver
 * plays them (R-2, R-3); `blocked` says whether a move's slot has a lane that isn't this pair's,
 * `linked` whether it is already this pair's ride, `wrote` whether the edit wrote the move's end
 * spot, and `at` where the member stands at a count.
 */
// One walk over the spans, rule by rule
// eslint-disable-next-line max-lines-per-function
export function riderRun({
    marcherId,
    from,
    to,
    frame,
    spans,
    transition,
    blocked,
    at,
    linked = () => false,
    wrote = () => false,
}: {
    marcherId: number;
    from: number;
    to: number;
    frame: RouteFrame;
    spans: readonly SpanInfo[];
    transition: (id: number) => TurnTransition | undefined;
    blocked: (transitionId: number, slot: number) => boolean;
    at: (beat: number) => FieldXY;
    linked?: (transitionId: number, slot: number) => boolean;
    wrote?: (transitionId: number, slot: number) => boolean;
}): RiderPart[] | null {
    const moving = spans
        .filter(
            (s) =>
                s.kind !== "hold" &&
                s.start < to - SAME_COUNT &&
                s.end > from + SAME_COUNT,
        )
        .sort((a, b) => a.start - b.start);
    if (moving.length === 0) return null;
    const run: RunMove[] = [];
    for (const span of moving) {
        if (
            span.kind !== "founding" ||
            span.transitionId === null ||
            span.slot === null ||
            span.assignmentId === null ||
            span.assignmentEnd === null ||
            span.start < from - SAME_COUNT ||
            span.end > to + SAME_COUNT ||
            // Cut short by a higher layer: it doesn't arrive where its row ends
            Math.abs(span.assignmentEnd - span.end) > SAME_COUNT
        )
            return null;
        const t = transition(span.transitionId);
        if (
            !t ||
            t.followsLeader ||
            Math.abs(t.start - span.start) > SAME_COUNT ||
            Math.abs(t.end - span.end) > SAME_COUNT
        )
            return null;
        const last = run.at(-1);
        // One unbroken run: no hold between two of its moves
        if (last && Math.abs(last.span.end - span.start) > SAME_COUNT)
            return null;
        run.push({
            span,
            transitionId: span.transitionId,
            slot: span.slot,
            assignmentId: span.assignmentId,
            // A move with another lane keeps it; the run's other moves still ride
            blocked: blocked(span.transitionId, span.slot),
        });
    }
    if (run.every((move) => move.blocked)) return null;
    const s = run[0]!.span.start;
    const e = run.at(-1)!.span.end;
    const length = e - s;
    if (!(length > 0)) return null;
    const stops = stopsOf(run, frame, s, length, at, linked, wrote);
    if (!stops) return null;
    const parts: RiderPart[] = [];
    run.forEach(({ span, transitionId, slot, assignmentId, blocked }, i) => {
        if (blocked) return;
        const end = stops[i + 1]!;
        parts.push({
            marcherId,
            assignmentId,
            transitionId,
            slot,
            start: span.start,
            end: span.end,
            frame: framePart(
                frame,
                (span.start - s) / length,
                (span.end - s) / length,
            ),
            from: stops[i]!.at,
            to: end.at,
            ...(end.carried ? { stop: end.at } : {}),
        });
    });
    return parts;
}

/** A move of a run, as `riderRun` reads it */
interface RunMove {
    readonly span: SpanInfo;
    readonly transitionId: number;
    readonly slot: number;
    readonly assignmentId: number;
    readonly blocked: boolean;
}

/**
 * Where the member stands at each end of each move of `run` (from count `s`, `length` counts long), or
 * null when a stop between two of them is its own (see the module comment). A stop on the turn's
 * walk stays. A stop off it that the edit wrote is its own. One next to a move with its own lane
 * stays, and the riding move rides from it. One between two of the pair's rides that the edit
 * didn't write (a cut's, a page split's, left behind by a change to the marks) is carried onto the
 * walk. Any other is its own.
 */
function stopsOf(
    run: readonly RunMove[],
    frame: RouteFrame,
    s: number,
    length: number,
    at: (beat: number) => FieldXY,
    linked: (transitionId: number, slot: number) => boolean,
    wrote: (transitionId: number, slot: number) => boolean,
): { at: FieldXY; carried: boolean }[] | null {
    const A = at(s);
    const out = [{ at: A, carried: false }];
    const motion = frameMotion(frame);
    const end = motion.pull(at(s + length));
    for (let i = 0; i + 1 < run.length; i++) {
        const here = run[i]!;
        const next = run[i + 1]!;
        const u = (here.span.end - s) / length;
        const on = motion.push(u, [
            A[0] + (end[0] - A[0]) * u,
            A[1] + (end[1] - A[1]) * u,
        ]);
        const stop = at(here.span.end);
        if (Math.hypot(on[0] - stop[0], on[1] - stop[1]) <= ON_WALK) {
            out.push({ at: stop, carried: false });
            continue;
        }
        // Between two moves with lanes of their own (a drawn path cut in two): no ride starts or
        // ends there, so it stays, whoever wrote it
        if (here.blocked && next.blocked) {
            out.push({ at: stop, carried: false });
            continue;
        }
        // Set there by hand in this edit: its own
        if (wrote(here.transitionId, here.slot)) return null;
        // Next to a move with its own lane (a drawn path, Straight on one half of a cut): the
        // stop is that move's end, and stays; the riding move rides its part from it
        if (here.blocked || next.blocked) {
            out.push({ at: stop, carried: false });
            continue;
        }
        const carried =
            linked(here.transitionId, here.slot) &&
            linked(next.transitionId, next.slot);
        if (!carried) return null;
        out.push({ at: on, carried: true });
    }
    out.push({ at: at(s + length), carried: false });
    return out;
}

/** The members both marks list at the same slot: the candidates to ride (D5) */
export function sameSlotMembers(a: TurnMark, b: TurnMark): number[] {
    const slotIn = new Map(a.members.map((m) => [m.marcherId, m.slot]));
    return b.members
        .filter((m) => slotIn.get(m.marcherId) === m.slot)
        .map((m) => m.marcherId);
}

/**
 * D5, a mark inserted between two: mark `mid`, new between `before` and `after` of one shape, keeps
 * the turn its own edit drew (none for a nudge, as on a held page before the turn), and `after`
 * keeps the rest of the turn between `before` and `after`, so the turn stays on the page that
 * turned. Returns the turns as drawn to save on `mid` and `after`, or null when the move between
 * `before` and `after` didn't turn.
 */
export function shareOfTurn(
    before: TurnMark,
    mid: TurnMark,
    after: TurnMark,
): { mid: number; after: number } | null {
    const r0 = markTurn(before);
    const r1 = markTurn(mid);
    const r2 = markTurn(after);
    if (r0 === null || r1 === null || r2 === null) return null;
    const whole = turnBetween(r0, r2, drawnTurnOf(after.params));
    if (!(Math.abs(whole) >= NO_TURN)) return null;
    const drawn = drawnTurnOf(mid.params);
    const own =
        drawn !== undefined && Math.abs(drawn) >= NO_TURN
            ? drawn
            : shortestTurn(r0, r1);
    return { mid: own, after: whole - own };
}

/** Whether two counts are one */
export const sameCount = (a: number, b: number): boolean =>
    Math.abs(a - b) <= SAME_COUNT;
