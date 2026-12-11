// cspell:ignore Kalman iois adjugate
/**
 * Tempo mode: Tap along. Turns a take (tap times on the music's clock) into counts the show can
 * store: a length for every count, the holds, and where tempo points start. Durations stay the
 * only timing truth (ADR 0007); the lane reads the shapes back from them (tempoShape.ts).
 *
 * The fit works on where the taps land, not on the gaps between them, so it never drifts:
 * 1. Clean up: drop double taps, fill in missed taps, read long silences as holds.
 * 2. Estimate how unsteady the tapping is (the tap jitter).
 * 3. Explain each run between holds:
 *    - One tempo: one steady tempo from the first tap to the last;
 *    - Loosely: a few steady stretches and ramps, chosen by a penalized dynamic programme, each
 *      written as the exact lane shape whose ends land on the taps;
 *    - Closely: every count leans toward its tap (a Kalman smoother), one uneven stretch per run.
 *
 * Times are seconds; tempos are counts per minute (the take's own counts, whatever the meter).
 */
import { MAX_COUNT_SECONDS, MIN_COUNT_SECONDS } from "./tempoMath";
import { curveAt, rampTempos } from "./tempoShape";

/** How closely the counts follow the taps */
export type FollowTaps = "one" | "loose" | "close";

export interface TapTake {
    /** Tap times in seconds on the music's clock, ascending. Tap i is the start of count i of the take. */
    taps: readonly number[];
    /** Tap indices where the Hold key was used: the count that starts at that tap is a hold lasting until the next tap. */
    holdTaps?: ReadonlySet<number>;
}

export interface TapFitOptions {
    follow: FollowTaps;
    /** Gap readings the user chose in review, keyed by the tap index before the gap: "hold" or "missed" (fill in counts). Unlisted gaps use the fit's own reading. */
    gapReadings?: ReadonlyMap<number, "hold" | "missed">;
    /** Tap indices whose automatic fix (filled-in missed tap / dropped double tap) the user undid. */
    keepAsTapped?: ReadonlySet<number>;
    /** The first tap is exact (Play's own moment): a double tap on it drops the other tap */
    firstExact?: boolean;
}

/**
 * A fix the clean-up made on its own, each one undoable with `keepAsTapped`:
 * - "filled": a count filled in for a missed tap. `tap` is the tap before the gap, `count` the
 *   filled count, `time` where it starts as cleaned (before fitting).
 * - "dropped": a double tap left out. `tap` is the dropped tap, `count` the count it fell in,
 *   `time` the dropped tap's time.
 */
export interface TapFix {
    tap: number;
    kind: "filled" | "dropped";
    count: number;
    time: number;
}

/**
 * A long silence (not made with the Hold key) and how it was read. `tap` is the tap before it,
 * `count` that tap's count, `seconds` the silence as tapped. `missedCounts` is how many counts were
 * filled in (0 for a hold, or when the fill was undone with `keepAsTapped`).
 */
export interface TapGap {
    tap: number;
    count: number;
    seconds: number;
    missedCounts: number;
    reading: "hold" | "missed";
}

export interface TapFit {
    /** Start of every count of the take, music seconds. */
    onsets: number[];
    /** Seconds per count, same length as onsets. The last one is extrapolated from the tempo before it (the caller may snap it to an existing count). */
    durations: number[];
    /** Count indices (into onsets) that are holds. */
    holds: Set<number>;
    /** Count indices where a tempo point starts (always includes 0; never inside a hold's run except right after it). */
    changes: Set<number>;
    fixes: TapFix[];
    gaps: TapGap[];
    /** Estimated tap jitter, seconds. */
    sigma: number;
    /** For the review summary: number of tempo changes found (points after the first, not counting holds). */
    tempoChanges: number;
    /** The count each tap became, by tap index; -1 for a dropped double tap. */
    countOfTap: number[];
}

/** Fewer taps than this make no fit: "Tap at least 3 counts" */
export const MIN_TAPS = 3;
/** Loosely: about the true number of tempo points on the synthetic set (algorithm.md) */
export const LOOSE_DETAIL = 0.15;
/** An interval this short against the ones around it is a double tap */
const DOUBLE_RATIO = 0.45;
/** A silence this many counts long or more is a gap: missed taps or a hold */
const GAP_RATIO = 1.6;
/** A gap within this share of a whole number of counts (2 to 4) is read as missed taps */
const WHOLE_TOLERANCE = 0.12;
const MAX_MISSED_COUNTS = 4;
/** The least tap jitter assumed (s): keeps a very careful take from splitting at every wobble */
const MIN_SIGMA = 0.008;
/** Closely: how much the count length may wander from one count to the next */
const CLOSE_WANDER = 0.012;
/** A ramp's curve is searched within this range (the lane reads up to ±4) */
const CURVE_SEARCH = 3;
const MIN_BPM = 60 / MAX_COUNT_SECONDS;
const MAX_BPM = 60 / MIN_COUNT_SECONDS;

