import { and, eq, inArray } from "drizzle-orm";
import * as schema from "@om-electron/database/migrations/schema";
import type { DbTransaction } from "./types";
import type { MoveMemberSkip, MoveMemberSkipReason } from "./timelineMoveCuts";
import {
    hasHeldMarksTable,
    isInsideHeldMark,
    readArrival,
    readHeldMarks,
    HOME_ARRIVAL,
    type HeldArrival,
    type HeldMark,
} from "./timelineHeldArrival";

import { windowWinsOverHold } from "@/timeline/heldRules";
import type { HeldConflictSpot } from "./timelineHeldConflict";

export {
    heldConflictInTransaction,
    nameHeldConflict,
    type HeldConflict,
    type HeldConflictSpot,
} from "./timelineHeldConflict";
export {
    hasHeldMarksTable,
    isInsideHeldMark,
    readArrival,
    readHeldMarks,
    type HeldArrival,
    type HeldMark,
} from "./timelineHeldArrival";

/**
 * **Held** holds (holds README decisions 2 and 4; ADR 0012 amendment 2026-10-30): a stored mark
 * (`timeline_held_marks`) over a stretch where one marcher has no move, meaning "stand still here
 * on purpose". The resolver never reads it: the marcher holds there anyway (spec R-6). It changes
 * only how an edit inside it is routed, and what the timeline draws.
 *
 * A mark runs over `[start, end)` in spec beats. A count `c` is **inside** it when
 * `start < c <= end`: the marcher stands there at every such count, and at `start` it is still
 * arriving. No move of the marcher overlaps a mark (H-1) and one marcher's marks don't overlap
 * (H-3); the commit check (`timeline_held_violations`) rejects an edit that breaks either.
 *
 * **Keeping marks true** (ADR 0012 amendment 2026-10-30, part 2). A mark grows out of its
 * **arrival**: the marcher's highest-layer row ending at the mark's start, whose move ends there
 * too (`arrivalRowSql`, the one rule), which a drag inside the mark edits.
 *
 * - Page and beat edits move marks with the rows (`planTimelineRipple`).
 * - Every edit, after its own statements and before the commit check, keeps the marks true
 *   (`keepHeldMarksTrueInTransaction`, run by `transactionWithHistory`, never by undo or redo
 *   replay, which restore what the edit changed; #473): a mark follows an arrival the edit
 *   re-timed, goes with one it deleted, is trimmed where a row it re-timed now covers it, and
 *   merges with a mark it now touches.
 */

/** A Held marcher's edit, routed to the move that arrives at its hold's start (decision 4). */
export interface HeldArrivalEdit<M extends { marcherId: number }> {
    readonly move: M;
    readonly mark: HeldMark;
    /** The move (timeline) whose end is the hold's start */
    readonly timelineId: number;
}

/**
 * A Held marcher's edit whose hold grows out of its **starting spot** (#619): it sets the
 * marcher's starting spot, so the whole hold moves with it.
 */
export interface HeldHomeEdit<M extends { marcherId: number }> {
    readonly move: M;
    readonly mark: HeldMark;
}

/** A Held marcher an edit inside its hold left alone, with why. */
export type HeldEditSkip = Pick<MoveMemberSkip, "marcherId" | "reason">;

