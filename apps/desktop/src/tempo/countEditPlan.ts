/**
 * Tempo mode: planning adding and removing counts or measures, shared between Edit music's
 * choice popover (`TempoBand.tsx`) and the agent commands (`insert_counts`, `delete_counts`).
 *
 * Keeps the drill-choice rules, measure re-spacing (`keepInPlaceLengths`), move impact,
 * lost-rehearsal-mark detection, and hidden-set recovery in one place so the person's UI and
 * agents produce the exact same writes.
 */
import { db } from "@/global/database/db";
import type { DbConnection, DbTransaction } from "@/db-functions/types";
import { keepInPlaceLengths, newCountLength, startsOf } from "./tempoMath";
import {
    readHiddenSetsIn,
    type DeleteCountsArgs,
    type HiddenSet,
    type InsertCountsArgs,
    type MoveSpan,
} from "./tempoWrites";
import type { TempoData, TempoMeasure } from "./useTempoData";

/**
 * How adding or removing counts affects the music and moves around the edit:
 * - `keep`: re-space the measure so later music stays on the same seconds (single count only, as
 *   "Keep everything else in place" in Edit music), and moves over the spot keep their counts.
 * - `shift`: later music shifts in time, while moves over the spot keep their counts.
 * - `adjust`: later music shifts in time, and moves over the spot stretch or shrink (as
 *   "Shift everything after" in Edit music).
 */
export type CountDrillChoice = "keep" | "shift" | "adjust";

/** Tempo before and after re-spacing a measure under "Keep everything else in place" */
export interface KeepTempoInfo {
    readonly span: { readonly a: number; readonly e: number };
    readonly fromCount: number;
    readonly toCount: number;
    readonly bpmFrom: number;
    readonly bpmTo: number;
}

export interface AddCountsPlan {
    readonly at: number;
    readonly count: number;
    readonly duration: number;
    readonly asMeasure: boolean;
    readonly measureCount: number;
    readonly copyFollowingMeter: boolean;
    readonly keepSpan: { readonly a: number; readonly e: number } | null;
    readonly keepRespaced?: {
        readonly from: number;
        readonly lengths: number[];
    };
    readonly keepTempo?: KeepTempoInfo;
    /** Moves lengthened by adding counts here */
    readonly grows: readonly MoveSpan[];
    /** Moves that could instead end 1 count early ("Hold the drill here instead") */
    readonly breath: readonly MoveSpan[];
    /** True when inserting 1 count right at a page or move end */
    readonly boundary: boolean;
}

export interface RemoveCountsPlan {
    readonly from: number;
    readonly to: number;
    readonly removed: number;
    readonly keepSpan: { readonly a: number; readonly e: number } | null;
    readonly keepRespaced?: {
        readonly from: number;
        readonly lengths: number[];
    };
    readonly keepTempo?: KeepTempoInfo;
    /** Rehearsal marks that cannot move onto the survivor measure and will be dropped */
    readonly lostMarks: readonly TempoMeasure[];
    /** Moves overlapping `[from, to)` */
    readonly losing: readonly MoveSpan[];
    /** Hidden sets caused by removing `[from, to)` */
    readonly hidden: readonly HiddenSet[];
    /** True when any hidden inner move would have fewer than 2 counts and can't end early */
    readonly tooShort: boolean;
}

/** The stretch "keep everything else in place" re-divides: the measure holding `beat` */
export function keepSpanFor(
    measures: readonly TempoMeasure[],
    beat: number,
): { a: number; e: number } {
    const m =
        measures.find((x) => beat >= x.start && beat < x.start + x.counts) ??
        null;
    return { a: m?.start ?? 1, e: (m?.start ?? beat) + (m?.counts ?? 1) };
}

function keepTempoOf(
    durations: readonly number[],
    span: { a: number; e: number },
    toCount: number,
): KeepTempoInfo {
    const starts = startsOf(durations);
    const total = starts[span.e]! - starts[span.a]!;
    const fromCount = span.e - span.a;
    return {
        span,
        fromCount,
        toCount,
        bpmFrom: (fromCount * 60) / total,
        bpmTo: (toCount * 60) / total,
    };
}

/** Plan adding `count` counts (or `measureCount` whole measures) before spec beat `at` */
export function planAddCounts({
    data,
    at,
    count,
    asMeasure = false,
    measureCount = 1,
    copyFollowingMeter = true,
    moves,
    isPageStart,
}: {
    data: Pick<TempoData, "durations" | "holds" | "measures">;
    at: number;
    count: number;
    asMeasure?: boolean;
    measureCount?: number;
    copyFollowingMeter?: boolean;
    moves: readonly MoveSpan[];
    isPageStart: (beat: number) => boolean;
}): AddCountsPlan {
    // A whole measure or multi-count insert has no single measure to squeeze into: only shift/adjust
    const keepSpan =
        count > 1 || asMeasure
            ? null
            : keepSpanFor(data.measures, at === 1 ? 1 : at - 1);
    const duration = newCountLength(data.durations, data.holds, at);
    const keepRespaced = keepSpan
        ? keepInPlaceLengths(data.durations, data.holds, keepSpan, {
              kind: "insert",
              at,
              count,
              len: duration,
          })
        : undefined;
    const keepTempo = keepSpan
        ? keepTempoOf(data.durations, keepSpan, keepSpan.e - keepSpan.a + count)
        : undefined;
    // The moves the new counts lengthen: one running over the spot, or a page's own move
    // ending at a page boundary (the page before takes the count)
    const grows = moves.filter(
        (m) =>
            m.start < at && (m.end > at || (m.end === at && isPageStart(at))),
    );
    // The breath instead: the move over the spot ends a count early, no count added
    const breath =
        count === 1 && !asMeasure
            ? moves.filter(
                  (m) => m.start < at && m.end >= at && m.end - m.start >= 2,
              )
            : [];
    const boundary =
        count === 1 && (isPageStart(at) || moves.some((m) => m.end === at));
    return {
        at,
        count,
        duration,
        asMeasure,
        measureCount,
        copyFollowingMeter,
        keepSpan,
        keepRespaced,
        keepTempo,
        grows,
        breath,
        boundary,
    };
}