const median = (xs: readonly number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    if (s.length === 0) return NaN;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const clampCount = (seconds: number) =>
    Math.min(MAX_COUNT_SECONDS, Math.max(MIN_COUNT_SECONDS, seconds));

const emptyFit = (taps: number): TapFit => ({
    onsets: [],
    durations: [],
    holds: new Set(),
    changes: new Set(),
    fixes: [],
    gaps: [],
    sigma: 0,
    tempoChanges: 0,
    countOfTap: Array<number>(taps).fill(-1),
});

// ---- 1. clean up ------------------------------------------------------------------------

/** The take as counts, after clean-up */
export interface CleanTake {
    /** Start of each count as tapped (filled-in counts spaced evenly through their gap) */
    times: number[];
    /** Counts filled in for missed taps: not tapped, so the fit doesn't lean on them */
    filled: boolean[];
    /** Counts that are holds, lasting until the next count's tap */
    holds: Set<number>;
    countOfTap: number[];
    fixes: TapFix[];
    gaps: TapGap[];
}

/**
 * Drop double taps, fill in missed taps and read long silences as holds. Every decision is a
 * visible fix or gap the user can change (`keepAsTapped`, `gapReadings`).
 */
export function cleanTake(
    take: TapTake,
    options: Omit<TapFitOptions, "follow"> = {},
): CleanTake {
    const keep = options.keepAsTapped ?? new Set<number>();
    const held = new Set(take.holdTaps ?? []);
    const fixes: TapFix[] = [];
    let pts = take.taps.map((time, tap) => ({ time, tap }));
    const dropped: { tap: number; time: number; after: number }[] = [];
    // The interval after a Hold key tap is a hold, never a reference for the tempo
    const intervals = () => pts.slice(1).map((p, i) => p.time - pts[i]!.time);
    const isHoldInterval = (i: number) => held.has(pts[i]!.tap);
    /** The usual interval around `i`: the median of the 8 nearest, skipping some */
    const localAt = (
        iois: readonly number[],
        i: number,
        skip: (j: number) => boolean,
    ) => {
        const near: number[] = [];
        for (
            let d = 1;
            near.length < 8 && (i - d >= 0 || i + d < iois.length);
            d++
        )
            for (const j of [i - d, i + d])
                if (j >= 0 && j < iois.length && !skip(j)) near.push(iois[j]!);
        return median(near);
    };

    // Double taps: an interval under 45% of the usual one. Drop the tap that leaves the better grid.
    const allowed = new Set<string>();
    for (let pass = 0; pass < take.taps.length; pass++) {
        const iois = intervals();
        let changed = false;
        for (let i = 0; i < iois.length; i++) {
            if (isHoldInterval(i)) continue;
            const ref = localAt(iois, i, isHoldInterval);
            if (!(iois[i]! < DOUBLE_RATIO * ref)) continue;
            const pair = `${pts[i]!.tap}:${pts[i + 1]!.tap}`;
            if (allowed.has(pair)) continue;
            let dropNext =
                i + 2 >= pts.length
                    ? true
                    : i === 0
                      ? (options.firstExact ?? false)
                      : Math.abs(pts[i + 2]!.time - pts[i]!.time - ref) <
                        Math.abs(pts[i + 1]!.time - pts[i - 1]!.time - ref);
            // Hold pressed right after a tap holds that tap's count: keep the tap, move the hold to it
            if (held.has(pts[i + 1]!.tap)) dropNext = true;
            const drop = dropNext ? i + 1 : i;
            const gone = pts[drop]!;
            if (keep.has(gone.tap)) {
                allowed.add(pair);
                continue;
            }
            if (held.has(gone.tap)) held.add(pts[dropNext ? i : i + 1]!.tap);
            held.delete(gone.tap);
            dropped.push({
                tap: gone.tap,
                time: gone.time,
                after: pts[dropNext ? i : Math.max(0, i - 1)]!.tap,
            });
            pts = pts.filter((_, k) => k !== drop);
            changed = true;
            break;
        }
        if (!changed) break;
    }

    // Long silences: missed taps (close to a whole number of counts) or holds
    const iois = intervals();
    const times: number[] = [];
    const filled: boolean[] = [];
    const holds = new Set<number>();
    const gaps: TapGap[] = [];
    const countOfTap = Array<number>(take.taps.length).fill(-1);
    /** An interval much longer than its neighbours, or a hold: grids around a gap stop there */
    const isGap = (j: number) => {
        if (isHoldInterval(j)) return true;
        const around = iois
            .slice(Math.max(0, j - 4), j + 5)
            .filter((_, k) => k !== Math.min(4, j));
        return iois[j]! > 1.5 * median(around);
    };
    /** Least-squares line through taps lo..hi (index to time): its value at x, and its slope */
    const line = (lo: number, hi: number) => {
        let mx = 0;
        let my = 0;
        for (let k = lo; k <= hi; k++) {
            mx += k;
            my += pts[k]!.time;
        }
        mx /= hi - lo + 1;
        my /= hi - lo + 1;
        let sxy = 0;
        let sxx = 0;
        for (let k = lo; k <= hi; k++) {
            sxy += (k - mx) * (pts[k]!.time - my);
            sxx += (k - mx) ** 2;
        }
        const slope = sxx > 0 ? sxy / sxx : NaN;
        return { at: (x: number) => my + slope * (x - mx), slope };
    };
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        countOfTap[p.tap] = times.length;
        times.push(p.time);
        filled.push(false);
        if (i === pts.length - 1) break; // a hold needs a tap after it to end
        if (held.has(p.tap)) {
            holds.add(times.length - 1);
            continue;
        }
        const ioi = iois[i]!;
        const ref = localAt(iois, i, isGap);
        let r = ioi / ref;
        let readings = [r];
        if (r >= GAP_RATIO - 0.1) {
            // Compare the grid of up to 4 taps before with up to 4 after (averages out jitter).
            // A missed tap right at a tempo jump is at the tempo before or after it.
            let lo = i;
            let hi = i + 1;
            while (lo > Math.max(0, i - 3) && !isGap(lo - 1)) lo--;
            while (hi < Math.min(pts.length - 1, i + 4) && !isGap(hi)) hi++;
            if (i - lo >= 2 && hi - (i + 1) >= 2) {
                const before = line(lo, i);
                const after = line(i + 1, hi);
                const gap = after.at(i + 1) - before.at(i);
                const refNoGap = localAt(iois, i, (j) => j !== i && isGap(j));
                readings = [
                    ioi / refNoGap,
                    gap / before.slope,
                    gap / after.slope,
                ];
                r = gap / ((before.slope + after.slope) / 2);
            }
        }
        const chosen = options.gapReadings?.get(p.tap);
        if (!(r >= GAP_RATIO) && chosen === undefined) continue;
        const whole = readings
            .map((x) => Math.round(x))
            .find(
                (m, k) =>
                    m >= 2 &&
                    m <= MAX_MISSED_COUNTS &&
                    Math.abs(readings[k]! - m) <= WHOLE_TOLERANCE * m,
            );
        const reading = chosen ?? (whole !== undefined ? "missed" : "hold");
        const count = times.length - 1;
        if (reading === "hold") {
            holds.add(count);
            gaps.push({
                tap: p.tap,
                count,
                seconds: ioi,
                missedCounts: 0,
                reading,
            });
            continue;
        }
        const m = keep.has(p.tap)
            ? 1
            : (whole ?? Math.max(2, Math.round(Number.isFinite(r) ? r : 2)));
        for (let k = 1; k < m; k++) {
            const time = p.time + (ioi * k) / m;
            fixes.push({
                tap: p.tap,
                kind: "filled",
                count: times.length,
                time,
            });
            times.push(time);
            filled.push(true);
        }
        gaps.push({
            tap: p.tap,
            count,
            seconds: ioi,
            missedCounts: m - 1,
            reading,
        });
    }
    for (const d of dropped)
        fixes.push({
            tap: d.tap,
            kind: "dropped",
            count: Math.max(0, countOfTap[d.after] ?? 0),
            time: d.time,
        });
    fixes.sort((a, b) => a.time - b.time);
    return { times, filled, holds, countOfTap, fixes, gaps };
}

