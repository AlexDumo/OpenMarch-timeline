import type { Slot, XY } from "../types";
import { ellipsePoint, makePath, type Segment } from "./path";
import { cross, dot, polar, sub } from "./vec";

/**
 * A kind's loop (bean council D3): its closed outline as a walk round it, from slot 0's spot through
 * every other spot in slot order and back, as corners joined by straight legs and circular arcs.
 * It is the form a walk round the shape is written in (exact paths, ADR 0018), so it is never
 * sampled for drawing: a circle's legs are its true arcs. A leg that runs along an ellipse or a
 * smooth curve is the nearest arcs instead, which keeps it within a hair of the curve. Everything
 * here is pure, in field units.
 */

/**
 * One leg of a loop, as a route's inner points carry them (core `RoutePoint`, `types.ts`): where
 * it arrives, and its bend
 */
export interface LoopLeg {
    readonly at: XY;
    /**
     * The leg is R-8's arc with this signed sagitta over chord, `0 < |bulge| <= 1/2` (positive
     * bowing toward the left of the way it goes, on the field's axes, as core's `arcPoint` reads
     * it); absent for a straight leg
     */
    readonly bulge?: number;
    /** The spot it arrives on, when it ends on one: its slot */
    readonly slot?: number;
}

/** A shape's loop: from `start`, slot 0's spot, along `legs`, the last arriving back on it */
export interface KindLoop {
    readonly start: XY;
    readonly legs: readonly LoopLeg[];
}

/** The largest bulge a leg can have: a half circle */
const MAX_BULGE = 1 / 2;

/** Pieces shorter than this, in field units, are a spot on a corner: no leg */
const NO_LENGTH = 1e-9;

/**
 * How finely an ellipse is followed to begin with: an arc for at most this much of it, in radians
 * of its angle. Each is split again until it's within {@link FIT_TOLERANCE}.
 */
const ELLIPSE_PIECE = Math.PI / 24;

/** How many arcs a smooth curve's whole segment is followed in to begin with, split as an ellipse's */
const CUBIC_PIECES = 24;

/**
 * How far an arc following an ellipse or a smooth curve may stray from it, in field units: a
 * thousandth of a unit. A field unit is two inches (`FieldProperties.PIXELS_PER_INCH`), so that's
 * under a hundredth of any step of a fifth of an inch or more: about 1/11000 of an 8-to-5 step.
 */
export const FIT_TOLERANCE = 1e-3;

/** How many times an arc is halved at most to come within {@link FIT_TOLERANCE} */
const MAX_SPLITS = 12;

/** Where along an arc's stretch it's measured against the curve, as shares of the stretch */
const MEASURED = [1 / 8, 1 / 4, 3 / 8, 5 / 8, 3 / 4, 7 / 8];

const xyOf = ({ x, y }: XY): XY => ({ x, y });

/**
 * The bulge of a circular arc turning through `sweep` radians, signed as the shape geometry's arcs
 * are (positive turning toward +y, `path.ts`): tan(sweep / 4) / 2, its sign the other way round,
 * as R-8 measures it from the chord
 */
export const arcBulge = (sweep: number): number => -Math.tan(sweep / 4) / 2;

/**
 * The bulge of the circular arc from `a` through `m` to `b`: the inscribed angle at `m` gives the
 * arc's turn. Zero when the three are in line.
 */
export function bulgeThrough(a: XY, m: XY, b: XY): number {
    const chord = sub(b, a);
    const c = Math.hypot(chord.x, chord.y);
    if (c < NO_LENGTH) return 0;
    const side = cross(chord, sub(m, a));
    if (Math.abs(side) <= 1e-12 * c * c) return 0;
    const ma = sub(a, m);
    const mb = sub(b, m);
    const atM = Math.atan2(Math.abs(cross(ma, mb)), dot(ma, mb));
    const k = Math.tan((Math.PI - atM) / 2) / 2;
    return Math.sign(side) * Math.min(MAX_BULGE, k);
}

/**
 * How far `p` is from the arc from `a` through `m` to `b`: from its circle, or from the chord when
 * the three are in line
 */