/**
 * Splits an edit at the count `beat` into the moved marchers that are Held there, those skipped,
 * and the rest.
 *
 * A Held marcher's edit is the edit of the move that arrives at its hold's start (`readArrival`),
 * so setting that move's ending moves the arrival and the whole hold with it. Every hold grows out
 * of a move or the starting spot (owner, 2026-11-09), and the upkeep keeps it so; a marcher Held
 * at `beat` with neither stays with the rest. A placed shape's move is an arrival like any other
 * (owner, 2026-11-15: a hold links the counts, a shape only arranges marchers), so its recipe is
 * saved with that move by the edit's after-write step. One whose arrival is a stored shape's
 * transition or a follow-the-leader move, which the edit would rewrite, is left alone and named in
 * `skipped`, as Hold from last keyframe skips it (#434 / #436).
 *
 * A marcher Held from its starting spot (`readArrival`, `HOME_ARRIVAL`) goes in `homes`: its edit
 * sets its starting spot, a shape's starting spots included.
 *
 * An edit passes its window's start as `windowStart` (Expert's start flag, a Basic edit's page
 * start): a window that starts at or after a hold's start **wins** (holds decision 6, review R2,
 * fork #476, #1460), so that marcher stays with the rest and walks: its edit becomes the window's
 * move, and the hold is cut around it (`walkOutOfHoldsInTransaction`). Only a window starting
 * before the hold's start moves the whole hold. The rule is `windowWinsOverHold`, which the bars'
 * drag lighting reads too. A marcher the edit leaves where it stands (`stays`: a shape's pivot
 * member, a box resized from its side) doesn't walk and is left out of the edit, so its hold and
 * hold style stay whole (a shape's recipe still lists it).
 */
export async function splitHeldEditsInTransaction<
    M extends { marcherId: number },
>(
    tx: DbTransaction,
    beat: number,
    moves: readonly M[],
    {
        windowStart,
        stays,
    }: {
        windowStart?: number;
        /** Whether `move` leaves its marcher where it stands at `beat` */
        stays?: (move: M, beat: number) => Promise<boolean>;
    } = {},
): Promise<{
    held: HeldArrivalEdit<M>[];
    homes: HeldHomeEdit<M>[];
    skipped: HeldEditSkip[];
    rest: M[];
}> {
    const moveOf = new Map(moves.map((m) => [m.marcherId, m]));
    const marks: HeldMark[] = [];
    const standing = new Set<number>();
    for (const mark of await readHeldMarks(tx, [...moveOf.keys()])) {
        if (!isInsideHeldMark(mark, beat)) continue;
        if (windowStart === undefined || !windowWinsOverHold(windowStart, mark))
            marks.push(mark);
        else if (stays && (await stays(moveOf.get(mark.marcherId)!, beat)))
            standing.add(mark.marcherId);
    }
    if (marks.length === 0)
        return {
            held: [],
            homes: [],
            skipped: [],
            rest: moves.filter((m) => !standing.has(m.marcherId)),
        };
    const markOf = new Map(marks.map((mark) => [mark.marcherId, mark]));
    const arrivals = new Map<number, HeldArrival>();
    const fromHome = new Set<number>();
    for (const mark of marks) {
        const arrival = await readArrival(tx, mark.marcherId, mark.start);
        if (arrival === HOME_ARRIVAL) fromHome.add(mark.marcherId);
        else if (arrival) arrivals.set(mark.marcherId, arrival);
    }
    const held: HeldArrivalEdit<M>[] = [];
    const homes: HeldHomeEdit<M>[] = [];
    const skipped: HeldEditSkip[] = [];
    const rest: M[] = [];
    for (const move of moves) {
        if (standing.has(move.marcherId)) continue;
        const mark = markOf.get(move.marcherId);
        if (mark && fromHome.has(move.marcherId)) {
            homes.push({ move, mark });
            continue;
        }
        const arrival = arrivals.get(move.marcherId);
        if (!mark || !arrival) {
            rest.push(move);
            continue;
        }
        const reason = arrivalSkipReason(arrival);
        if (reason) skipped.push({ marcherId: move.marcherId, reason });
        else held.push({ move, mark, timelineId: arrival.timelineId });
    }
    return { held, homes, skipped, rest };
}

/**
 * Why a drag inside a hold can't edit `arrival`, or null when it can: it is a follow-the-leader
 * move, or a transition into a stored shape (a shape destination), which the edit would rewrite.
 * A placed shape's move can: its positions are ordinary points, and its recipe is saved with the
 * move by the edit (owner, 2026-11-15).
 */