// ---- 2. tap jitter ----------------------------------------------------------------------

/**
 * How unsteady the tapping is (s), from second differences of tap times: for independent jitter
 * they spread by √6 σ. Robust (a median), so a tempo change or a fix barely moves it.
 */
export function tapJitter(take: CleanTake): number {
    const d2: number[] = [];
    const { times, filled, holds } = take;
    for (let i = 1; i + 1 < times.length; i++) {
        if (filled[i - 1] || filled[i] || filled[i + 1]) continue;
        if (holds.has(i - 1) || holds.has(i)) continue;
        d2.push(times[i + 1]! - 2 * times[i]! + times[i - 1]!);
    }
    if (d2.length < 3) return MIN_SIGMA;
    const mid = median(d2);
    const mad = median(d2.map((x) => Math.abs(x - mid)));
    return Math.max(MIN_SIGMA, (1.4826 * mad) / Math.sqrt(6));
}

// ---- 3. Loosely: pieces ------------------------------------------------------------------

/** A count's tap as the fit sees it: count `c` at time `y`, weight 0 for a filled-in count */
interface Observed {
    c: number;
    y: number;
    w: number;
}

/** A run of counts explained by one piece: observations a..b, a line (steady) or a parabola (ramp) */
interface Piece {
    a: number;
    b: number;
    degree: 1 | 2;
}

/** Solve the normal equations in place; null when they're singular */
function solve(A: number[][]): number[] | null {
    const m = A.length;
    for (let col = 0; col < m; col++) {
        let piv = col;
        for (let r = col + 1; r < m; r++)
            if (Math.abs(A[r]![col]!) > Math.abs(A[piv]![col]!)) piv = r;
        [A[col], A[piv]] = [A[piv]!, A[col]!];
        if (Math.abs(A[col]![col]!) < 1e-12) return null;
        for (let r = 0; r < m; r++) {
            if (r === col) continue;
            const f = A[r]![col]! / A[col]![col]!;
            for (let c = col; c <= m; c++) A[r]![c]! -= f * A[col]![c]!;
        }
    }
    return A.map((row, r) => row[m]! / row[r]!);
}

