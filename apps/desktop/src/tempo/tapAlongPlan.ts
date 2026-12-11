/**
 * Tap along (fork #1555): what a take writes. Pure, so it can be tested without the app.
 *
 * A take is the taps made while the music played, as times on the show's clock (seconds from
 * count 1, the clock playback runs on). `fitTaps` turns them into counts; this places those counts
 * in the show and says how the take joins the counts around it:
 *
 * - **Where it starts.** The take's first count is its first tap: Play's own moment when Play
 *   started the take, else the first T. With counts selected, it's the first selected count. Else,
 *   a take begun at the start of the show makes it count 1, and the music moves so that count 1
 *   lands on it (the music offset). Anywhere else it's the count nearest it.
 * - **Play as a hold** (or H right after Play) is a fermata on the count the music started in:
 *   that count stays where it is and lasts until the first tap, and the music doesn't move.
 * - **The start join.** A first tap close to where its count already was (within the tolerance)
 *   pins to it, and nothing before the take moves. Further off, the measure before the take is
 *   re-spaced to meet the first tap, and the review says so.
 * - **The end join.** The count after the take stays where it was on the music when the take
 *   ends close to it; otherwise it, and every count after it, moves with the take.
 * - A take never adds or removes counts: it changes when counts happen, not how many there are.
 *   With counts selected, taps past the selection only judge the end join.
 */
import { MIN_COUNT_SECONDS, startsOf } from "./tempoMath";
import { fitTaps, type FollowTaps, type TapFit } from "./tapFit";

/** The show as the take finds it */
export interface TapAlongShow {
    /** Count lengths by spec beat (index 0 is the fixed zero-length beat), out to the axis end */
    durations: readonly number[];
    /** How many of those are stored counts */
    storedCount: number;
    holds: ReadonlySet<number>;
    /** The tempo lane's points as it shows them (stored, or read from the counts) */
    changes: ReadonlySet<number>;
    audioOffset: number;
    /** Selected counts (spec beats, `to` exclusive): the take's span, or null */
    range: { from: number; to: number } | null;
}

export interface TapAlongTake {
    /** Taps, seconds on the show's clock, in order */
    taps: readonly number[];
    /** Tap indices where Hold was pressed: the count starting at that tap is held */
    holdTaps: ReadonlySet<number>;
    /** Whether playback started at (or before) count 1, so the first tap may be count 1 */
    fromShowStart: boolean;
    /** How late this person taps, seconds: taken off every tap */
    lag: number;
    /** The first tap is where Play started the take, exactly: the lag doesn't apply to it */
    firstExact?: boolean;
}

export interface TapAlongOptions {
    follow: FollowTaps;
    gapReadings?: ReadonlyMap<number, "hold" | "missed">;
    keepAsTapped?: ReadonlySet<number>;
}

export type StartJoin =
    | { kind: "count1"; moved: number }
    | { kind: "pinned" }
    | { kind: "leadIn"; from: number; to: number };

export type EndJoin =
    | { kind: "stays"; at: number }
    | { kind: "moves"; at: number; seconds: number }
    | { kind: "end" };

export interface TapAlongPlan {
    fit: TapFit;
    /** The counts the take times: spec beats, `to` exclusive */
    from: number;
    to: number;
    durations: number[];
    holds: Set<number>;
    changes: Set<number>;
    /** The new music offset, when the take moved the music */
    audioOffset?: number;
    start: StartJoin;
    end: EndJoin;
    /** Taps that fell past the selection and only judged the end join */
    extraTaps: number;
}

export type TapAlongResult =
    | { ok: true; plan: TapAlongPlan }
    | { ok: false; reason: "tooFew" | "noRoom" | "tooFar" };

/** Seconds a tap may be off and still count as on an existing count: max(60 ms, 3× jitter) */
export const joinTolerance = (sigma: number) => Math.max(0.06, 3 * sigma);

/** Counts re-spaced before the take when its first tap is off its count (about a measure) */
const LEAD_IN_COUNTS = 4;

