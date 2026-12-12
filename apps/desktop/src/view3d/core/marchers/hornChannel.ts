/**
 * Turns one marcher's compiled Position segments into what the Horn/Equipment
 * channel plays over the show (ADR 0015 D-3; performer-behavior.md sections
 * 2.2 and 8.3): a hold, a transition from one hold to another, or a guard
 * move (a toss or spin) over the position underneath it.
 *
 * A hold is a horn state ("up", "carry", "trail") or a guard position by its
 * id ("rifle.vertical"): `HoldRef`.
 *
 * Timing, in the show's count clock (the number `c` is count c's click):
 *
 * - a lasting or momentary value holds from its click, and the value under a
 *   momentary one comes back on the click after it ends;
 * - a transition of L counts runs from the click of `count - L + 1` to the
 *   click of its count, as the compile gives it;
 * - a snap (a zero-length transition) is keyed in fixed time: it runs for
 *   {@link SNAP_SECONDS} before its click, at the tempo of the count before
 *   the click, and never longer than that count;
 * - a toss is thrown by its number (`work.turns`, its cue's `turns`
 *   setting, a whole number from 1 to 10) and its cue's length is its time
 *   in the air: it is released on its cue's click and caught `length`
 *   counts later, on a click. Its event runs from its prep before the
 *   release to the catch;
 * - a move starts from wherever the performer is. Its prep is its `lead`
 *   counts, or as many as there are since the performer came to rest (the
 *   catch of the move before, the click of the change before): then
 *   `work.prep` says how many, and with none the move leaves from the
 *   position itself, on its click. No move's event overlaps the one
 *   before it;
 * - a move with an end position (`GuardMove.ends`, a toss's catch position)
 *   is caught in it: the event's `state` is that position, `fromState` the
 *   one the performer was in, and from the catch the performer stays in it
 *   (below);
 * - a move without one (a spin) runs to the end of its settle count
 *   (`moveSpan`), over the position underneath when it starts (`fromState`),
 *   into the position it holds when it ends (`state`). It reaches that
 *   position where it has settled, `length` counts after its first click,
 *   and holds it for one more count. It settles into the position that
 *   arrives at its cue's end: a lasting position (or any other hold) that
 *   takes effect on a click no later than the move settles becomes the
 *   move's `state`, with no change of its own and no cut. Its transition or
 *   snap is absorbed. The move records that click (`work.arrives`): the
 *   look is `fromState` before it and `state` from it, never early;
 * - a change that lands after a move starts no sooner than the move is
 *   caught or has settled.
 *
 * Staying in a catch position. The compile reports the value underneath a
 * momentary move again when the move ends: the same lasting segment going
 * on, or the default. After a move with an end position that is not a
 * change back. The planner keeps the cue of the last position segment it
 * saw (`cueId`; null for the default) and, while the performer is in a
 * catch position, skips every position segment of that same cue: the
 * segment underneath continuing. The first position segment of another
 * cue (a lasting or momentary Position cue the designer placed later, or
 * the default coming back when the momentary cue that was underneath
 * ends) is the next position: if its hold is another one, the performer
 * changes to it from the catch position by that segment's own transition,
 * and if it is the same hold nothing moves. A value with no hold (a toss
 * with no move yet) changes nothing and is not that next position.
 *
 * A position that takes effect on the very count of a catch has no time
 * before it: the toss wins until it is caught, and the change plays from
 * the catch as a snap, {@link SNAP_SECONDS} long (never more than a
 * count), ending after its click.
 *
 * The planner doesn't know the performer's piece: it plays every move and
 * position the cues name, and `equipmentSpans.ts` keeps those that fit the
 * piece in hand. There, too, a move cut by a position that is only another
 * name for the hold it ends in on that piece gets its full length back.
 * Values without an animation yet (battery positions, tosses with no move)
 * keep the hold underneath.
 *
 * What draws each event is a bake row the window names from it
 * (`hornRows.ts`): a hold row looping; for a transition, a row of the two
 * holds blended, played once over the event; for a move, a row sampled
 * from the move between its two positions at its `work.length`,
 * `work.airSeconds`, `work.turns` and `work.prep`, played once, a count a
 * count, phased from `work.release`. Pure: no three.js.
 */
import type { CueSegment, PerformerCarry } from "@openmarch/core";
import type { HoldFamily } from "../instruments/holds";
import { carryForSection } from "../instruments/catalog";
import { guardMoveOf, guardPositionOf, type HoldRef } from "../guard";
import { airBucket, tossNumber } from "../guard/arc";
import type { GuardMove } from "../guard/move";
import { airCounts, moveSpan, playedLength, tossTurns } from "../guard/sample";

/**
 * What a marcher carries, for the cues that fit them: their section's usual
 * equipment. The 3D window fits cues and picks the Horn/Equipment default by
 * it.
 */
export function sectionCueCarry(section: string): PerformerCarry {
    return performerCarryOf(carryForSection(section)?.family ?? null);
}