/** Weighted least-squares polynomial of degree 1 or 2: its coefficients */
function polyFit(
    xs: readonly number[],
    ys: readonly number[],
    ws: readonly number[],
    degree: 1 | 2,
): number[] | null {
    const m = degree + 1;
    const A = Array.from({ length: m }, () => Array<number>(m + 1).fill(0));
    for (let i = 0; i < xs.length; i++) {
        const p = [1, xs[i]!, xs[i]! * xs[i]!];
        for (let r = 0; r < m; r++) {
            for (let c = 0; c < m; c++) A[r]![c]! += ws[i]! * p[r]! * p[c]!;
            A[r]![m]! += ws[i]! * p[r]! * ys[i]!;
        }
    }
    return solve(A);
}

/**
 * Least-squares residual from running moment sums (`S[p]` = Σ w xᵖ, `T[p]` = Σ w xᵖ y), solved in
 * closed form: this runs for every pair of counts. Too few taps to fit means a perfect fit.
 */
function residual(
    S: readonly number[],
    T: readonly number[],
    Syy: number,
    degree: 1 | 2,
): number {
    const [s0, s1, s2, s3, s4] = S as [number, number, number, number, number];
    const [t0, t1, t2] = T as [number, number, number];
    if (degree === 1) {
        const det = s0 * s2 - s1 * s1;
        if (!(Math.abs(det) > 1e-12 * s0 * s2)) return 0;
        const fit = (t0 * (t0 * s2 - s1 * t1) + t1 * (s0 * t1 - s1 * t0)) / det;
        return Math.max(0, Syy - fit);
    }
    // the symmetric 3×3 system by its adjugate
    const a00 = s2 * s4 - s3 * s3;
    const a01 = s2 * s3 - s1 * s4;
    const a02 = s1 * s3 - s2 * s2;
    const a11 = s0 * s4 - s2 * s2;
    const a12 = s1 * s2 - s0 * s3;
    const a22 = s0 * s2 - s1 * s1;
    const det = s0 * a00 + s1 * a01 + s2 * a02;
    if (!(Math.abs(det) > 1e-12 * s0 * s2 * s4)) return 0;
    const fit =
        (t0 * (a00 * t0 + a01 * t1 + a02 * t2) +
            t1 * (a01 * t0 + a11 * t1 + a12 * t2) +
            t2 * (a02 * t0 + a12 * t1 + a22 * t2)) /
        det;
    return Math.max(0, Syy - fit);
}

/**
 * The pieces that explain a run best: each costs its misfit (in units of the jitter) plus a
 * penalty per number it needs, so a stretch splits only when the taps really change. O(N²).
 */
function segmentRun(
    obs: readonly Observed[],
    sigma: number,
    penalty: number,
): Piece[] {
    const N = obs.length;
    if (N < 2) return [];
    const best = Array<number>(N).fill(Infinity);
    const prev = Array<{ a: number; degree: 1 | 2 }>(N);
    best[0] = 0;
    // x in 64-count units and y less the usual interval keep the sums well conditioned
    const p0 = median(
        obs
            .slice(1)
            .map((o, i) => (o.y - obs[i]!.y) / Math.max(1, o.c - obs[i]!.c)),
    );
    for (let a = 0; a < N - 1; a++) {
        if (!Number.isFinite(best[a]!)) continue;
        const S = Array<number>(5).fill(0);
        const T = Array<number>(3).fill(0);
        let Syy = 0;
        let tapped = 0;
        for (let b = a; b < N; b++) {
            const o = obs[b]!;
            const x = (o.c - obs[a]!.c) / 64;
            const y = o.y - obs[a]!.y - (o.c - obs[a]!.c) * p0;
            if (o.w > 0) tapped++;
            let xp = 1;
            for (let k = 0; k < 5; k++) {
                S[k]! += o.w * xp;
                if (k < 3) T[k]! += o.w * xp * y;
                xp *= x;
            }
            Syy += o.w * y * y;
            if (b === a) continue;
            const steady =
                best[a]! + residual(S, T, Syy, 1) / sigma ** 2 + 2 * penalty;
            if (steady < best[b]!) {
                best[b] = steady;
                prev[b] = { a, degree: 1 };
            }
            // a ramp needs at least 5 real taps
            if (tapped >= 5) {
                const ramp =
                    best[a]! +
                    residual(S, T, Syy, 2) / sigma ** 2 +
                    3 * penalty;
                if (ramp < best[b]!) {
                    best[b] = ramp;
                    prev[b] = { a, degree: 2 };
                }
            }
        }
    }
    const pieces: Piece[] = [];
    for (let b = N - 1; b > 0; ) {
        const p = prev[b]!;
        pieces.unshift({ a: p.a, b, degree: p.degree });
        b = p.a;
    }
    return pieces;
}

