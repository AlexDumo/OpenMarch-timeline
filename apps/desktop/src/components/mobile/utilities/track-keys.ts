/**
 * Tracks in the `.om` export (schema 0.4.0, README "Tracks"): turns a value the app works out
 * at any beat (a Facing angle, a prop's size, whether someone is on the field) into a track's
 * keys, so a reader that plays the keys gets the value the app shows at every tick.
 *
 * Every value the app draws from cues and Outline changes is piecewise linear in beat position,
 * with its corners on whole beats: a cue lands on a count's click and turns over whole counts,
 * an Outline change eases from the click of `beat - L + 1`. So the value is read on every whole
 * beat and between them, and each run at an even speed becomes one key whose `easeTicks` is the
 * run (a key is its result, and its ease ends on its tick). A beat whose middle doesn't sit on
 * the line between its ends (a model's scale, which isn't linear in its size) is read in
 * smaller steps instead.
 *
 * Pure: no React or database.
 */
import { TICKS_PER_BEAT } from "@openmarch/core";

/** A track key before its value fields are named: its value as numbers. */
export interface NumericKey {
    tick: number;
    easeTicks: number;
    value: readonly number[];
}

/** How many pieces a beat that isn't straight is read in (30 ticks each) */
const PIECES_PER_BENT_BEAT = 16;

/** Values this close are the same (degrees, steps): far below anything drawn */
const SAME = 1e-9;

const same = (a: readonly number[], b: readonly number[]) =>
    a.every((v, i) => Math.abs(v - b[i]!) <= SAME * Math.max(1, Math.abs(v)));

/** One stretch of the value at an even speed, from `from` (just after `t0`) to `to` (just before `t1`) */
interface Piece {
    t0: number;
    t1: number;
    from: readonly number[];
    to: readonly number[];
}

const lerp = (a: readonly number[], b: readonly number[], s: number) =>
    a.map((v, i) => v + (b[i]! - v) * s);

/**
 * The value as straight pieces between ticks, read from `at` (by beat position) on whole beats
 * 0 to `lastBeat`. Within a beat the value is taken to change at an even speed when its quarter
 * points sit on the line between its ends; otherwise the beat is read in 16 pieces.
 */
function piecesOf(
    at: (beat: number) => readonly number[],
    lastBeat: number,
): { start: readonly number[]; pieces: Piece[] } {
    const pieces: Piece[] = [];
    const start = at(0);
    for (let b = 1; b <= lastBeat; b++) {
        const a = b - 1;
        const from = at(a);
        const q1 = at(a + 0.25);
        const mid = at(a + 0.5);
        const q3 = at(a + 0.75);
        // The value just before b, on the line through the beat's start and middle
        const to = from.map((v, i) => 2 * mid[i]! - v);
        const straight =
            same(q1, lerp(from, to, 0.25)) && same(q3, lerp(from, to, 0.75));
        if (straight) {
            pieces.push({
                t0: a * TICKS_PER_BEAT,
                t1: b * TICKS_PER_BEAT,
                from,
                to,
            });
            continue;
        }
        const step = TICKS_PER_BEAT / PIECES_PER_BENT_BEAT;
        for (let k = 0; k < PIECES_PER_BENT_BEAT; k++) {
            const p0 = a + k / PIECES_PER_BENT_BEAT;
            const p1 = a + (k + 1) / PIECES_PER_BENT_BEAT;
            const pFrom = at(p0);
            const pMid = at((p0 + p1) / 2);
            pieces.push({
                t0: a * TICKS_PER_BEAT + k * step,
                t1: a * TICKS_PER_BEAT + (k + 1) * step,
                from: pFrom,
                to: pFrom.map((v, i) => 2 * pMid[i]! - v),
            });
        }
    }
    return { start, pieces };
}

/**
 * A linear track's keys (README "Tracks") for a value the app works out at any beat position.
 * `fallback` is the track type's default before its first key (facing: 0), or undefined for a
 * type with none (a prop's size), which always gets a key on tick 0. Returns no keys when the
 * value is the default the whole show, so the track can be left out.
 *
 * The app's value at a whole beat is the value from that beat on; a change at once (an instant
 * turn) is a key with no ease. Where a turn lands on the very beat another snaps, the landing
 * key goes a tick early, since two keys can't share a tick.
 */
export function linearKeys(
    at: (beat: number) => readonly number[],
    lastBeat: number,
    fallback: readonly number[] | undefined,
): NumericKey[] {
    const { start, pieces } = piecesOf(at, lastBeat);
    const keys: NumericKey[] = [];
    let current = fallback ?? start;
    if (!fallback || !same(start, fallback)) {
        keys.push({ tick: 0, easeTicks: 0, value: start });
        current = start;
    }
    /** A run at an even speed not written yet */
    let run: Piece | null = null as Piece | null;
    const lastTick = () => keys[keys.length - 1]?.tick ?? -1;
    const flush = () => {
        if (!run) return;
        keys.push({
            tick: run.t1,
            easeTicks: run.t1 - run.t0,
            value: run.to,
        });
        current = run.to;
        run = null;
    };
    /** A change at once to `value` on tick `t`. */
    const jump = (t: number, value: readonly number[]) => {
        if (run && run.t1 === t) {
            // The run lands where the jump is: land it a tick early
            const early = t - 1;
            const share = (early - run.t0) / (run.t1 - run.t0);
            run = { ...run, t1: early, to: lerp(run.from, run.to, share) };
        }
        flush();
        if (t <= lastTick()) return;
        keys.push({ tick: t, easeTicks: 0, value });
        current = value;
    };
    for (const piece of pieces) {
        if (!same(piece.from, run ? run.to : current))
            jump(piece.t0, piece.from);
        if (same(piece.from, piece.to)) {
            flush();
            continue;
        }
        const open = run;
        if (open) {
            const runSlope = open.to.map(
                (v, i) => (v - open.from[i]!) / (open.t1 - open.t0),
            );
            const slope = piece.to.map(
                (v, i) => (v - piece.from[i]!) / (piece.t1 - piece.t0),
            );
            if (same(runSlope, slope) && open.t1 === piece.t0) {
                run = { ...open, t1: piece.t1, to: piece.to };
                continue;
            }
            flush();
        }
        run = { ...piece };
    }
    flush();
    // A value back where it started with nothing left to say: none at all
    if (
        fallback &&
        keys.length > 0 &&
        keys.every((k) => same(k.value, fallback))
    )
        return [];
    return keys;
}

/**
 * A step track's keys (README "Tracks") for a value that changes only on whole beats, such as
 * whether someone is on the field: one key, with no ease, on each beat where it changes.
 * `fallback` is the type's default before the first key. No keys when it never leaves it.
 */
export function stepKeys<T>(
    at: (beat: number) => T,
    lastBeat: number,
    fallback: T,
): { tick: number; easeTicks: number; value: T }[] {
    const keys: { tick: number; easeTicks: number; value: T }[] = [];
    let current = fallback;
    for (let b = 0; b <= lastBeat; b++) {
        const value = at(b);
        if (value === current) continue;
        keys.push({ tick: b * TICKS_PER_BEAT, easeTicks: 0, value });
        current = value;
    }
    return keys;
}
