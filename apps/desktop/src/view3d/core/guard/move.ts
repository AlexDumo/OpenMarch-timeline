/**
 * A guard move as plain data: keyed poses of the piece and both hands, in
 * counts. Types only; `sample.ts` plays them. Body space, meters, as in
 * `holds.ts`: +X the performer's left, +Y up, +Z the way they face. Pure:
 * no three.js.
 */
import type { Hold } from "../instruments/holds";
import type { Vec3 } from "../instruments/mesh";

/** A guard family. Defined here and re-exported from `index.ts` to avoid an import cycle. */
export type GuardFamilyId = "flag" | "rifle" | "sabre";
/**
 * The plane a piece turns in: `toaster` across the body (about the
 * forward-and-back axis), `parallel` level with the ground (about the
 * vertical), `45` halfway between. `PLANE_AXIS` in `sample.ts` has the
 * axes.
 */
export type Plane = "toaster" | "parallel" | "45";
/**
 * One hand at a key: on the piece or free in body space.
 *
 * On the piece: `on` is meters along the piece's +Z from its origin to the
 * grip point. The wrist sits the palm's length back from that point
 * against `fingers`, a body-space direction; absent, the hand reaches
 * across the piece from its own shoulder. `palm` is the way the palm
 * faces, as `ArmTargets.palm`. `lift` moves the grip point off the
 * piece's line along its top (its frame's +Y), meters: above for a hand
 * that lies on top of the piece, negative for one that cradles it from
 * underneath, so the hand sits on the piece's surface and not through its
 * middle.
 *
 * Free: the wrist and the fingers' direction, in body space, and `palm`,
 * the way the palm faces, when it matters.
 *
 * `out` is the side the elbow bends to; absent, out to the hand's own side
 * and down.
 */
export type HandKey =
    | { on: number; lift?: number; fingers?: Vec3; out?: Vec3; palm?: Vec3 }
    | { wrist: Vec3; fingers: Vec3; out?: Vec3; palm?: Vec3 };
export interface MoveKey {
    /** Counts from the move's first click (negative: the prep). */
    at: number;
    /** The piece's frame, as Hold["instrument"]. */
    piece: Hold["instrument"];
    right: HandKey;
    left: HandKey;
    head?: Hold["head"];
}
export interface GuardMove {
    /** The cue value it plays, without the "builtin:" prefix: "rifle.toss". */
    id: string;
    family: GuardFamilyId;
    kind: "toss" | "spin";
    /**
     * Counts of prep before the first click. A spin has none: 0. A prep
     * may be longer than a count (the rifle toss's is one and a half: half
     * a count into its dip, a count from the dip to the release).
     */
    lead: number;
    /**
     * toss only: how far the piece dips on the count before the release,
     * degrees below level on its tip's side (owner, 2026-12-12: 45 for the
     * rifle toss). It says what the prep's keys were built from; absent
     * or 0, the move has no dip.
     */
    dip?: number;
    /**
     * toss: the prep's keys, the first after -lead (at -lead the piece is
     * still in the position before) and the last at 0, the release. spin:
     * one loop's keys from 0 to `loop`, the last the same pose as the
     * first. The player goes from key to key at a steady rate and turns
     * the piece the short way round, so two keys in a row must be less
     * than half a turn apart.
     */
    keys: readonly MoveKey[];
    /**
     * The position the move leaves the performer in, by its id
     * ("rifle.rightFlat"): a toss is caught directly in it, and the
     * performer stays in it until their next lasting Position cue. Absent:
     * the move ends in the position underneath it.
     */
    ends?: string;
    /** spin only: counts per loop. A cue spins whole loops and holds for what is left. */
    loop?: number;
    /** spin only: the plane it turns in, for the silk. Absent: toaster. */
    plane?: Plane;
    /**
     * spin only: for a spin whose first key is a position's own grips (the
     * rifle's drop spin: right flat's). Counts the performer takes to
     * change from another position into those grips before the spin starts
     * turning, and from them into another position after it, as a change of
     * position does (a hand that trades faces of the piece goes round it,
     * which a spin's quarter-count blend has no time for). Out of and into
     * the first key's own pose the spin starts and ends on its clicks with
     * no blend. Absent: the spin blends from and into any position over a
     * quarter count.
     */
    enters?: number;
    /** toss only */
    air?: {
        /**
         * Whole turns in the air. `"setting"`: the toss's number, from its
         * cue's `turns` setting (1 to 10), turning the way `turnSign`
         * says. A number: always that many, signed.
         *
         * In the toaster plane + is counterclockwise as the performer sees
         * it; in the parallel and 45 planes + is counterclockwise seen
         * from above. On the 45 plane the performer, who faces it from
         * below, sees that as clockwise: the opposite way round from a
         * positive toaster turn.
         */
        turns: number | "setting";
        /** The direction when `turns` is `"setting"`; absent: 1. */
        turnSign?: 1 | -1;
        plane: Plane;
        /** Meters along +Z from the origin to the balance point. */
        balance: number;
        /**
         * How high each number's toss of this piece peaks, its balance
         * point above the floor in meters, a 1 first. The table's length
         * is the highest number the toss takes: a higher one is thrown as
         * that. A toss that always turns the same peaks at the first.
         * Absent: the rifle's table (`TOSS_PEAK` in `arc.ts`), 1 to 10.
         */
        peaks?: readonly number[];
        /**
         * The arms while the piece is up, and the head. An arm left out
         * waits as every toss's does (`READY_ARMS` in `pose.ts`): the left
         * straight up, the right straight down by the leg. Give a hand
         * only for a toss with free-hand work of its own.
         */
        ready?: { right?: HandKey; left?: HandKey; head?: Hold["head"] };
    };
}