function offArc(a: XY, m: XY, b: XY, p: XY): number {
    const ab = sub(b, a);
    const am = sub(m, a);
    const d = 2 * cross(ab, am);
    const c2 = dot(ab, ab);
    if (Math.abs(d) <= 1e-12 * c2) {
        const c = Math.sqrt(c2);
        return c < NO_LENGTH
            ? Math.hypot(p.x - a.x, p.y - a.y)
            : Math.abs(cross(ab, sub(p, a))) / c;
    }
    // The circle's center, from `a`
    const m2 = dot(am, am);
    const ux = (am.y * c2 - ab.y * m2) / d;
    const uy = (ab.x * m2 - am.x * c2) / d;
    const r = Math.hypot(ux, uy);
    return Math.abs(Math.hypot(p.x - a.x - ux, p.y - a.y - uy) - r);
}

/**
 * The arcs following the curve `point` from `s0` (at `from`) to `s1` (at `to`): one through its
 * middle, halved until each is within {@link FIT_TOLERANCE} of it everywhere it's measured
 */
function fitted(
    point: (s: number) => XY,
    s0: number,
    s1: number,
    from: XY,
    to: XY,
    splits = 0,
): { at: XY; bulge: number }[] {
    const sm = (s0 + s1) / 2;
    const m = point(sm);
    const bulge = bulgeThrough(from, m, to);
    const off =
        Math.abs(bulge) >= MAX_BULGE
            ? Infinity
            : Math.max(
                  ...MEASURED.map((f) =>
                      offArc(from, m, to, point(s0 + (s1 - s0) * f)),
                  ),
              );
    if (off <= FIT_TOLERANCE || splits >= MAX_SPLITS)
        return [{ at: to, bulge }];
    return [
        ...fitted(point, s0, sm, from, m, splits + 1),
        ...fitted(point, sm, s1, m, to, splits + 1),
    ];
}

/** A leg to `at`, its bulge left out when it's straight */
const leg = (at: XY, bulge: number, slot?: number): LoopLeg => ({
    at: xyOf(at),
    ...(bulge !== 0
        ? { bulge: Math.max(-MAX_BULGE, Math.min(MAX_BULGE, bulge)) }
        : {}),
    ...(slot !== undefined ? { slot } : {}),
});

/** A loop of straight legs from spot to spot in slot order: a polygon whose corners all hold one */
export function polygonLoop(spots: readonly XY[]): KindLoop | null {
    if (spots.length < 3) return null;
    return {
        start: xyOf(spots[0]!),
        legs: spots.map((_, i) => {
            const slot = (i + 1) % spots.length;
            return leg(spots[slot]!, 0, slot);
        }),
    };
}

/**
 * A loop of arcs from spot to spot in slot order, all on one circle, each turning `sweep` radians
 * (signed as the shape geometry's arcs are): a circle filled in Outline. Exact, never chords.
 */
export function circleLoop(
    spots: readonly XY[],
    sweep: number,
): KindLoop | null {
    if (spots.length < 2) return null;
    const bulge = arcBulge(sweep);
    return {
        start: xyOf(spots[0]!),
        legs: spots.map((_, i) => {
            const slot = (i + 1) % spots.length;
            return leg(spots[slot]!, bulge, slot);
        }),
    };
}

/** Where a segment ends */
function segmentEnd(segment: Segment): XY {
    switch (segment.type) {
        case "line":
        case "cubic":
            return segment.b;
        case "arc":
            return polar(
                segment.center,
                segment.r,
                segment.start + segment.sweep,
            );
        case "ellipse":
            return ellipsePoint(segment, segment.start + segment.sweep);
    }
}

/**
 * The legs along `segment` from `from` (`a` along it) to `to` (`b` along it), `point` giving the
 * place `s` along the whole path: straight, its own arcs (split where one turns more than a half
 * circle), or arcs along an ellipse or a curve, each within {@link FIT_TOLERANCE} of it
 */