/** Build `insertCounts` arguments for `choice`, or `null` when `keep` is not valid for `plan` */
export function insertArgsFor(
    plan: AddCountsPlan,
    choice: CountDrillChoice,
): InsertCountsArgs | null {
    if (choice === "keep") {
        if (!plan.keepRespaced) return null;
        return {
            at: plan.at,
            count: plan.count,
            duration: plan.duration,
            drill: "keep",
            respaced: plan.keepRespaced,
            measure: plan.asMeasure,
            measureCount: plan.measureCount,
            copyFollowingMeter: plan.copyFollowingMeter,
        };
    }
    return {
        at: plan.at,
        count: plan.count,
        duration: plan.duration,
        drill: choice === "shift" ? "keep" : "adjust",
        measure: plan.asMeasure,
        measureCount: plan.measureCount,
        copyFollowingMeter: plan.copyFollowingMeter,
    };
}

/**
 * Rehearsal marks that removing `[from, to)` will drop (as `carriedFacts` in `tempoWrites.ts`
 * does): the measure left on `to` keeps its own mark and takes the first mark of the removed
 * measures only when it has none.
 */
export function lostMarksForRemove(
    measures: readonly TempoMeasure[],
    from: number,
    to: number,
): TempoMeasure[] {
    const onSurvivor = measures.find((m) => m.start === to);
    const moving = measures.filter((m) => m.start >= from && m.start < to);
    const holder = onSurvivor ?? moving[0];
    const goneMarked = moving.filter((m) => m !== holder && m.mark);
    return holder?.mark ? goneMarked : goneMarked.slice(1);
}

/** Whether removing `[from, to)` would remove every count of any page */
export function wouldRemoveAnyPage(
    ranges: readonly ({
        readonly start: number;
        readonly end: number;
    } | null)[],
    from: number,
    to: number,
): boolean {
    return ranges.some((r) => r !== null && r.start >= from && r.end <= to);
}

/** The largest `k` in `(from, to)` for which removing `[from, k)` hides no sets, or `null` */
export async function findFewerSafeEnd(
    from: number,
    to: number,
    conn: DbConnection | DbTransaction = db,
): Promise<number | null> {
    for (let k = to - 1; k > from; k--) {
        const still = await readHiddenSetsIn(conn, from, k);
        if (!still.length) return k;
    }
    return null;
}

/** Plan removing spec beats `[from, to)` */
export function planRemoveCounts({
    data,
    from,
    to,
    moves,
    hidden,
}: {
    data: Pick<TempoData, "durations" | "holds" | "measures">;
    from: number;
    to: number;
    moves: readonly MoveSpan[];
    hidden: readonly HiddenSet[];
}): RemoveCountsPlan {
    const removed = to - from;
    const rawSpan = removed > 1 ? null : keepSpanFor(data.measures, from);
    const keepSpan =
        rawSpan && rawSpan.e - rawSpan.a > removed ? rawSpan : null;
    const keepRespaced = keepSpan
        ? keepInPlaceLengths(data.durations, data.holds, keepSpan, {
              kind: "delete",
              from,
              to,
          })
        : undefined;
    const keepTempo = keepSpan
        ? keepTempoOf(
              data.durations,
              keepSpan,
              keepSpan.e - keepSpan.a - removed,
          )
        : undefined;
    const lostMarks = lostMarksForRemove(data.measures, from, to);
    const losing = moves.filter((m) => m.start < to && m.end > from);
    const tooShort = hidden.some((h) => h.counts < 2);
    return {
        from,
        to,
        removed,
        keepSpan,
        keepRespaced,
        keepTempo,
        lostMarks,
        losing,
        hidden,
        tooShort,
    };
}

/** Build `deleteCounts` arguments for `choice`, or `null` when `keep` is not valid for `plan` */
export function deleteArgsFor(
    plan: RemoveCountsPlan,
    choice: CountDrillChoice,
    endEarly = false,
): DeleteCountsArgs | null {
    if (choice === "keep") {
        if (!plan.keepRespaced) return null;
        return {
            from: plan.from,
            to: plan.to,
            drill: "keep",
            respaced: plan.keepRespaced,
            endEarly,
        };
    }
    return {
        from: plan.from,
        to: plan.to,
        drill: choice === "shift" ? "keep" : "adjust",
        endEarly,
    };
}
