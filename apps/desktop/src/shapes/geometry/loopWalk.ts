import {
    arcCircle,
    checkExactPath,
    type ExactPath,
    type ExactShape,
} from "@openmarch/core";
import type { XY } from "../types";
import type { KindLoop, LoopLeg } from "./loop";

/**
 * A walk round a shape (bean council D3, #1208): each member goes `spots` spots round the shape's
 * loop (`loop.ts`) from the spot it starts on, in slot order for a positive count and against it
 * for a negative one, a whole loop's worth of spots for every lap. It is written as an exact path
 * (ADR 0018): the loop's own corners and arcs, never sampled, walked at an even pace over the
 * move. Spots it passes on the way are no corners of it: legs running on round one circle are one
 * arc (up to a half turn, the most an arc holds), and legs running on along one straight line are
 * one line, so a lap of a circle is two arcs however many spots it has. Everything here is pure,
 * in field units.
 */

/** The most laps a walk goes round (D7): a walk is at most this many loops' worth of spots */
export const MAX_WALK_LAPS = 8;

/** Legs shorter than this, in field units, are two spots on one place: no piece of the path */
const NO_LENGTH = 1e-9;

const tuple = (p: XY): [number, number] => [p.x, p.y];

/**
 * Each loop's spots, read once per loop (a loop is never changed once laid out): how many its legs
 * arrive on, and where the first leg arriving on each slot arrives. A walk upkeep asks a loop of
 * hundreds of spots which spot each member stands on, so a read per leg each time adds up.
 */
const spotsRead = new WeakMap<
    KindLoop,
    { readonly count: number; readonly bySlot: ReadonlyMap<number, XY> }
>();

function spotsOf(loop: KindLoop) {
    let read = spotsRead.get(loop);
    if (!read) {
        let count = 0;
        const bySlot = new Map<number, XY>();
        for (const l of loop.legs) {
            if (l.slot === undefined) continue;
            count++;
            if (!bySlot.has(l.slot)) bySlot.set(l.slot, l.at);
        }
        read = { count, bySlot };
        spotsRead.set(loop, read);
    }
    return read;
}

/** How many spots the loop passes through: its legs that arrive on one */
export const loopSpots = (loop: KindLoop): number => spotsOf(loop).count;

/** The slot `spots` spots on from `slot` round a loop of `n` spots, either way round */
export const walkEndSlot = (n: number, slot: number, spots: number): number =>
    (((slot + spots) % n) + n) % n;

/** Whether `spots` is a walk round a loop of `n` spots: whole, not 0, at most `MAX_WALK_LAPS` laps */
export const isWalkCount = (n: number, spots: number): boolean =>
    Number.isInteger(spots) &&
    spots !== 0 &&
    Math.abs(spots) <= MAX_WALK_LAPS * n;

/**
 * A walk of `spots` spots round a loop of `from` spots, kept as the same fraction of the loop on
 * one of `to` (the shape where it starts got more or fewer spots): rounded, never none, and at
 * most `MAX_WALK_LAPS` laps. One lap stays one lap; 3 of 12 is 3 of 13; 8 laps of 12 is 88 of 11.
 */
export function scaledSpots(spots: number, from: number, to: number): number {
    if (from === to || !(from > 0) || !(to > 0)) return spots;
    const scaled = Math.min(
        Math.round((Math.abs(spots) * to) / from),
        MAX_WALK_LAPS * to,
    );
    return Math.sign(spots) * Math.max(1, scaled);
}

/** Where slot `slot` stands on the loop, or null when the loop has no such spot */
export function loopSpot(loop: KindLoop, slot: number): XY | null {
    if (slot === 0) return loop.start;
    return spotsOf(loop).bySlot.get(slot) ?? null;
}

/** One leg of a walk, as walked: from, to, and its bend that way */
export interface WalkedLeg {
    readonly from: XY;
    readonly to: XY;
    readonly bulge: number;
}

/**
 * The legs of a walk `spots` spots round `loop` from `slot`: forward through the legs after the
 * one arriving on it, or back through the one arriving on it and those before, each walked the
 * other way with its bend the other way. Null when the loop has no spot `slot`.
 */
function walkedLegs(
    loop: KindLoop,
    slot: number,
    spots: number,
): WalkedLeg[] | null {
    const legs = loop.legs;
    const L = legs.length;
    // The leg arriving on the spot; slot 0's is the last, which closes the loop
    const arriving =
        slot === 0 ? L - 1 : legs.findIndex((l) => l.slot === slot);
    if (arriving < 0 || L === 0) return null;
    const before = (i: number): LoopLeg => legs[(i - 1 + L) % L]!;
    const out: WalkedLeg[] = [];
    let passed = 0;
    if (spots > 0) {
        for (let i = (arriving + 1) % L; passed < spots; i = (i + 1) % L) {
            const leg = legs[i]!;
            out.push({ from: before(i).at, to: leg.at, bulge: leg.bulge ?? 0 });
            if (leg.slot !== undefined) passed++;
        }
    } else {
        for (let i = arriving; passed < -spots; i = (i - 1 + L) % L) {
            const leg = legs[i]!;
            const back = before(i);
            out.push({ from: leg.at, to: back.at, bulge: -(leg.bulge ?? 0) });
            if (back.slot !== undefined) passed++;
        }
    }
    return out;
}

