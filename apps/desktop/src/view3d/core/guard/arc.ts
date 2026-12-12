/**
 * A toss's arc: its number, how high a piece goes for that number, how long
 * that takes, and the path its balance point follows. Pure: no three.js.
 *
 * A rifle or sabre toss is chosen by its number, its whole turns in the air
 * (owner, 2026-12-12; docs/3d/technique.md). The number sets how high the
 * toss goes (`TOSS_PEAK`), the height how long it hangs (`tossSeconds`),
 * and so the count it is caught on follows from the tempo (`tossCounts`).
 */
import { TOSS_TURNS, cueSettingNumber } from "@openmarch/core";
import type { Vec3 } from "../instruments/mesh";

export const G = 9.81;
/** The highest number a toss takes, for now (owner, 2026-12-12): the cue library's (`TOSS_TURNS`). */
export const MAX_TOSS = TOSS_TURNS.max ?? 10;
const FOOT = 0.3048;
/**
 * How high each number's toss peaks: its balance point above the floor,
 * meters, a single first and a 10 last. In feet: 5, 6, 7.5, 9.5, 12, 15,
 * 18, 21, 24 and 27. The owner's (2026-12-12): a person can't throw a rifle
 * 40 ft, and the most is 25 to 30 ft for a 10; the lower numbers are a
 * first take he will tune. The one place a toss's height is written:
 * everything else comes from here.
 */
export const TOSS_PEAK: readonly number[] = [
    5, 6, 7.5, 9.5, 12, 15, 18, 21, 24, 27,
].map((feet) => feet * FOOT);
/**
 * How far the time in the air may move the rise from its number's, as a
 * share of it: a toss cued a little long goes a little higher, a tenth at
 * the very most, and one cued short a little lower.
 */
export const RISE_NUDGE = 0.1;
/** Times in the air are rounded to this, so tempos that are close share a baked row. */
export const AIR_BUCKET_S = 0.25;
/** The least an arc rises above its line, meters, when its number's peak is no higher than where it leaves from or lands. */
const LEAST_RISE = 0.05;

/**
 * A toss's number from a cue's `turns` setting: a whole number from 1 to
 * `MAX_TOSS`, 1 for anything that isn't one (the cue library's rule,
 * `cueSettingNumber`).
 */
export const tossNumber = (setting: unknown): number =>
    cueSettingNumber(TOSS_TURNS, setting);

/** How high a toss of `turns` (its number, either way round) peaks above the floor, meters. */
export const peakOf = (turns: number): number =>
    TOSS_PEAK[tossNumber(Math.abs(turns)) - 1];

/**
 * The heights a toss's balance point leaves from and lands at, meters
 * above the floor: what the move's release and its catch position give for
 * the performer's body.
 */
export type Ends = readonly [release: number, caught: number];

/**
 * The rise that takes an arc between `ends` up to `peak`: how far above
 * the straight line from release to catch it is at mid-flight
 * (`arcPoint`). The arc's top is a little past mid-flight toward the
 * higher end, and this puts that top on `peak`.
 */
function riseTo(peak: number, [release, caught]: Ends): number {
    const above = peak - (release + caught) / 2;
    const half = Math.abs(caught - release) / 2;
    // the peak is no higher than an end: a small hop over the line
    if (!(above > half)) return half / 2 + LEAST_RISE;
    return (above + Math.sqrt(above * above - half * half)) / 2;
}

/**
 * The natural seconds in the air of a toss of `turns` between `ends`: free
 * fall for the rise its number's peak asks for.
 */
export const tossSeconds = (turns: number, ends: Ends): number =>
    Math.sqrt((8 * riseTo(peakOf(turns), ends)) / G);

/**
 * The counts a toss of `turns` between `ends` takes at `secondsPerCount`:
 * its natural length, from the release's click to the catch's. Always
 * whole, so the catch is on a beat, and never under a count. Exactly
 * between two, the fewer: a toss is likelier caught early than left to
 * hang.
 */
export function tossCounts(
    turns: number,
    secondsPerCount: number,
    ends: Ends,
): number {
    const counts = tossSeconds(turns, ends) / secondsPerCount;
    return Math.max(1, Math.ceil(counts - 0.5 - 1e-9));
}

/**
 * Rise above the straight line from release to catch for a toss of `turns`
 * between `ends` that is `seconds` in the air. The number sets it: the
 * rise that peaks at the number's height (`TOSS_PEAK`). The time only
 * nudges it, by `RISE_NUDGE` of it for a time twice the natural one or
 * more, and as much less for no time at all.
 */
export function riseFor(turns: number, seconds: number, ends: Ends): number {
    const rise = riseTo(peakOf(turns), ends);
    const natural = Math.sqrt((8 * rise) / G);
    const off = Math.min(1, Math.max(-1, seconds / natural - 1));
    return rise * (1 + RISE_NUDGE * off);
}

/**
 * The last bucket: the first at twice the longest natural time any number
 * can have (a 10 thrown and caught at the floor). From there no toss's
 * rise grows with its time.
 */
const TOP_BUCKET = Math.ceil(
    (2 * Math.sqrt((8 * Math.max(...TOSS_PEAK)) / G)) / AIR_BUCKET_S,
);

/**
 * Seconds in the air, rounded to the bucket: never below one bucket, and
 * never above the one where the time stops nudging any toss's rise, so
 * tempos that bake the same arc share a row.
 */
export function airBucket(seconds: number): number {
    const bucket = Math.round(seconds / AIR_BUCKET_S);
    return Math.min(TOP_BUCKET, Math.max(1, bucket)) * AIR_BUCKET_S;
}

/**
 * The balance point `u` (0 to 1) of the way through the air: on the
 * straight line from `release` to `caught`, lifted by a parabola that
 * peaks at `rise` halfway.
 */
export function arcPoint(
    release: Vec3,
    caught: Vec3,
    rise: number,
    u: number,
): Vec3 {
    const v = 1 - u;
    return [
        release[0] * v + caught[0] * u,
        release[1] * v + caught[1] * u + rise * 4 * u * v,
        release[2] * v + caught[2] * u,
    ];
}
