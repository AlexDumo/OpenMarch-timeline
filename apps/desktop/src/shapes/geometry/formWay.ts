import type { XY } from "../types";
import type { KindLoop } from "./loop";
import { joinLegs, loopSpots, type WalkedLeg } from "./loopWalk";

/**
 * **Onto a shape** (bean council P10, #1208 K16 and K22), the pure half: the way a line rippling
 * into a placed shape walks it once it reaches it. The line enters on one of the shape's spots and
 * walks the shape's **own line** from there to the leader's spot, in trail order, so nobody
 * overtakes: a circle's true arcs, a box's corners, a curve's bends, never chords from spot to
 * spot. The line is the kind's (`ToolKind.loop` for a loop, `ToolKind.openLine` for an open line,
 * `loop.ts`), walked as a route's points carry it (R-14″): each point where a leg arrives, with the
 * leg's bulge. Everything here is pure, in field units.
 */

/** One point of the way along a shape: where a leg arrives, and the leg's bend (R-14″) */
export interface FormPoint {
    readonly at: [number, number];
    /** The arriving leg is R-8's arc with this signed sagitta over chord; absent when straight */
    readonly bulge?: number;
}

/** Legs shorter than this, in field units, are two spots on one place: no point of the way */
const NO_LENGTH = 1e-9;

const tuple = (p: XY): [number, number] => [p.x, p.y];

/**
 * How many spots a shape's line passes through: every spot of a loop (its legs arriving on one,
 * the last back on slot 0), and on an open line slot 0's too
 */
export const formSpots = (line: KindLoop, closed: boolean): number =>
    loopSpots(line) + (closed ? 0 : 1);

/**
 * The way along `line` (a loop when `closed`, else an open line) from slot `from`'s spot to slot
 * `to`'s, going `way` round (1 in slot order, −1 against it): `from`'s spot first, as a corner,
 * then each leg's end with its bend, legs walked the other way bending the other way. Legs walked
 * on without a turn are one (`joinLegs`: arcs on round one circle up to a half turn, straight legs
 * on along one line), so a circle's way is two or three arcs however many spots it passes. Null
 * when either slot isn't on the line, when they're one slot, or when an open line's `to` isn't
 * that way from `from`.
 */
export function formWay(
    line: KindLoop,
    closed: boolean,
    from: number,
    to: number,
    way: 1 | -1,
): FormPoint[] | null {
    const L = line.legs.length;
    if (L === 0 || from === to) return null;
    // The line's corners in order: slot 0's spot, then where each leg arrives (a loop's last
    // back on slot 0's), so leg `i` runs from corner `i` to corner `i + 1`
    const corner = (i: number): XY =>
        i === 0 ? line.start : line.legs[(i - 1) % L]!.at;
    const a = cornerOf(line, from);
    let b = cornerOf(line, to);
    if (a < 0 || b < 0) return null;
    const walked: WalkedLeg[] = [];
    if (way > 0) {
        if (b <= a) {
            if (!closed) return null;
            b += L;
        }
        for (let i = a; i < b; i++) {
            const leg = line.legs[i % L]!;
            walked.push({
                from: corner(i),
                to: corner(i + 1),
                bulge: leg.bulge ?? 0,
            });
        }
    } else {
        let at = a;
        if (b >= at) {
            if (!closed) return null;
            at += L;
        }
        for (let i = at; i > b; i--) {
            const leg = line.legs[(i - 1) % L]!;
            walked.push({
                from: corner(i),
                to: corner(i - 1),
                bulge: -(leg.bulge ?? 0),
            });
        }
    }
    const legs = joinLegs(
        walked.filter(
            (leg) =>
                Math.hypot(leg.to.x - leg.from.x, leg.to.y - leg.from.y) >=
                NO_LENGTH,
        ),
    );
    if (legs.length === 0) return null;
    return [
        { at: tuple(corner(a)) },
        ...legs.map(
            (leg): FormPoint => ({
                at: tuple(leg.to),
                ...(leg.bulge !== 0 ? { bulge: leg.bulge } : {}),
            }),
        ),
    ];
}

/** The corner of `line` slot `slot`'s spot is (0 for slot 0's, `i + 1` for leg `i`'s), or −1 */
function cornerOf(line: KindLoop, slot: number): number {
    if (slot === 0) return 0;
    const i = line.legs.findIndex((l) => l.slot === slot);
    return i < 0 ? -1 : i + 1;
}

/**
 * How far along the way from slot `from`'s spot, going `way` round (as `formWay` walks it), slot
 * `slot`'s spot comes: in the line's corners, 0 for `from`'s own. Null when either slot isn't on
 * the line, or when an open line doesn't reach `slot` that way.
 */
export function placeOnWay(
    line: KindLoop,
    closed: boolean,
    from: number,
    way: 1 | -1,
    slot: number,
): number | null {
    const L = line.legs.length;
    const a = cornerOf(line, from);
    const b = cornerOf(line, slot);
    if (L === 0 || a < 0 || b < 0) return null;
    const d = (b - a) * way;
    if (!closed) return d >= 0 ? d : null;
    return ((d % L) + L) % L;
}

/**
 * Which way `line` leaves slot `slot`'s spot going `way` round (1 in slot order, −1 against it):
 * toward the next corner along it that isn't on the same place, as a vector. Null when the slot
 * isn't on the line, or an open line ends there that way.
 */
export function leavingOnWay(
    line: KindLoop,
    closed: boolean,
    slot: number,
    way: 1 | -1,
): XY | null {
    const L = line.legs.length;
    const c = cornerOf(line, slot);
    if (L === 0 || c < 0) return null;
    const corner = (i: number): XY =>
        i === 0 ? line.start : line.legs[(i - 1) % L]!.at;
    const here = corner(c);
    for (let k = 1; k <= L; k++) {
        let i = c + k * way;
        if (closed) i = ((i % L) + L) % L;
        else if (i < 0 || i > L) return null;
        const p = corner(i);
        const d = { x: p.x - here.x, y: p.y - here.y };
        if (Math.hypot(d.x, d.y) >= NO_LENGTH) return d;
    }
    return null;
}