/** Golden-section search for the low point of `f` on [lo, hi] */
function golden(
    f: (x: number) => number,
    lo: number,
    hi: number,
    iterations = 40,
) {
    const g = (Math.sqrt(5) - 1) / 2;
    let a = lo;
    let b = hi;
    let c = b - g * (b - a);
    let d = a + g * (b - a);
    let fc = f(c);
    let fd = f(d);
    for (let i = 0; i < iterations; i++) {
        if (fc < fd) {
            b = d;
            d = c;
            fd = fc;
            c = b - g * (b - a);
            fc = f(c);
        } else {
            a = c;
            c = d;
            fc = fd;
            d = a + g * (b - a);
            fd = f(d);
        }
    }
    return (a + b) / 2;
}

/**
 * The end tempo of a ramp from `from` over `n` counts that lasts exactly `seconds` (Newton's
 * method, kept inside a shrinking bracket), or null when no tempo in range does
 */
function rampTo(
    n: number,
    from: number,
    curve: number,
    seconds: number,
): number | null {
    // how far along the ramp each count is, as rampTempos has it
    const u = Array.from({ length: n }, (_, i) =>
        curveAt(n <= 1 ? 0 : i / (n - 1), curve),
    );
    const length = (to: number) => {
        let s = 0;
        for (const x of u) s += 60 / (from + (to - from) * x);
        return s;
    };
    let lo = MIN_BPM;
    let hi = MAX_BPM;
    if (length(lo) < seconds || length(hi) > seconds) return null;
    let to = Math.min(hi, Math.max(lo, (120 * n) / seconds - from));
    for (let i = 0; i < 60; i++) {
        let s = 0;
        let slope = 0;
        for (const x of u) {
            const b = from + (to - from) * x;
            s += 60 / b;
            slope -= (60 * x) / (b * b);
        }
        const off = s - seconds;
        if (Math.abs(off) < 1e-12) break;
        // the ramp gets shorter as its end tempo rises
        if (off > 0) lo = to;
        else hi = to;
        let next = to - off / slope;
        if (!(next > lo && next < hi)) next = (lo + hi) / 2;
        if (Math.abs(next - to) < 1e-12) return next;
        to = next;
    }
    return to;
}

/** A piece written as a lane shape: the tempo of each of its counts */
type Written =
    | { kind: "steady"; bpms: number[] }
    | { kind: "ramp"; from: number; to: number; curve: number; bpms: number[] };

/**
 * The exact lane shape for a piece of `n` counts that starts at `t0` and ends at `t1`: steady, or a
 * ramp whose counts add up to the span exactly, with its start tempo chosen to land on the taps. A
 * curve only when it beats a straight ramp by more than the penalty for one more number.
 */
function writePiece(
    obs: readonly Observed[],
    c0: number,
    n: number,
    t0: number,
    t1: number,
    degree: 1 | 2,
    sigma: number,
    penalty: number,
): Written {
    const span = t1 - t0;
    const misfit = (bpms: readonly number[]) => {
        let at = t0;
        const onsets = [at];
        for (const b of bpms) onsets.push((at += 60 / b));
        let s = 0;
        for (const o of obs) s += o.w * (onsets[o.c - c0]! - o.y) ** 2;
        return s;
    };
    const bpm = (60 * n) / span;
    const steady: Written = {
        kind: "steady",
        bpms: Array<number>(n).fill(bpm),
    };
    if (degree === 1 || n < 3) return steady;
    const ramp = (curve: number) => {
        const cost = (from: number) => {
            const to = rampTo(n, from, curve, span);
            return to === null
                ? Infinity
                : misfit(rampTempos(n, from, to, curve));
        };
        const from = golden(
            cost,
            Math.max(MIN_BPM, bpm * 0.6),
            Math.min(MAX_BPM, bpm * 1.6),
            32,
        );
        const to = rampTo(n, from, curve, span);
        if (to === null) return null;
        const bpms = rampTempos(n, from, to, curve);
        return {
            written: { kind: "ramp", from, to, curve, bpms } as Written,
            sse: misfit(bpms),
        };
    };
    let best: { written: Written; sse: number } = {
        written: steady,
        sse: misfit(steady.bpms),
    };
    const straight = ramp(0);
    if (straight && straight.sse < best.sse) best = straight;
    const curve = golden(
        (c) => ramp(c)?.sse ?? Infinity,
        -CURVE_SEARCH,
        CURVE_SEARCH,
        20,
    );
    if (Math.abs(curve) > 0.15) {
        const curved = ramp(curve);
        if (curved && (best.sse - curved.sse) / sigma ** 2 > penalty)
            best = curved;
    }
    return best.written;
}

/** The runs of counts between holds; a hold is the last count of its run */
function runsOf(take: CleanTake): Observed[][] {
    const runs: Observed[][] = [];
    let run: Observed[] = [];
    take.times.forEach((y, c) => {
        run.push({ c, y, w: take.filled[c] ? 0 : 1 });
        if (take.holds.has(c)) {
            runs.push(run);
            run = [];
        }
    });
    if (run.length) runs.push(run);
    return runs;
}