/** How far apart two arcs' centres and radii may be, as a share of the radius, to be one circle */
const SAME_CIRCLE = 1e-9;

/** How far off its line a spot passed on a straight run may be, as a share of the run: none */
const SAME_LINE = 1e-12;

/**
 * Legs walked on without a turn, joined: arcs on round one circle the same way (up to a half
 * turn, `ExactArc`'s most), straight legs on along one line. Corners, and arcs of other circles
 * (an ellipse's or a curve's fitted arcs), stay apart. The walk is the same, in fewer pieces.
 */
export function joinLegs(legs: readonly WalkedLeg[]): WalkedLeg[] {
    const out: WalkedLeg[] = [];
    for (const leg of legs) {
        const last = out.at(-1);
        if (last && leg.bulge !== 0 && last.bulge !== 0) {
            const was = arcCircle(tuple(last.from), tuple(last.to), last.bulge);
            const now = arcCircle(tuple(leg.from), tuple(leg.to), leg.bulge);
            const sweep = was && now ? was.sweep + now.sweep : 0;
            if (
                was &&
                now &&
                Math.sign(was.sweep) === Math.sign(now.sweep) &&
                Math.abs(was.radius - now.radius) <= SAME_CIRCLE * was.radius &&
                Math.hypot(
                    was.center[0] - now.center[0],
                    was.center[1] - now.center[1],
                ) <=
                    SAME_CIRCLE * was.radius &&
                Math.abs(sweep) <= Math.PI * (1 + SAME_CIRCLE)
            ) {
                const bend = Math.min(Math.tan(Math.abs(sweep) / 4) / 2, 1 / 2);
                out[out.length - 1] = {
                    from: last.from,
                    to: leg.to,
                    bulge: Math.sign(last.bulge) * bend,
                };
                continue;
            }
        }
        if (last && leg.bulge === 0 && last.bulge === 0) {
            const ax = last.to.x - last.from.x;
            const ay = last.to.y - last.from.y;
            const bx = leg.to.x - leg.from.x;
            const by = leg.to.y - leg.from.y;
            const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by);
            if (
                ax * bx + ay * by > 0 &&
                Math.abs(ax * by - ay * bx) <= SAME_LINE * lengths
            ) {
                out[out.length - 1] = { from: last.from, to: leg.to, bulge: 0 };
                continue;
            }
        }
        out.push(leg);
    }
    return out;
}

/**
 * The exact path of a walk `spots` spots round `loop` from slot `slot`, over a move `ticks` ticks
 * long (whole, at least 1): from the spot, along the loop's straight legs (one points shape for a
 * run of them) and arcs, joined where the walk doesn't turn (`joinLegs`), to the spot it ends on,
 * at an even pace (two keys). Null when there is no
 * such walk: `spots` 0 or more than `MAX_WALK_LAPS` laps, no spot `slot`, or a loop whose spots
 * all stand on one place, so the walk goes nowhere.
 */
export function loopWalkPath(
    loop: KindLoop,
    slot: number,
    spots: number,
    ticks: number,
): ExactPath | null {
    const n = loopSpots(loop);
    if (n === 0 || !isWalkCount(n, spots)) return null;
    if (!Number.isInteger(ticks) || ticks < 1) return null;
    const start = loopSpot(loop, slot);
    const legs = walkedLegs(loop, slot, spots);
    if (!start || !legs) return null;
    const shapes: ExactShape[] = [];
    let pieces = 0;
    const walked = joinLegs(
        legs.filter(
            (leg) =>
                Math.hypot(leg.to.x - leg.from.x, leg.to.y - leg.from.y) >=
                NO_LENGTH,
        ),
    );
    for (const leg of walked) {
        const to = tuple(leg.to);
        if (leg.bulge !== 0) shapes.push({ kind: "arc", to, bend: leg.bulge });
        else {
            const last = shapes.at(-1);
            if (last?.kind === "points") last.points.push(to);
            else shapes.push({ kind: "points", points: [to] });
        }
        pieces++;
    }
    if (pieces === 0) return null;
    const path: ExactPath = {
        v: 1,
        from: tuple(start),
        shapes,
        keys: [
            { tick: 0, u: 0 },
            { tick: ticks, u: pieces },
        ],
    };
    return checkExactPath(path).length === 0 ? path : null;
}
