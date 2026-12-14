import { arcPoint } from "@openmarch/core";
import type { XY } from "../types";
import type { KindLoop } from "./loop";
import { loopSpot, loopSpots, MAX_WALK_LAPS, walkEndSlot } from "./loopWalk";

/**
 * The slide (bean council D7, #1208): the Follow tool on a placed loop shape. A marcher, or the
 * loop itself, is grabbed and dragged along the loop, and the whole membership slides with it,
 * snapped to spots; dragged on past a full loop, it goes round again, up to `MAX_WALK_LAPS` laps.
 * Here is what the drag reads off the loop: how far round it a point on the field is, measured in
 * spots (`LoopTrack`, `loopParamAt`, `loopParamNear`), and how far a drag has slid (`slideDragTo`).
 * Everything here is pure, in field units.
 */

/** How many pieces an arc leg is followed in, to measure and draw it */
const ARC_PIECES = 16;

/**
 * A loop as the slide measures it: points round it from slot 0's spot and back, each with how far
 * round the loop it is, in spots. Between two spots the count grows with the length walked, so a
 * box's corner counts for as far along as it is.
 */
export interface LoopTrack {
    /** The spots round the loop: a lap */
    readonly n: number;
    /** From slot 0's spot round to it again: the last is the first */
    readonly points: readonly XY[];
    /** How far round each point is, in spots: slot k's spot at k, back at slot 0's at `n` */
    readonly at: readonly number[];
}

/** The loop as `LoopTrack` measures it, or null when it passes no spot */
export function loopTrack(loop: KindLoop): LoopTrack | null {
    const n = loopSpots(loop);
    if (n === 0) return null;
    const points: XY[] = [{ x: loop.start.x, y: loop.start.y }];
    const at: number[] = [0];
    // The points since the last spot, and how far along the loop each is from it
    let span: { index: number; length: number }[] = [];
    let walked = 0;
    let spot = 0;
    let prev = loop.start;
    for (const leg of loop.legs) {
        const pieces = leg.bulge ? ARC_PIECES : 1;
        for (let i = 1; i <= pieces; i++) {
            const p =
                i === pieces
                    ? leg.at
                    : (([x, y]) => ({ x, y }))(
                          arcPoint(
                              [prev.x, prev.y],
                              [leg.at.x, leg.at.y],
                              leg.bulge!,
                              i / pieces,
                          ),
                      );
            const last = points.at(-1)!;
            walked += Math.hypot(p.x - last.x, p.y - last.y);
            points.push({ x: p.x, y: p.y });
            at.push(spot);
            span.push({ index: points.length - 1, length: walked });
        }
        prev = leg.at;
        if (leg.slot === undefined) continue;
        // A spot reached: the points since the last one are shared out by the length walked
        for (const { index, length } of span)
            at[index] = spot + (walked > 0 ? length / walked : 1);
        spot++;
        span = [];
        walked = 0;
    }
    return { n, points, at };
}

/** How far round `track` the point of it nearest `p` is (in spots, `[0, n)`), and how far off it `p` is */
export function loopParamAt(
    track: LoopTrack,
    p: XY,
): { readonly t: number; readonly off: number } {
    let best = { t: 0, off: Infinity };
    const { points, at, n } = track;
    for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        const s =
            len2 > 0
                ? Math.max(
                      0,
                      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2),
                  )
                : 0;
        const off = Math.hypot(a.x + dx * s - p.x, a.y + dy * s - p.y);
        if (off < best.off)
            best = { t: at[i]! + (at[i + 1]! - at[i]!) * s, off };
    }
    return { t: ((best.t % n) + n) % n, off: best.off };
}

/** How far either way, in spots, `loopParamNear` looks for the pointer along the loop */
const nearReach = (n: number): number => Math.min(n / 4, 2);

/**
 * How far round `track` the pointer at `p` is, followed along the loop from where it was (`near`,
 * in spots, unwrapped: laps counted): the nearest point of the loop within a little way of `near`,
 * so a loop that crosses itself (a figure 8) is followed through the crossing on the branch the
 * drag is on, never jumping to the other. When some other part of the loop is nearer the pointer
 * by more than a spot's length, the pointer has gone there, and it's taken there. `t` comes back
 * unwrapped, the way round nearest `near`.
 */
export function loopParamNear(
    track: LoopTrack,
    p: XY,
    near: number,
): { readonly t: number; readonly off: number } {
    const { points, at, n } = track;
    const reach = nearReach(n);
    let best = { t: near, off: Infinity };
    let length = 0;
    for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        length += Math.sqrt(len2);
        // This piece's stretch of the loop, the way round nearest `near`, within reach of it
        const span = at[i + 1]! - at[i]!;
        const from = nearestRound(at[i]!, near, n);
        const lo = Math.max(from, near - reach);
        const hi = Math.min(from + span, near + reach);
        if (lo > hi + 1e-12) continue;
        const sLo = span > 0 ? (lo - from) / span : 0;
        const sHi = span > 0 ? (hi - from) / span : 1;
        const onPiece =
            len2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
        const s = Math.max(sLo, Math.min(sHi, onPiece));
        const off = Math.hypot(a.x + dx * s - p.x, a.y + dy * s - p.y);
        if (off < best.off) best = { t: from + span * s, off };
    }
    const whole = loopParamAt(track, p);
    return whole.off + length / n < best.off
        ? { t: nearestRound(whole.t, near, n), off: whole.off }
        : best;
}