/** What a performer carrying `family` carries, as the cue compile groups it. */
export function performerCarryOf(family: HoldFamily | null): PerformerCarry {
    switch (family) {
        case null:
            return "none";
        case "snare":
        case "tenors":
        case "bass":
        case "cymbals":
            return "battery";
        case "flag":
        case "swingFlag":
        case "doubleSwingFlag":
            return "flag";
        case "rifle":
            return "rifle";
        case "sabre":
            return "sabre";
        default:
            return "winds";
    }
}

/** How long a snap takes, in seconds (glossary: "about 0.2 s"). */
export const SNAP_SECONDS = 0.2;

/**
 * The hold a library value plays: a horn state or a guard position. Null
 * for a move (`guardMoveOf`) or a value with no animation yet.
 */
export function hornHoldOf(value: string | null): HoldRef | null {
    switch (value) {
        case "builtin:horn.up":
            return "up";
        case "builtin:horn.down":
            return "carry";
        case "builtin:horn.trail":
            return "trail";
        default:
            return guardPositionOf(value);
    }
}

/** A guard move an event plays, as its bake row is named. */
export interface HornWork {
    /** The move's id: its cue value without "builtin:", e.g. "rifle.toss". */
    move: string;
    /**
     * Count clock of the move's first click (its cue's count), a toss's
     * release: its row is phased from here.
     */
    release: number;
    /** The counts it plays at: the cue's (a toss: from its release to its catch, a count at least). */
    length: number;
    /** A toss's seconds in the air, bucketed for its number (`airBucket`); 0 for a spin. */
    airSeconds: number;
    /**
     * A toss's number, for a toss thrown by one: its whole turns in the
     * air, from its cue's `turns` setting (1 to 10; 1 when the cue gives
     * none). Absent for a move that doesn't take one.
     */
    turns?: number;
    /**
     * The counts of prep the move has time for, when that is less than its
     * lead (a move right behind another); 0: it leaves from the position
     * itself. Absent: its whole lead.
     */
    prep?: number;
    /**
     * A move without an end position: count clock of the click where the
     * position the move settles into (`state`) takes effect, when it isn't
     * the one underneath at its start (`fromState`): the look changes
     * there. Absent when they are the same, and for a move that ends in a
     * position of its own, whose look changes at its catch (`to`).
     */
    arrives?: number;
}

export interface HornEvent {
    /** Count clock where this event starts. */
    from: number;
    /**
     * A transition's end (its click), or a move's (a toss's catch, a
     * spin's settle's end, or where a later event cuts it); equal to `from`
     * for a hold.
     */
    to: number;
    /** The hold, a transition's target, or the position a move is caught in or settles into. */
    state: HoldRef;
    /** A transition's start hold, or the position the performer is in when a move starts; null for a hold. */
    fromState: HoldRef | null;
    /**
     * A move playing from `from` to `to`, out of `fromState` and into
     * `state`: the move's end position (`GuardMove.ends`), or for a move
     * without one the same position unless one arrives as the move ends
     * (`HornWork.arrives`).
     */
    work?: HornWork;
}

export interface HornPlanOptions {
    /** The hold before any cue: the look's (the window's preview setting). */
    defaultState: HoldRef;
    /** Seconds per count of count index `k` (the count clock's tempo). */
    secondsPerCount: (k: number) => number;
    snapSeconds?: number;
    /** The move a Position value plays; absent: the registry's (`guardMoveOf`). For tests. */
    moveOf?: (value: string | null) => GuardMove | null;
}

/**
 * Makes `target`, which takes effect on click `at`, the position move
 * `event` settles into and its closing hold `after` holds: the target's
 * own change is absorbed.
 */
function settleInto(
    event: HornEvent,
    after: HornEvent,
    target: HoldRef,
    at: number,
): void {
    event.state = target;
    event.work = { ...event.work!, arrives: at };
    after.state = target;
}

/**
 * What momentary segment `seg` plays of `move`, with `time` counts since
 * the performer came to rest and `secondsPerCount` at its first click: its
 * length, a toss's number and bucketed air time, and its prep when there
 * is less time for one than its lead.
 */
function workOf(
    move: GuardMove,
    seg: CueSegment,
    time: number,
    secondsPerCount: number,
): HornWork {
    const length = playedLength(move, seg.to - seg.from);
    const numbered = move.air?.turns === "setting";
    const turns = numbered ? tossNumber(seg.settings.turns) : undefined;
    const work: HornWork = {
        move: move.id,
        release: seg.from,
        length,
        airSeconds: move.air
            ? airBucket(
                  airCounts(move, length) * secondsPerCount,
                  tossTurns(move, turns),
              )
            : 0,
    };
    if (turns !== undefined) work.turns = turns;
    if (time < move.lead) work.prep = time;
    return work;
}

/**
 * The channel's events in order, each running until the next one's `from`
 * (the header has the rules). A move starts from where the performer is,
 * with what prep there is time for; a move with an end position is caught
 * in it and the performer stays there until a position segment of another
 * cue; a hold that takes effect by the time a move without one has settled
 * is the position that move settles into; a change after a move starts no
 * sooner than the move is caught or has settled.
 */