interface Timing {
    /** Tempo of every count but the last; holds are NaN (their length is in `holdSeconds`) */
    bpms: number[];
    holdSeconds: Map<number, number>;
    start: number;
    changes: Set<number>;
    /** The last count's tempo, carrying on the shape before it */
    lastBpm: number;
}

function fitLoose(take: CleanTake, sigma: number): Timing {
    const counts = take.times.length;
    const penalty = Math.log(Math.max(8, counts)) / LOOSE_DETAIL;
    const bpms = Array<number>(counts).fill(NaN);
    const holdSeconds = new Map<number, number>();
    const changes = new Set<number>([0]);
    let start = take.times[0]!;
    let prevEnd: { c: number; t: number } | null = null;
    let lastBpm = NaN;
    let lastWritten: Written | null = null;
    const runs = runsOf(take);
    runs.forEach((o, r) => {
        const pieces = segmentRun(o, sigma, penalty);
        // Where each piece says a count is
        const predict = (p: Piece, j: number) => {
            const span = Math.max(1, o[p.b]!.c - o[p.a]!.c);
            const xs: number[] = [];
            const ys: number[] = [];
            const ws: number[] = [];
            for (let k = p.a; k <= p.b; k++) {
                xs.push((o[k]!.c - o[p.a]!.c) / span);
                ys.push(o[k]!.y);
                ws.push(o[k]!.w);
            }
            const beta = polyFit(xs, ys, ws, p.degree) ??
                polyFit(xs, ys, ws, 1) ?? [ys[0]!, ys[ys.length - 1]! - ys[0]!];
            const x = (o[j]!.c - o[p.a]!.c) / span;
            return beta[0]! + beta[1]! * x + (beta[2] ?? 0) * x * x;
        };
        // Boundary times: where the pieces on both sides agree (their average)
        const T: number[] = [];
        if (pieces.length === 0) T.push(o[0]!.y);
        pieces.forEach((p, k) => {
            if (k === 0) T.push(predict(p, p.a));
            const right = pieces[k + 1];
            T.push(
                right
                    ? (predict(p, p.b) + predict(right, right.a)) / 2
                    : predict(p, p.b),
            );
        });
        if (r === 0) start = T[0]!;
        if (prevEnd) {
            holdSeconds.set(prevEnd.c, T[0]! - prevEnd.t);
            changes.add(prevEnd.c + 1);
            // The lane reads a hold as the count before it, which would bend a ramp ending
            // there: the hold gets a point of its own
            if (lastWritten?.kind === "ramp") changes.add(prevEnd.c);
        }
        pieces.forEach((p, k) => {
            const c0 = o[p.a]!.c;
            const n = o[p.b]!.c - c0;
            const w = writePiece(
                o.slice(p.a, p.b + 1),
                c0,
                n,
                T[k]!,
                T[k + 1]!,
                p.degree,
                sigma,
                penalty,
            );
            w.bpms.forEach((b, i) => (bpms[c0 + i] = b));
            changes.add(c0);
            lastWritten = w;
        });
        const last = o[o.length - 1]!;
        prevEnd = { c: last.c, t: T[T.length - 1]! };
        // The count after the last tap carries on the last shape: a ramp's curve continues, so
        // the lane reads the stretch back as the same ramp one count longer
        const w = lastWritten as Written | null;
        if (r === runs.length - 1 && w)
            lastBpm =
                pieces.length && w.kind === "ramp"
                    ? w.from +
                      (w.to - w.from) *
                          curveAt(w.bpms.length / (w.bpms.length - 1), w.curve)
                    : w.bpms[w.bpms.length - 1]!;
    });
    if (!Number.isFinite(lastBpm))
        lastBpm = [...bpms].reverse().find((b) => Number.isFinite(b)) ?? 120;
    if (lastBpm < MIN_BPM || lastBpm > MAX_BPM) {
        // carrying on the ramp would leave the tempo range: the last count gets a point
        lastBpm = Math.min(MAX_BPM, Math.max(MIN_BPM, lastBpm));
        changes.add(counts - 1);
    }
    return { bpms, holdSeconds, start, changes, lastBpm };
}

// ---- One tempo ----------------------------------------------------------------------------

/**
 * One steady tempo: the first and last counts land on their taps. Holds keep their place: every
 * run between them starts on its first tap except the last, which ends on the last tap, and the
 * holds take up the difference.
 */