/** The point `t` spots round `track` (any number, laps wrapped) */
export function loopPointAt(track: LoopTrack, t: number): XY {
    const { points, at, n } = track;
    const u = ((t % n) + n) % n;
    for (let i = 0; i + 1 < points.length; i++) {
        const a = at[i]!;
        const b = at[i + 1]!;
        if (u > b && i + 2 < points.length) continue;
        const s = b > a ? Math.max(0, Math.min(1, (u - a) / (b - a))) : 0;
        const p = points[i]!;
        const q = points[i + 1]!;
        return { x: p.x + (q.x - p.x) * s, y: p.y + (q.y - p.y) * s };
    }
    return points[0]!;
}

/**
 * The ways along the loop from the point `t` spots round: forward (in slot order) and back, each a
 * unit vector, for the grab cue's chevrons. A way with no length there is left out.
 */
export function loopWaysAt(track: LoopTrack, t: number): XY[] {
    const at = loopPointAt(track, t);
    return [0.25, -0.25].flatMap((d) => {
        const p = loopPointAt(track, t + d);
        const len = Math.hypot(p.x - at.x, p.y - at.y);
        return len > 1e-9
            ? [{ x: (p.x - at.x) / len, y: (p.y - at.y) / len }]
            : [];
    });
}

/** `t` (in `[0, n)`) a whole number of laps round, to come nearest `near`: a drag going on round */
export const nearestRound = (t: number, near: number, n: number): number =>
    t + Math.round((near - t) / n) * n;

/** The most a slide goes round either way, in spots: `MAX_WALK_LAPS` laps */
export const maxSlide = (n: number): number => MAX_WALK_LAPS * n;

/**
 * A slide's drag: where on the loop it was grabbed (`t0`, in spots), the slide then (`from`), where
 * the pointer is along the loop (`at`, followed from the grab, unwrapped: past `t0 + n` on the
 * second lap), and how far round the drag counts (`last`): it goes as the pointer goes, but holds
 * at `maxSlide` either way, and comes back as soon as the pointer turns back
 */
export interface SlideDrag {
    readonly t0: number;
    readonly from: number;
    readonly at: number;
    readonly last: number;
}

/** The drag grabbed at `t` (in spots round the loop) with the slide at `from` */
export const slideGrab = (t: number, from: number): SlideDrag => ({
    t0: t,
    from,
    at: t,
    last: t,
});

/**
 * The drag followed to `t` (in spots round the loop, any lap: from `loopParamNear`, or in `[0, n)`):
 * the pointer taken the way round nearest where it was, the drag moved as far as it went, held
 * within `maxSlide` either way, and the slide it gives, snapped to the nearest spot
 */
export function slideDragTo(
    drag: SlideDrag,
    t: number,
    n: number,
): { readonly drag: SlideDrag; readonly spots: number } {
    const limit = maxSlide(n);
    const low = drag.t0 - drag.from - limit;
    const high = drag.t0 - drag.from + limit;
    const at = nearestRound(t, drag.at, n);
    const last = Math.max(low, Math.min(high, drag.last + (at - drag.at)));
    const spots = Math.max(
        -limit,
        Math.min(limit, drag.from + Math.round(last - drag.t0)),
    );
    return { drag: { ...drag, at, last }, spots: spots === 0 ? 0 : spots };
}

/** Where each member stands slid `spots` spots round from its start slot, in their order */
export function slidSpots(
    loop: KindLoop,
    starts: readonly number[],
    spots: number,
): XY[] {
    const n = loopSpots(loop);
    return starts.map((slot) => {
        const at = loopSpot(loop, walkEndSlot(n, slot, spots));
        return at ? { x: at.x, y: at.y } : { x: NaN, y: NaN };
    });
}

/** A slide as the bar and the pointer's note write it: below 0 with a minus sign, "−3" */
export const signedSpots = (spots: number): string =>
    spots < 0 ? `\u2212${-spots}` : `${spots}`;

/**
 * A typed slide, or null when it isn't one: a whole number of spots either way, held to `maxSlide`
 * as the drag is (0 puts everyone back on their own spots)
 */
export function typedSlide(text: string, n: number): number | null {
    const trimmed = text.trim().replace(/^−/, "-");
    if (!/^[-+]?\d+$/.test(trimmed)) return null;
    const most = maxSlide(n);
    const spots = Math.max(-most, Math.min(most, Number(trimmed)));
    return spots === 0 ? 0 : spots;
}
