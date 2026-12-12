/**
 * A toss's arc: its number, how high a piece goes for that number and its
 * time in the air, and the path its balance point takes. Pure: no three.js.
 *
 * A rifle or sabre toss is chosen by its number, its whole turns in the air
 * (owner, 2026-12-12; docs/3d/technique.md). The number sets how high the
 * toss goes, the height how long it hangs, and so the count it is caught on
 * follows from the tempo (`tossCounts`).
 */
import type { Vec3 } from "../instruments/mesh";

export const G = 9.81;
/** The highest number a toss takes, for now (owner, 2026-12-12). */
export const MAX_TOSS = 10;
/**
 * Each number's nominal time in the air, seconds, whatever the tempo: a
 * single first, a 10 last. A first take, from physics on a guard
 * release-point chart at about 126 bpm, smoothed above a five.
 */
export const TOSS_SECONDS: readonly number[] = [
    0.48, 0.71, 0.95, 1.19, 1.43, 1.75, 2.05, 2.35, 2.6, 2.85,
];
/**
 * How far from its number's nominal rise a toss may go, as factors of it: a
 * catch dragged a count early or late changes the height this much and no
 * more. Past the band the piece hangs or drops instead.
 */
export const RISE_BAND: readonly [number, number] = [0.6, 1.5];
/** Times in the air are rounded to this, so tempos that are close share a baked row. */
export const AIR_BUCKET_S = 0.25;

/** A toss's number from a cue's `turns` setting: a whole number from 1 to `MAX_TOSS`, 1 for anything else. */
export function tossNumber(setting: unknown): number {
    if (typeof setting !== "number" || !Number.isFinite(setting)) return 1;
    return Math.min(MAX_TOSS, Math.max(1, Math.round(setting)));
}

/** The nominal seconds in the air of a toss of `turns` (its number, either way round). */
const nominalSeconds = (turns: number) =>
    TOSS_SECONDS[tossNumber(Math.abs(turns)) - 1];

/**
 * The counts a toss of `turns` takes at `secondsPerCount`: its natural
 * length, from the release's click to the catch's. Always whole, so the
 * catch is on a beat, and never under a count.
 */
export function tossCounts(turns: number, secondsPerCount: number): number {
    return Math.max(1, Math.round(nominalSeconds(turns) / secondsPerCount));
}

/** Free fall's rise above the straight line from release to catch for `seconds` in the air. */
const fallRise = (seconds: number) => (G * seconds * seconds) / 8;

/** The rise of a toss of `turns` at its nominal time in the air, meters. */
export const nominalRise = (turns: number): number =>
    fallRise(nominalSeconds(turns));

/**
 * Rise above the straight line from release to catch for a toss of `turns`
 * that is `seconds` in the air: G * t² / 8, kept inside the number's band
 * (`RISE_BAND`).
 */
export function riseFor(seconds: number, turns = 1): number {
    const nominal = nominalRise(turns);
    return Math.min(
        RISE_BAND[1] * nominal,
        Math.max(RISE_BAND[0] * nominal, fallRise(seconds)),
    );
}

/**
 * Seconds in the air, rounded to the bucket: never below one bucket, and
 * never outside the buckets where the band of a toss of `turns` stops
 * changing the rise, so tosses that bake the same arc share a row.
 */
export function airBucket(seconds: number, turns = 1): number {
    const nominal = nominalSeconds(turns);
    // the rise is 0.6 and 1.5 times nominal at these times; a hair in, so a time on a bucket's edge stays in it
    const bottom = Math.floor(
        (nominal * Math.sqrt(RISE_BAND[0])) / AIR_BUCKET_S + 1e-9,
    );
    const top = Math.ceil(
        (nominal * Math.sqrt(RISE_BAND[1])) / AIR_BUCKET_S - 1e-9,
    );
    const bucket = Math.round(seconds / AIR_BUCKET_S);
    return Math.min(top, Math.max(1, bottom, bucket)) * AIR_BUCKET_S;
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
