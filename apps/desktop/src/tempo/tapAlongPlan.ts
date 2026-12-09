/**
 * Tap along (fork #1555): what a take writes. Pure, so it can be tested without the app.
 *
 * A take is the taps made while the music played, as times on the show's clock (seconds from
 * count 1, the clock playback runs on). `fitTaps` turns them into counts; this places those counts
 * in the show and says how the take joins the counts around it:
 *
 * - **Where it starts.** With counts selected, the first tap is the first selected count. Else, a
 *   take begun at the start of the show makes the first tap count 1, and the music moves so that
 *   count 1 lands on it (the music offset). Anywhere else the first tap is the count nearest it.
 * - **The start join.** A first tap close to where its count already was (within the tolerance)
 *   pins to it, and nothing before the take moves. Further off, the measure before the take is
 *   re-spaced to meet the first tap, and the review says so.
 * - **The end join.** The count after the take stays where it was on the music when the take
 *   ends close to it; otherwise it, and every count after it, moves with the take.
 * - A take never adds or removes counts: it changes when counts happen, not how many there are.
 *   With counts selected, taps past the selection only judge the end join.
 */
import { startsOf } from "./tempoMath";
import { DOUBLE_RATIO, fitTaps, type FollowTaps, type TapFit } from "./tapFit";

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
    /** Play started the take as a hold ("Pressing Play is: A hold"), not H pressed right after */
    playHeld?: boolean;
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
    /**
     * After an intro: how far (s, positive: it was late) the first tap was moved onto the beat
     * the taps after it put count 1 on, or null. Undone with `keepAsTapped` 0
     */
    firstTapMoved: number | null;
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
    // A hold from Play at the show start (council, 2026-12-08): the wait before the first tap
    // (applause, an intro) goes before the show, not into count 1. Play's moment drops out, the
    // first tap is count 1 and the music moves to meet it. Mid-show, the hold is a fermata
    const intro = hasIntro(take, show.range !== null);
    const playAt = take.taps[0] ?? 0;
    let taps = (intro ? take.taps.slice(1) : take.taps).map((t, i) =>
        i === 0 && take.firstExact && !intro ? t : t - take.lag,
    );
    const holdTaps = intro
        ? new Set([...take.holdTaps].filter((i) => i > 0).map((i) => i - 1))
        : take.holdTaps;
    // the first tap after an intro is late by however long it took to hear the music begin;
    // count 1 is read from the steady taps after it
    let firstTapMoved: number | null = null;
    if (intro)
        ({ taps, moved: firstTapMoved } = withDownbeat(
            taps,
            holdTaps,
            options.keepAsTapped,
        ));
    if (taps.length < 3) return { ok: false, reason: "tooFew" };
    const fit = fitTaps(
        { taps, holdTaps },
        {
            follow: options.follow,
            gapReadings: options.gapReadings,
            keepAsTapped: options.keepAsTapped,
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
    else if (atShowStart) from = 1;
    else from = nearestCount(starts, onsets[0]!);
    if (from < 1) from = 1;

    if (from === 1) {
        // the first tap is count 1: the music moves so count 1 lands on it. After a hold from
        // Play, a first tap closer to Play than half a count is count 1 tapped a little late (you
        // can't hear the first beat coming), not an intro: the music stays, so taking a lined-up
        // start again doesn't cut a little more off it each time
        if (intro && onsets[0]! - playAt < medianGap(onsets) / 2)
            onsets[0] = playAt;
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
            firstTapMoved,
        },
    };
}

/**
 * Whether a take has an intro (council, 2026-12-08): Play started it as a hold at the show start,
 * with no counts selected. The wait before the first tap goes before the show, and Play's moment
 * isn't a count. The planner, the store (how many taps make a take) and the live count share it
 */
export function hasIntro(
    take: Pick<
        TapAlongTake,
        "fromShowStart" | "firstExact" | "playHeld" | "holdTaps"
    >,
    selected: boolean,
): boolean {
    return (
        !selected &&
        take.fromShowStart &&
        !!take.firstExact &&
        !!take.playHeld &&
        take.holdTaps.has(0)
    );
}

/** How late (s) the first tap after an intro may be and still be count 1, answered late */
const REACTION = 0.35;
/** A first tap this close (s) to where the taps after it put count 1 is on the beat */
const ON_BEAT = 0.03;

/** Indices in `set` from `n` on, counted from `n` */
const shift = (set: ReadonlySet<number> | undefined, n: number) =>
    new Set([...(set ?? [])].filter((i) => i >= n).map((i) => i - n));

/**
 * After an intro, the first tap is count 1 heard and answered, so it's late; the counts after
 * it are anticipated and land on the beat. Where those put count 1 (one count before count 2)
 * replaces a first tap that's a little early, late by a reaction, or so late it would read as a
 * double tap on count 2 (with nothing before it, it can't be one). `moved` is how far it moved
 * (s, positive: it was late), so the review can show it and undo it (`keepAsTapped` 0).
 *
 * Left as tapped: count 1 held (H on the first tap: it starts there), a first chord held longer
 * than a count, a fix in the first counts (nothing steady to read from), or undone in the review.
 */
function withDownbeat(
    taps: number[],
    holdTaps: ReadonlySet<number>,
    keepAsTapped: ReadonlySet<number> | undefined,
): { taps: number[]; moved: number | null } {
    const asTapped = { taps, moved: null };
    if (taps.length < 3 || holdTaps.has(0) || keepAsTapped?.has(0))
        return asTapped;
    const heldTwo = holdTaps.has(1);
    let countTwo: number;
    let count: number;
    if (taps.length < 4) {
        // too few to fit: the one gap after count 2 is the count
        if (heldTwo) return asTapped;
        countTwo = taps[1]!;
        count = taps[2]! - taps[1]!;
    } else {
        const rest = fitTaps(
            { taps: taps.slice(1), holdTaps: shift(holdTaps, 1) },
            { follow: "loose", keepAsTapped: shift(keepAsTapped, 1) },
        );
        if (rest.onsets.length < 3 || rest.fixes.some((f) => f.count < 3))
            return asTapped;
        countTwo = rest.onsets[0]!;
        // count 2 held: count 1 is as long as the count after the hold
        count = rest.durations[heldTwo ? 1 : 0]!;
    }
    if (!(count > 0)) return asTapped;
    const downbeat = countTwo - count;
    const off = taps[0]! - downbeat;
    const answered =
        off <= Math.min(REACTION, 0.95 * count) ||
        taps[1]! - taps[0]! < DOUBLE_RATIO * count;
    // within ordinary tapping jitter it's on the beat already: nothing to move or show
    if (off < -0.25 * count || !answered || Math.abs(off) < ON_BEAT)
        return asTapped;
    return { taps: [downbeat, ...taps.slice(1)], moved: off };
}

/** The typical time between counts in a take */
function medianGap(onsets: readonly number[]): number {
    const gaps = onsets
        .slice(1)
        .map((t, i) => t - onsets[i]!)
        .sort((a, b) => a - b);
    return gaps[Math.floor(gaps.length / 2)] ?? 0;
}

/** The count (spec beat ≥ 1) whose start is nearest `time` */
function nearestCount(starts: readonly number[], time: number): number {
    let best = 1;
    for (let b = 1; b < starts.length - 1; b++)
        if (Math.abs(starts[b]! - time) < Math.abs(starts[best]! - time))
            best = b;
    return best;
}