function fitOne(take: CleanTake): Timing {
    const { times, holds } = take;
    const counts = times.length;
    const runs: { s: number; e: number }[] = [];
    let s = 0;
    for (let c = 0; c < counts; c++)
        if (holds.has(c) || c === counts - 1) {
            runs.push({ s, e: c });
            s = c + 1;
        }
    let seconds = 0;
    let n = 0;
    for (const r of runs) {
        seconds += times[r.e]! - times[r.s]!;
        n += r.e - r.s;
    }
    const steps = times.slice(1).map((t, i) => t - times[i]!);
    const length = clampCount(n > 0 ? seconds / n : median(steps));
    const bpm = 60 / length;
    const bpms = Array<number>(counts).fill(bpm);
    const holdSeconds = new Map<number, number>();
    runs.forEach((r, k) => {
        const next = runs[k + 1];
        if (!next) return;
        const nextStart =
            k + 1 === runs.length - 1
                ? times[next.e]! - (next.e - next.s) * length
                : times[next.s]!;
        const end = (k === 0 ? times[0]! : times[r.s]!) + (r.e - r.s) * length;
        holdSeconds.set(r.e, nextStart - end);
        bpms[r.e] = NaN;
    });
    return {
        bpms,
        holdSeconds,
        start: times[0]!,
        changes: new Set([0]),
        lastBpm: bpm,
    };
}

// ---- Closely: Kalman smoother ------------------------------------------------------------

/**
 * How far apart (relative) the tempo just before and just after a point must be, read from the
 * taps on each side, for it to be a jump rather than part of a gradual change
 */
const JUMP_RATIO = 0.08;
/** Counts read on each side of a point to judge a jump */
const JUMP_WINDOW = 4;

/**
 * Least-squares line through (x, y), read at `at`: its value, and how much of the points' own
 * noise (as a multiple of it) is in that value
 */
function lineAt(xs: readonly number[], ys: readonly number[], at: number) {
    const n = xs.length;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
        sxx += (xs[i]! - mx) ** 2;
        sxy += (xs[i]! - mx) * (ys[i]! - my);
    }
    if (n < 2 || sxx === 0) return { value: my, spread: 1 / Math.sqrt(n) };
    return {
        value: my + (sxy / sxx) * (at - mx),
        spread: Math.sqrt(1 / n + (at - mx) ** 2 / sxx),
    };
}

/**
 * Where the tempo jumps (the count the new tempo starts on, and its count length). Candidates are
 * Loosely's points; each is judged on the taps themselves: a line through the tempos of the few
 * counts before it and one through the few after, both read at the point. A gradual change has
 * them meet; a jump leaves a gap. Closely keeps these sharp, so a sudden change isn't smoothed
 * into a gradual one.
 */
function jumpsOf(take: CleanTake, sigma: number): Map<number, number> {
    const loose = fitLoose(take, sigma);
    const { times, filled, holds } = take;
    /** Count k's tempo from its own taps, or null (a hold, a filled-in tap, past the end) */
    const tempoOf = (k: number) =>
        k < 0 ||
        k + 1 >= times.length ||
        holds.has(k) ||
        filled[k] ||
        filled[k + 1]
            ? null
            : 60 / (times[k + 1]! - times[k]!);
    const side = (from: number, step: number) => {
        const xs: number[] = [];
        const ys: number[] = [];
        for (let k = from, i = 0; i < JUMP_WINDOW; k += step, i++) {
            if (holds.has(k)) break;
            const t = tempoOf(k);
            if (t !== null) {
                xs.push(k);
                ys.push(t);
            }
        }
        return { xs, ys };
    };
    const jumps = new Map<number, number>();
    for (const c of loose.changes) {
        if (c === 0 || holds.has(c - 1) || holds.has(c)) continue;
        const before = side(c - 1, -1);
        const after = side(c, 1);
        if (before.xs.length < 2 || after.xs.length < 2) continue;
        const a = lineAt(before.xs, before.ys, c - 0.5);
        const b = lineAt(after.xs, after.ys, c - 0.5);
        // a count's tempo from two taps wobbles by about √2 σ over its length
        const noise = (t: number) => (t * Math.SQRT2 * sigma) / (60 / t);
        const wobble = Math.hypot(
            noise(a.value) * a.spread,
            noise(b.value) * b.spread,
        );
        const gap = Math.abs(b.value - a.value);
        if (gap / a.value > JUMP_RATIO && gap > 3 * wobble) {
            const bpm = loose.bpms[c] ?? loose.lastBpm;
            jumps.set(c, 60 / (Number.isFinite(bpm) ? bpm : b.value));
        }
    }
    return jumps;
}

/**
 * Every count leans toward its tap: a Kalman (RTS) smoother on where counts start, its state the
 * onset and the count length, the length free to wander a little each count. It smooths positions,
 * not intervals, so it doesn't drift. Holds restart it at the next tap, and a jump in tempo
 * (`jumpsOf`) restarts the count length there, so a sudden change stays sudden.
 */