export function planTapAlong(
    show: TapAlongShow,
    take: TapAlongTake,
    options: TapAlongOptions,
): TapAlongResult {
    // Play's own moment is exact: tap timing doesn't move it. As a hold (at the show start too,
    // owner 2026-12-10), it's a fermata on the count the music starts on
    const taps = take.taps.map((t, i) =>
        i === 0 && take.firstExact ? t : t - take.lag,
    );
    if (taps.length < 3) return { ok: false, reason: "tooFew" };
    // a first tap on Play's moment (once corrected for tap timing) leaves nothing to hold: Play is
    // the count, and that tap a double of it
    let holdTaps = take.holdTaps;
    if (
        take.firstExact &&
        holdTaps.has(0) &&
        taps[1]! - taps[0]! < MIN_COUNT_SECONDS
    )
        holdTaps = new Set([...holdTaps].filter((i) => i !== 0));
    const heldStart = !!take.firstExact && holdTaps.has(0);
    const fit = fitTaps(
        { taps, holdTaps },
        {
            follow: options.follow,
            gapReadings: options.gapReadings,
            keepAsTapped: options.keepAsTapped,
            firstExact: take.firstExact,
        },
    );
    if (fit.onsets.length < 3) return { ok: false, reason: "tooFew" };
    const starts = startsOf(show.durations);
    const durations = [...show.durations];
    let onsets = [...fit.onsets];
    const fitDurations = [...fit.durations];

    // ---- where the take starts
    let from: number;
    let start: StartJoin;
    let audioOffset: number | undefined;
    const tol = joinTolerance(fit.sigma);
    const atShowStart =
        !show.range &&
        (take.fromShowStart || onsets[0]! < (starts[2] ?? Infinity) - tol);
    if (show.range) from = show.range.from;
    else if (heldStart) from = countAt(starts, onsets[0]!, tol);
    else if (atShowStart) from = 1;
    else from = nearestCount(starts, onsets[0]!);
    if (from < 1) from = 1;

    if (
        heldStart &&
        onsets[0]! >= starts[from]! - tol &&
        onsets[0]! < (starts[from + 1] ?? Infinity)
    ) {
        // the held count stays where it is and lasts until the first tap; the music stays
        onsets[0] = starts[from]!;
        fitDurations[0] = onsets[1]! - onsets[0];
        start = { kind: "pinned" };
    } else if (from === 1) {
        // the first tap is count 1: the music moves so count 1 lands on it
        const t0 = onsets[0]!;
        onsets = onsets.map((t) => t - t0);
        audioOffset = show.audioOffset - t0;
        start = { kind: "count1", moved: -t0 };
    } else {
        const s = starts[from]!;
        if (Math.abs(onsets[0]! - s) <= tol) {
            onsets[0] = s;
            fitDurations[0] = onsets[1]! - s;
            start = { kind: "pinned" };
        } else {
            // re-space the counts just before the take to meet the first tap
            const leadFrom = Math.max(1, from - LEAD_IN_COUNTS);
            if (leadFrom >= from) return { ok: false, reason: "tooFar" };
            let held = 0;
            for (let b = leadFrom; b < from; b++)
                if (show.holds.has(b)) held += durations[b]!;
            const was = s - starts[leadFrom]! - held;
            const want = onsets[0]! - starts[leadFrom]! - held;
            const scale = want / was;
            // more than half again faster or slower is not a join: tap from earlier
            if (!(was > 0) || !(scale > 0.66 && scale < 1.5))
                return { ok: false, reason: "tooFar" };
            for (let b = leadFrom; b < from; b++)
                if (!show.holds.has(b)) durations[b] = durations[b]! * scale;
            start = { kind: "leadIn", from: leadFrom, to: from };
        }
    }

    // ---- how many counts it times
    let count = onsets.length;
    let extraTaps = 0;
    let endTap: number | null = null;
    if (show.range) {
        const room = show.range.to - from;
        if (room < 2) return { ok: false, reason: "noRoom" };
        if (count > room) {
            // the first tap past the selection is where the next count landed; the rest only
            // confirm it
            endTap = onsets[room]!;
            extraTaps = count - room;
            count = room;
        }
    }
    const to = from + count;
    for (let i = 0; i < count - 1; i++)
        durations[from + i] = onsets[i + 1]! - onsets[i]!;

    // ---- the end join: the count after the take
    const last = from + count - 1;
    const predicted = endTap ?? onsets[count - 1]! + fitDurations[count - 1]!;
    let end: EndJoin;
    if (to < show.storedCount) {
        // where the next count is on the music now (a moved music offset moves it on the clock)
        const target =
            starts[to]! + (audioOffset ?? show.audioOffset) - show.audioOffset;
        if (Math.abs(predicted - target) <= tol) {
            durations[last] = target - onsets[count - 1]!;
            end = { kind: "stays", at: to };
        } else {
            durations[last] = predicted - onsets[count - 1]!;
            end = { kind: "moves", at: to, seconds: predicted - target };
        }
    } else {
        durations[last] = predicted - onsets[count - 1]!;
        end = { kind: "end" };
    }
    if (!(durations[last]! > 0)) durations[last] = fitDurations[count - 1]!;

    // ---- holds and tempo points: the take's own inside its span, the show's outside it
    const holds = new Set([...show.holds].filter((b) => b < from || b >= to));
    for (const i of fit.holds) if (i < count) holds.add(from + i);
    const changes = new Set(
        [...show.changes].filter((b) => b <= from || b >= to),
    );
    for (const i of fit.changes) if (i < count) changes.add(from + i);
    changes.add(from);
    // the stretch after the take keeps its own shape; the lead-in is a stretch of its own
    if (to < show.storedCount) changes.add(to);
    if (start.kind === "leadIn") changes.add(start.from);
    changes.delete(0);

    return {
        ok: true,
        plan: {
            fit,
            from,
            to,
            durations,
            holds,
            changes,
            audioOffset,
            start,
            end,
            extraTaps,
        },
    };
}

/** The count (spec beat ≥ 1) that `time` falls in, a start within `tol` after it counting */
function countAt(starts: readonly number[], time: number, tol: number): number {
    let at = 1;
    for (let b = 1; b < starts.length - 1; b++)
        if (starts[b]! <= time + tol) at = b;
    return at;
}

/** The count (spec beat ≥ 1) whose start is nearest `time` */
function nearestCount(starts: readonly number[], time: number): number {
    let best = 1;
    for (let b = 1; b < starts.length - 1; b++)
        if (Math.abs(starts[b]! - time) < Math.abs(starts[best]! - time))
            best = b;
    return best;
}
