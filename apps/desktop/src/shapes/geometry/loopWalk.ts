import {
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
 * move. Everything here is pure, in field units.
 */

/** The most laps a walk goes round (D7): a walk is at most this many loops' worth of spots */
export const MAX_WALK_LAPS = 8;

/** Legs shorter than this, in field units, are two spots on one place: no piece of the path */
const NO_LENGTH = 1e-9;

const tuple = (p: XY): [number, number] => [p.x, p.y];

/** How many spots the loop passes through: its legs that arrive on one */
export const loopSpots = (loop: KindLoop): number =>
    loop.legs.filter((l) => l.slot !== undefined).length;

/** The slot `spots` spots on from `slot` round a loop of `n` spots, either way round */
export const walkEndSlot = (n: number, slot: number, spots: number): number =>
    (((slot + spots) % n) + n) % n;

/** Whether `spots` is a walk round a loop of `n` spots: whole, not 0, at most `MAX_WALK_LAPS` laps */
export const isWalkCount = (n: number, spots: number): boolean =>
    Number.isInteger(spots) &&
    spots !== 0 &&
    Math.abs(spots) <= MAX_WALK_LAPS * n;

/** Where slot `slot` stands on the loop, or null when the loop has no such spot */
export function loopSpot(loop: KindLoop, slot: number): XY | null {
    if (slot === 0) return loop.start;
    return loop.legs.find((l) => l.slot === slot)?.at ?? null;
}

/** One leg of a walk, as walked: from, to, and its bend that way */
interface WalkedLeg {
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

/**
 * The exact path of a walk `spots` spots round `loop` from slot `slot`, over a move `ticks` ticks
 * long (whole, at least 1): from the spot, along the loop's straight legs (one points shape for a
 * run of them) and arcs, to the spot it ends on, at an even pace (two keys). Null when there is no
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
    for (const leg of legs) {
        const chord = Math.hypot(leg.to.x - leg.from.x, leg.to.y - leg.from.y);
        if (chord < NO_LENGTH) continue;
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