function fitClose(take: CleanTake, sigma: number): Timing {
    const jumps = jumpsOf(take, sigma);
    const { times, filled, holds } = take;
    const n = times.length;
    const R = sigma * sigma;
    type State = { x: [number, number]; P: [number, number, number, number] };
    const fwd: State[] = [];
    const pred: State[] = [];
    const steps = times
        .slice(1)
        .map((t, i) => t - times[i]!)
        .filter((_, i) => !holds.has(i));
    const p0 = median(steps.length ? steps : [0.5]);
    let s: State = { x: [times[0]!, p0], P: [R, 0, 0, (0.1 * p0) ** 2] };
    for (let k = 0; k < n; k++) {
        const afterHold = k > 0 && holds.has(k - 1);
        const jumpTo = jumps.get(k);
        if (k > 0) {
            const Q = (CLOSE_WANDER * s.x[1]) ** 2;
            const [a, b, c, d] = s.P;
            s = afterHold
                ? { x: [times[k]!, s.x[1]], P: [R, 0, 0, d + Q] }
                : {
                      x: [s.x[0] + s.x[1], s.x[1]],
                      P: [a + b + c + d, b + d, c + d, d + Q],
                  };
            // a jump: the new count length starts from Loosely's, free to settle
            if (jumpTo !== undefined && !afterHold)
                s = {
                    x: [s.x[0], jumpTo],
                    P: [s.P[0], 0, 0, (0.1 * jumpTo) ** 2],
                };
        }
        pred.push(s);
        if (!filled[k] && !afterHold) {
            const [a, b, c, d] = s.P;
            const S = a + R;
            const K0 = a / S;
            const K1 = c / S;
            const e = times[k]! - s.x[0];
            s = {
                x: [s.x[0] + K0 * e, s.x[1] + K1 * e],
                P: [(1 - K0) * a, (1 - K0) * b, c - K1 * a, d - K1 * b],
            };
        }
        fwd.push(s);
    }
    // backward (RTS), not across holds
    const sm = fwd.map((f) => [...f.x] as [number, number]);
    for (let k = n - 2; k >= 0; k--) {
        // not across a hold, and not across a jump: each side keeps its own tempo
        if (holds.has(k) || jumps.has(k + 1)) continue;
        const f = fwd[k]!;
        const p = pred[k + 1]!;
        const [a, b, c, d] = f.P;
        const PF = [a + b, b, c + d, d];
        const [pa, pb, pc, pd] = p.P;
        const det = pa * pd - pb * pc;
        const inv = [pd / det, -pb / det, -pc / det, pa / det];
        const C = [
            PF[0]! * inv[0]! + PF[1]! * inv[2]!,
            PF[0]! * inv[1]! + PF[1]! * inv[3]!,
            PF[2]! * inv[0]! + PF[3]! * inv[2]!,
            PF[2]! * inv[1]! + PF[3]! * inv[3]!,
        ];
        const dx0 = sm[k + 1]![0] - p.x[0];
        const dx1 = sm[k + 1]![1] - p.x[1];
        sm[k] = [
            f.x[0] + C[0]! * dx0 + C[1]! * dx1,
            f.x[1] + C[2]! * dx0 + C[3]! * dx1,
        ];
    }
    const bpms = Array<number>(n).fill(NaN);
    const holdSeconds = new Map<number, number>();
    for (let k = 0; k + 1 < n; k++) {
        const length = sm[k + 1]![0] - sm[k]![0];
        if (holds.has(k)) holdSeconds.set(k, length);
        else bpms[k] = 60 / length;
    }
    const changes = new Set([0, ...jumps.keys()]);
    for (const h of holds) if (h + 1 < n) changes.add(h + 1);
    return {
        bpms,
        holdSeconds,
        start: sm[0]![0],
        changes,
        lastBpm: 60 / sm[n - 1]![1],
    };
}

// ---- the whole fit -------------------------------------------------------------------------

/**
 * Fit a take. Fewer than 3 taps (after dropping double taps) make an empty fit (`onsets` []):
 * the caller says "Tap at least 3 counts". Every count stays between 20 and 400 BPM, except
 * holds, which may be any length from 0.15 s.
 */
export function fitTaps(take: TapTake, options: TapFitOptions): TapFit {
    if (take.taps.length < MIN_TAPS) return emptyFit(take.taps.length);
    const clean = cleanTake(take, options);
    if (clean.times.length < MIN_TAPS) return emptyFit(take.taps.length);
    const sigma = tapJitter(clean);
    const timing =
        options.follow === "one"
            ? fitOne(clean)
            : options.follow === "close"
              ? fitClose(clean, sigma)
              : fitLoose(clean, sigma);
    const counts = clean.times.length;
    const durations = Array.from({ length: counts }, (_, c) => {
        const hold = timing.holdSeconds.get(c);
        if (hold !== undefined) return Math.max(MIN_COUNT_SECONDS, hold);
        const bpm = c === counts - 1 ? timing.lastBpm : timing.bpms[c]!;
        return clampCount(Number.isFinite(bpm) && bpm > 0 ? 60 / bpm : 0.5);
    });
    const onsets = [timing.start];
    for (let c = 1; c < counts; c++)
        onsets.push(onsets[c - 1]! + durations[c - 1]!);
    const holds = new Set(timing.holdSeconds.keys());
    let tempoChanges = 0;
    for (const c of timing.changes)
        if (c > 0 && !holds.has(c) && !holds.has(c - 1)) tempoChanges++;
    return {
        onsets,
        durations,
        holds,
        changes: timing.changes,
        fixes: clean.fixes,
        gaps: clean.gaps,
        sigma,
        tempoChanges,
        countOfTap: clean.countOfTap,
    };
}