function piece(
    segment: Segment,
    length: number,
    a: number,
    b: number,
    from: XY,
    to: XY,
    point: (s: number) => XY,
    slot: number | undefined,
): LoopLeg[] {
    if (segment.type === "line") return [leg(to, 0, slot)];
    const share = length > 0 ? (b - a) / length : 0;
    const parts =
        segment.type === "arc"
            ? Math.max(
                  1,
                  Math.ceil(Math.abs(segment.sweep * share) / Math.PI - 1e-9),
              )
            : segment.type === "ellipse"
              ? Math.max(
                    1,
                    Math.ceil(Math.abs(segment.sweep * share) / ELLIPSE_PIECE),
                )
              : Math.max(1, Math.ceil(CUBIC_PIECES * share));
    const arcs: { at: XY; bulge: number }[] = [];
    let start = from;
    for (let k = 1; k <= parts; k++) {
        const s0 = a + ((b - a) * (k - 1)) / parts;
        const s1 = a + ((b - a) * k) / parts;
        const end = k === parts ? to : point(s1);
        if (segment.type === "arc")
            arcs.push({
                at: end,
                bulge: arcBulge((segment.sweep * (s1 - s0)) / length),
            });
        else arcs.push(...fitted(point, s0, s1, start, end));
        start = end;
    }
    return arcs.map((arc, i) =>
        leg(arc.at, arc.bulge, i === arcs.length - 1 ? slot : undefined),
    );
}

/** Where a walk round a path is cut: at a spot (its slot), or where a segment ends (its index) */
interface Cut {
    /** How far past slot 0's spot, along the path */
    readonly at: number;
    readonly slot?: number;
    readonly corner?: number;
}

/** `s` as a place along a closed path `total` long: from 0 up to `total` */
const wrapped = (s: number, total: number): number =>
    ((s % total) + total) % total;

/**
 * Where the walk from slot 0's spot (`s0` along the path) round the path is cut, in order: every
 * spot past it (`past`), every place one segment meets the next, and slot 0's spot again at the
 * end. A spot comes before a corner at the same place, so the leg arriving there names it.
 */
function cutsRound(
    past: readonly number[],
    starts: readonly number[],
    s0: number,
    total: number,
): Cut[] {
    const cuts: Cut[] = past.slice(1).map((at, i) => ({ at, slot: i + 1 }));
    starts.forEach((s, j) => {
        const at = wrapped(s - s0, total);
        if (at > NO_LENGTH && at < total - NO_LENGTH)
            cuts.push({ at, corner: (j + starts.length - 1) % starts.length });
    });
    cuts.push({ at: total, slot: 0 });
    const order = (c: Cut) => (c.slot === undefined ? past.length : c.slot);
    return cuts.sort((p, q) => p.at - q.at || order(p) - order(q));
}

/**
 * Each spot's place past slot 0's going round `path` once, or null when they aren't in slot order
 * that way. A spot's `s` (its distance along the path) places it when given.
 */
function placesRound(
    path: ReturnType<typeof makePath>,
    spots: readonly Slot[],
): { s0: number; past: number[] } | null {
    const total = path.length;
    const along = (spot: Slot) =>
        wrapped(Number.isFinite(spot.s) ? spot.s! : path.project(spot), total);
    const s0 = along(spots[0]!);
    const past = spots.map((spot, i) => {
        if (i === 0) return 0;
        const d = along(spot) - s0;
        return d < -NO_LENGTH ? d + total : Math.max(0, d);
    });
    for (let i = 1; i < past.length; i++)
        if (past[i]! < past[i - 1]! - NO_LENGTH || past[i]! > total - NO_LENGTH)
            return null;
    return { s0, past };
}

/**
 * The open line along the path `segments` (each starting where the last ended) through `spots`,
 * which stand on it in slot order from its start (bean council P10, onto a shape): from slot 0's
 * spot to the last slot's, as a loop's legs are, its corners kept, its arcs exact and its ellipses
 * and smooth curves followed by the nearest arcs. It doesn't close: its last leg arrives on the
 * last slot's spot. Null when there are fewer than two spots or they aren't in slot order along it.
 */