export function arrivalSkipReason(
    arrival: HeldArrival,
): MoveMemberSkipReason | null {
    if (arrival.pathStyle === "follow_the_leader") return "followTheLeader";
    if (arrival.shapeId !== null) return "shape";
    return null;
}

/**
 * **Clear this page** for Held marchers (#472): the part of each of `marcherIds`' marks over `box`
 * goes, so the page is Not set for them. A part before the box stays (its arrival is unchanged); a
 * part after it goes too, since clearing a page clears the hold (#472, #566), and is reported in
 * `later` so the toast can say so. Only these marchers' holds change: holds are per marcher
 * (owner, 2026-12-01), a shape's members included.
 *
 * @returns `marchers`, those whose marks changed, ascending, and `later`, the marchers whose
 *   hold on later pages went too, each at the box's end
 */
export async function clearHeldMarksOverInTransaction(
    tx: DbTransaction,
    marcherIds: readonly number[],
    box: { start: number; end: number },
): Promise<{ marchers: number[]; later: HeldConflictSpot[] }> {
    if (marcherIds.length === 0 || !(await hasHeldMarksTable(tx)))
        return { marchers: [], later: [] };
    const h = schema.timeline_held_marks;
    const over = (await readHeldMarks(tx, marcherIds)).filter(
        (m) => m.start < box.end && box.start < m.end,
    );
    for (const mark of over) {
        if (mark.start < box.start)
            await tx
                .update(h)
                .set({ end_beat: box.start })
                .where(eq(h.id, mark.id));
        else await tx.delete(h).where(eq(h.id, mark.id));
    }
    return {
        marchers: [...new Set(over.map((m) => m.marcherId))].sort(
            (x, y) => x - y,
        ),
        later: over
            .filter((m) => m.end > box.end)
            .map((m) => ({ marcherId: m.marcherId, beat: box.end })),
    };
}

/**
 * **A move written over a hold trims it** (holds 01-edit-rules, general rules; fork #476): after an
 * edit wrote moves for `marcherIds`, each of their marks that one of their rows now overlaps ends
 * where the earliest such row starts, and a mark left with no counts (the row starts at or before
 * the mark's start) goes. The part after the row goes too: excursions are deferred (holds decision
 * 7). Before the edit no row overlapped a mark (H-1), so every overlap is the edit's. An Expert
 * window that starts inside a hold so ends the hold at the start flag (R2), and one that covers a
 * hold's start takes the hold away.
 *
 * @returns the marchers whose marks changed, ascending
 */
export async function trimHeldMarksUnderRowsInTransaction(
    tx: DbTransaction,
    marcherIds: readonly number[],
): Promise<number[]> {
    if (marcherIds.length === 0 || !(await hasHeldMarksTable(tx))) return [];
    const marks = await readHeldMarks(tx, marcherIds);
    if (marks.length === 0) return [];
    const a = schema.timeline_assignments;
    const rows = await tx
        .select({
            marcherId: a.marcher_id,
            start: a.start_beat,
            end: a.end_beat,
        })
        .from(a)
        .where(
            inArray(a.marcher_id, [...new Set(marks.map((m) => m.marcherId))]),
        )
        .all();
    const h = schema.timeline_held_marks;
    const changed = new Set<number>();
    for (const mark of marks) {
        const over = rows.filter(
            (r) =>
                r.marcherId === mark.marcherId &&
                r.start < mark.end &&
                mark.start < r.end,
        );
        if (over.length === 0) continue;
        const end = Math.min(...over.map((r) => r.start));
        if (end <= mark.start) await tx.delete(h).where(eq(h.id, mark.id));
        else await tx.update(h).set({ end_beat: end }).where(eq(h.id, mark.id));
        changed.add(mark.marcherId);
    }
    return [...changed].sort((x, y) => x - y);
}

/** A hold an edit walks a marcher out of (`walkOutOfHoldsInTransaction`) */
export interface HoldWalk {
    /** The mark as it was before the edit */
    readonly mark: HeldMark;
    /** The count the edit writes at, where the walk ends and the rest of the hold starts */
    readonly beat: number;
    /** The mark kept for the rest of the hold after `beat`, if there is one */
    readonly restId: number | null;
}