export function planHornChannel(
    segments: readonly CueSegment[],
    {
        defaultState,
        secondsPerCount,
        snapSeconds = SNAP_SECONDS,
        moveOf = guardMoveOf,
    }: HornPlanOptions,
): HornEvent[] {
    const out: HornEvent[] = [
        { from: 0, to: 0, state: defaultState, fromState: null },
    ];
    /** Whether the last event is the hold a move settles into, at the move's end. */
    let settling = false;
    /**
     * The move without an end position before that hold, while nothing
     * has come after it: its event, and the count clock where it has
     * settled into its `state`.
     */
    let open: { event: HornEvent; settled: number } | null = null;
    /** Count clock from which the performer is at rest in `current`: the last catch, settle or change's click. */
    let rest = 0;
    /** Count clock of the catch the performer has done nothing since, or null. */
    let caught: number | null = null;
    /** The cue of the last position segment (null: the default), and whether a catch position has replaced what it set. */
    let under: number | null = null;
    let staying = false;
    /** Appends `e`; an event starting where the last one does replaces it. */
    const push = (e: HornEvent) => {
        // an event inside a move's settle comes before the hold it ends in
        if (settling && e.from < out[out.length - 1].from) out.pop();
        settling = false;
        open = null;
        caught = null;
        const last = out[out.length - 1];
        const from = Math.max(e.from, last.from);
        if (from === last.from) out.pop();
        else if (last.work && from < last.to) last.to = from;
        out.push({ ...e, from, to: Math.max(e.to, from) });
    };
    const hold = (at: number, state: HoldRef) =>
        push({ from: at, to: at, state, fromState: null });
    /** The hold segment `seg`'s value plays; null keeps the hold underneath. */
    const targetOf = (seg: CueSegment) =>
        seg.kind === "default" ? defaultState : hornHoldOf(seg.value);
    /** A snap's length in counts at the tempo of count index `k`. */
    const snapCounts = (k: number) =>
        Math.min(snapSeconds / secondsPerCount(Math.max(k, 0)), 1);
    let current = defaultState;
    for (const seg of segments) {
        const move = seg.kind === "momentary" ? moveOf(seg.value) : null;
        if (move) {
            if (!(seg.to > seg.from)) continue;
            // the prep there is time for since the performer came to rest
            const work = workOf(
                move,
                seg,
                Math.max(0, seg.from - rest),
                secondsPerCount(seg.from),
            );
            const { length } = work;
            const { lead, total } = moveSpan(move, length, work.prep);
            const from = seg.from - lead;
            const ends = (move.ends ?? current) as HoldRef;
            push({
                from,
                to: from + total,
                state: ends,
                fromState: current,
                work,
            });
            const event = out[out.length - 1];
            rest = seg.from + length;
            if (move.ends !== undefined) {
                // caught in its own position, where the performer stays
                hold(from + total, ends);
                caught = from + total;
                current = ends;
                staying = true;
                continue;
            }
            // the position it holds from its end, unless another arrives first
            hold(from + total, current);
            settling = true;
            // a move another event clipped to nothing settles into nothing
            if (event.work && event.to === from + total)
                open = { event, settled: rest };
            continue;
        }
        // The default is the look's hold: the first event, and what comes
        // back after a momentary value. A value with no animation yet keeps
        // the hold underneath.
        const target = targetOf(seg);
        if (target === null) continue;
        // in a catch position, the segment that was underneath going on is no change back
        if (staying && seg.cueId === under) continue;
        staying = false;
        under = seg.cueId;
        if (target === current) continue;
        /** The click where the value takes effect. */
        const at = seg.kind === "transition" ? seg.to : seg.from;
        const moving: typeof open = open;
        if (moving && at <= moving.settled && at > moving.event.from) {
            settleInto(moving.event, out[out.length - 1], target, at);
            open = null;
            current = target;
            continue;
        }
        // on the count of a catch there is no time before it: a snap from the catch
        const late = caught !== null && at <= caught ? caught : null;
        if (late !== null) {
            const to = late + snapCounts(Math.floor(late));
            push({ from: late, to, state: target, fromState: current });
            hold(to, target);
            rest = to;
        } else if (seg.kind !== "transition") {
            hold(seg.from, target);
            rest = Math.max(rest, seg.from);
        } else {
            let from = seg.from;
            if (seg.snap || !(seg.to > seg.from))
                from = seg.to - snapCounts(Math.ceil(seg.to) - 1);
            // a change doesn't start until the move before it is caught or has settled
            from = Math.min(Math.max(from, rest), seg.to);
            push({ from, to: seg.to, state: target, fromState: current });
            hold(seg.to, target);
            rest = seg.to;
        }
        current = target;
    }
    return out;
}

/**
 * The event playing at count clock `c`: the last one starting at or
 * before it. `hint`, the last answer, makes a forward scan cheap.
 */
export function hornEventAt(
    events: readonly HornEvent[],
    c: number,
    hint = 0,
): number {
    let i =
        hint >= 0 && hint < events.length && events[hint].from <= c ? hint : 0;
    while (i + 1 < events.length && events[i + 1].from <= c) i++;
    return i;
}