export function pathLine(
    segments: readonly Segment[],
    spots: readonly Slot[],
): KindLoop | null {
    if (segments.length === 0 || spots.length < 2) return null;
    const path = makePath(segments, false);
    if (!(path.length > NO_LENGTH)) return null;
    const along = spots.map((spot) =>
        Number.isFinite(spot.s) ? spot.s! : path.project(spot),
    );
    for (let i = 1; i < along.length; i++)
        if (along[i]! < along[i - 1]! - NO_LENGTH) return null;
    const lengths = segments.map((g) => makePath([g]).length);
    const starts = lengths.map((_, j) =>
        lengths.slice(0, j).reduce((sum, l) => sum + l, 0),
    );
    const first = along[0]!;
    const last = along.at(-1)!;
    const cuts: Cut[] = along.slice(1).map((at, i) => ({ at, slot: i + 1 }));
    starts.forEach((s, j) => {
        if (j > 0 && s > first + NO_LENGTH && s < last - NO_LENGTH)
            cuts.push({ at: s, corner: j - 1 });
    });
    // A spot comes before a corner at the same place, so the leg arriving there names it
    const order = (c: Cut) => (c.slot === undefined ? spots.length : c.slot);
    cuts.sort((p, q) => p.at - q.at || order(p) - order(q));
    const legs: LoopLeg[] = [];
    let from: XY = spots[0]!;
    let u = first;
    for (const cut of cuts) {
        const to =
            cut.slot !== undefined
                ? spots[cut.slot]!
                : segmentEnd(segments[cut.corner!]!);
        if (cut.at - u > NO_LENGTH) {
            // The segment this stretch runs along: the one its middle is on
            const middle = (u + cut.at) / 2;
            let j = segments.length - 1;
            while (j > 0 && starts[j]! > middle) j--;
            const a = starts[j]!;
            legs.push(
                ...piece(
                    segments[j]!,
                    lengths[j]!,
                    u - a,
                    cut.at - a,
                    from,
                    to,
                    (s) => path.at(a + s),
                    cut.slot,
                ),
            );
            u = cut.at;
        } else if (cut.slot === undefined) continue;
        else if (legs.length > 0 && legs.at(-1)!.slot === undefined)
            // A spot on the corner the last leg arrived at: that leg ends on it
            legs[legs.length - 1] = {
                ...legs.at(-1)!,
                at: xyOf(to),
                slot: cut.slot,
            };
        // Two spots on one place: a leg with no length keeps every spot on the line
        else legs.push(leg(to, 0, cut.slot));
        from = to;
    }
    return { start: xyOf(spots[0]!), legs };
}

/**
 * The loop round the closed path `segments` (each starting where the last ended, the last ending
 * where the first starts) through `spots`, which stand on it in slot order going the path's way
 * round. Null when they don't.
 */
export function pathLoop(
    segments: readonly Segment[],
    spots: readonly Slot[],
): KindLoop | null {
    if (segments.length === 0 || spots.length === 0) return null;
    const path = makePath(segments, true);
    const total = path.length;
    if (!(total > NO_LENGTH)) return null;
    const places = placesRound(path, spots);
    if (!places) return null;
    const { s0, past } = places;
    const lengths = segments.map((g) => makePath([g]).length);
    const starts = lengths.map((_, j) =>
        lengths.slice(0, j).reduce((sum, l) => sum + l, 0),
    );
    const legs: LoopLeg[] = [];
    let from: XY = spots[0]!;
    let u = 0;
    for (const cut of cutsRound(past, starts, s0, total)) {
        const to =
            cut.slot !== undefined
                ? spots[cut.slot]!
                : segmentEnd(segments[cut.corner!]!);
        if (cut.at - u > NO_LENGTH) {
            // The segment this stretch runs along: the one its middle is on
            const middle = wrapped(s0 + (u + cut.at) / 2, total);
            let j = segments.length - 1;
            while (j > 0 && starts[j]! > middle) j--;
            const a = starts[j]!;
            const offset = middle - a - (cut.at - u) / 2;
            legs.push(
                ...piece(
                    segments[j]!,
                    lengths[j]!,
                    offset,
                    offset + (cut.at - u),
                    from,
                    to,
                    (s) => path.at(a + s),
                    cut.slot,
                ),
            );
            u = cut.at;
        } else if (cut.slot === undefined) continue;
        else if (legs.length > 0 && legs.at(-1)!.slot === undefined)
            // A spot on the corner the last leg arrived at: that leg ends on it
            legs[legs.length - 1] = {
                ...legs.at(-1)!,
                at: xyOf(to),
                slot: cut.slot,
            };
        // Two spots on one place: a leg with no length keeps every spot in the walk
        else legs.push(leg(to, 0, cut.slot));
        from = to;
    }
    return { start: xyOf(spots[0]!), legs };
}