/**
 * **Walks** (fork #1460, ADR 0012 §8.4): before an edit at `beat` whose window starts at
 * `windowStart` writes `marcherIds` as moves, each hold the window wins over
 * (`windowWinsOverHold`) is cut around the walk: the part before the start flag stays (none when
 * the window starts at the hold's start), and the part after `beat` goes on, with its hold style,
 * from where the walk ends. The window's move then fills the gap between.
 *
 * Cut before the write, so a Basic point inside the hold doesn't walk back to the old spot
 * (`holdAround` in `timelinePointMoves` stops at the rest's start). An edit that then writes no
 * walk for a marcher (it didn't move) gets its hold back (`restoreHoldsNotWalkedInTransaction`).
 */
export async function walkOutOfHoldsInTransaction(
    tx: DbTransaction,
    beat: number,
    windowStart: number | undefined,
    marcherIds: readonly number[],
): Promise<HoldWalk[]> {
    if (
        windowStart === undefined ||
        marcherIds.length === 0 ||
        !(await hasHeldMarksTable(tx))
    )
        return [];
    const marks = (await readHeldMarks(tx, marcherIds)).filter(
        (mark) =>
            isInsideHeldMark(mark, beat) &&
            windowWinsOverHold(windowStart, mark),
    );
    const h = schema.timeline_held_marks;
    const walks: HoldWalk[] = [];
    for (const mark of marks) {
        if (windowStart <= mark.start)
            await tx.delete(h).where(eq(h.id, mark.id));
        else
            await tx
                .update(h)
                .set({ end_beat: windowStart })
                .where(eq(h.id, mark.id));
        let restId: number | null = null;
        if (mark.end > beat) {
            const [rest] = await tx
                .insert(h)
                .values({
                    marcher_id: mark.marcherId,
                    start_beat: beat,
                    end_beat: mark.end,
                    style: mark.style ?? null,
                })
                .returning({ id: h.id });
            restId = rest?.id ?? null;
        }
        walks.push({ mark, beat, restId });
    }
    return walks;
}

/**
 * Puts back each hold of `walks` whose marcher the edit wrote no walk for (no row of its ends at
 * the walk's count): it didn't move, so its hold stays whole.
 */
export async function restoreHoldsNotWalkedInTransaction(
    tx: DbTransaction,
    walks: readonly HoldWalk[],
): Promise<void> {
    if (walks.length === 0) return;
    const a = schema.timeline_assignments;
    const h = schema.timeline_held_marks;
    for (const { mark, beat, restId } of walks) {
        const walked = await tx
            .select({ id: a.id })
            .from(a)
            .where(and(eq(a.marcher_id, mark.marcherId), eq(a.end_beat, beat)))
            .limit(1)
            .all();
        if (walked.length > 0) continue;
        if (restId !== null) await tx.delete(h).where(eq(h.id, restId));
        // Its own row only: ids are reused (no AUTOINCREMENT), so a deleted hold's id may now
        // belong to another marcher's rest (review on #1720)
        const [kept] = await tx
            .select({ id: h.id })
            .from(h)
            .where(
                and(
                    eq(h.id, mark.id),
                    eq(h.marcher_id, mark.marcherId),
                    eq(h.start_beat, mark.start),
                ),
            )
            .all();
        if (kept) {
            await tx
                .update(h)
                .set({ end_beat: mark.end })
                .where(eq(h.id, mark.id));
            continue;
        }
        const [taken] = await tx
            .select({ id: h.id })
            .from(h)
            .where(eq(h.id, mark.id))
            .all();
        await tx.insert(h).values({
            ...(taken ? {} : { id: mark.id }),
            marcher_id: mark.marcherId,
            start_beat: mark.start,
            end_beat: mark.end,
            style: mark.style ?? null,
        });
    }
}
