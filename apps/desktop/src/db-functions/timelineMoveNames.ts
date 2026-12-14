import { and, asc, eq, inArray } from "drizzle-orm";
import { text, type TimelineText } from "@/timeline/timelineText";
import * as schema from "@om-electron/database/migrations/schema";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { autoMoveNumber, moveLabels } from "@/timeline/timelineViewModel";
import type { NamedMove, NamedPageBox } from "@/timeline/timelineRangeWords";
import type { DbConnection, DbTransaction } from "./types";
import { readPageGrid } from "./timelineRipple";
import { labelPageMoveInTransaction, pageOfBox } from "./timelinePageMoves";
import {
    createTimelinesInTransaction,
    findTimelineByRange,
    type DatabaseTimeline,
} from "./timelines";

/**
 * Stable move numbers (docs/timeline/ui.md UI-14, round-2 review). A move, a stored timeline off
 * the page boxes, stores its "Move N" as its name when it is made, so its number survives deletes,
 * undo, redo and reload: nothing renumbers it, and SQLite reusing a deleted id doesn't matter.
 * A new move takes one more than the highest stored "Move N". Moves from before this (unnamed,
 * labelled by `moveLabels`) get the number they show the first time a new move is made, so the
 * new one never takes a number already on screen.
 */

/** The page boxes, each page's first count to its flag (`pageFlags`), as `[start, end)` spec beats. */
export const readPageBoxes = async (
    db: DbConnection | DbTransaction,
): Promise<{ start: number; end: number }[]> => {
    const { pages } = await readShowTiming(db);
    return pageFlags([...pages].sort((a, b) => a.order - b.order)).flatMap(
        (f) => (f.range ? [{ start: f.range.start, end: f.range.end }] : []),
    );
};

/** Each marcher's drill number ("T3"), for refusals. */
export const marcherLabels = async (
    tx: DbConnection | DbTransaction,
    marcherIds: readonly number[],
): Promise<Map<number, string>> => {
    if (marcherIds.length === 0) return new Map();
    const rows = await tx
        .select({
            id: schema.marchers.id,
            prefix: schema.marchers.drill_prefix,
            order: schema.marchers.drill_order,
        })
        .from(schema.marchers)
        .where(inArray(schema.marchers.id, [...marcherIds]))
        .all();
    return new Map(rows.map((r) => [r.id, `${r.prefix}${r.order}`]));
};

/** Every stored timeline: its id, range, name and whether it is a page's own move. */
export const readNamedMoves = async (
    db: DbConnection | DbTransaction,
): Promise<NamedMove[]> => {
    const l = schema.timelines;
    const rows = await db
        .select({
            id: l.id,
            start: l.start_beat,
            end: l.end_beat,
            name: l.name,
            label: schema.timeline_page_moves.timeline_id,
        })
        .from(l)
        .leftJoin(
            schema.timeline_page_moves,
            eq(schema.timeline_page_moves.timeline_id, l.id),
        )
        .all();
    return rows.map(({ label, ...r }) => ({ ...r, page: label !== null }));
};

/**
 * What a refusal needs to name a moment or a move in pages and counts (`beatWhere`, `moveName` in
 * `timelineRangeWords`): the named page boxes and every stored timeline.
 */
export const readMoveWords = async (
    db: DbConnection | DbTransaction,
): Promise<{ boxes: NamedPageBox[]; moves: NamedMove[] }> => {
    // A page's grid range is its box (its first count to its flag, as `pageFlags`); home has none
    const boxes = (await readPageGrid(db)).pages.slice(1);
    return { boxes, moves: await readNamedMoves(db) };
};

type PageBoxes = readonly { start: number; end: number }[];

/**
 * Whether `[start, end)` is exactly a page box: a page's timeline, not a move. `pageBoxes`, when
 * the caller has read them already, saves reading them again.
 */
export const isPageBoxRange = async (
    db: DbConnection | DbTransaction,
    { start, end }: { start: number; end: number },
    pageBoxes?: PageBoxes,
): Promise<boolean> =>
    (pageBoxes ?? (await readPageBoxes(db))).some(
        (b) => b.start === start && b.end === end,
    );

/**
 * The name for a move being made now: "Move N", one more than any stored. Unnamed moves first
 * store the label they show (`moveLabels`), so their numbers stay put. `pageBoxes`, when the
 * caller has read them already, saves reading them again.
 */
export const nextMoveNameInTransaction = async (
    tx: DbTransaction,
    pageBoxes?: PageBoxes,
): Promise<string> => {
    const rows = await readNamedMoves(tx);
    const labels = moveLabels(rows, pageBoxes ?? (await readPageBoxes(tx)));
    let highest = 0;
    for (const row of rows) {
        const label = row.name ?? labels.get(row.id);
        if (row.name === null && label !== undefined)
            await tx
                .update(schema.timelines)
                .set({ name: label })
                .where(eq(schema.timelines.id, row.id));
        highest = Math.max(highest, autoMoveNumber(label) ?? 0);
    }
    return `Move ${highest + 1}`;
};

/**
 * Creates the timeline over `[startBeat, endBeat)`. `page` says whether it is a page's own move
 * (`timeline_page_moves`, ADR 0012 §8.2):
 *
 * - `"box"` (the default): a page box's timeline is the page's own move, unnamed and labelled with
 *   that page; any other range is a move with its number (`nextMoveNameInTransaction`). This is
 *   how a drag onto a page box makes a page's move.
 * - `{ pageId }`: a move page `pageId` made (both halves of a cut page move): labelled, and unnamed
 *   on a page box, numbered elsewhere as any clip.
 * - `"none"`: a move drawn by hand, numbered even on a page box.
 *
 * With `allowSharedRanges`, a range another timeline already has is allowed (as a split by
 * marcher, UI-25); with `"box"` the new one is then a numbered move, never labelled.
 */
export const createRangeTimelineInTransaction = async (
    tx: DbTransaction,
    {
        startBeat,
        endBeat,
        allowSharedRanges = false,
        page = "box",
    }: {
        startBeat: number;
        endBeat: number;
        allowSharedRanges?: boolean;
        page?: "box" | "none" | { readonly pageId: number | null };
    },
): Promise<DatabaseTimeline> => {
    // The beats and pages read once, for both
    const pageBoxes = await readPageBoxes(tx);
    const range = { start: startBeat, end: endBeat };
    const onBox = await isPageBoxRange(tx, range, pageBoxes);
    const label =
        page === "none"
            ? undefined
            : page !== "box"
              ? page.pageId
              : !onBox ||
                  (allowSharedRanges &&
                      (await findTimelineByRange(tx, range)) !== undefined)
                ? undefined
                : (pageOfBox(await readPageGrid(tx), range) ?? null);
    const name =
        label !== undefined && onBox
            ? null
            : await nextMoveNameInTransaction(tx, pageBoxes);
    const [timeline] = await createTimelinesInTransaction({
        tx,
        newTimelines: [{ name, startBeat, endBeat }],
        allowSharedRanges,
    });
    if (label !== undefined)
        await labelPageMoveInTransaction(tx, timeline!.id, label);
    return timeline!;
};

/** The oldest page's own move (`timeline_page_moves`) over exactly `range`, or undefined. */
export async function pageMoveOver(
    db: DbConnection | DbTransaction,
    range: { readonly start: number; readonly end: number },
): Promise<DatabaseTimeline | undefined> {
    const l = schema.timelines;
    const labelled = await db
        .select({ timeline: l })
        .from(l)
        .innerJoin(
            schema.timeline_page_moves,
            eq(schema.timeline_page_moves.timeline_id, l.id),
        )
        .where(and(eq(l.start_beat, range.start), eq(l.end_beat, range.end)))
        .orderBy(asc(l.id))
        .get();
    return labelled?.timeline;
}

/**
 * The timeline page `pageId`'s own move over exactly `range` is in: a labelled timeline with that
 * range (the oldest), else a new one, labelled (`createRangeTimelineInTransaction`). Basic writes
 * both halves of a point edit, and its Split page, through this, so they are the page's own moves
 * wherever they fall in its box (ADR 0012 §8.2), even where a move drawn by hand has the same
 * counts.
 */
export async function pageMoveTimelineInTransaction(
    tx: DbTransaction,
    range: { readonly start: number; readonly end: number },
    pageId: number | null,
): Promise<DatabaseTimeline> {
    const labelled = await pageMoveOver(tx, range);
    if (labelled) return labelled;
    return await createRangeTimelineInTransaction(tx, {
        startBeat: range.start,
        endBeat: range.end,
        allowSharedRanges: true,
        page: { pageId },
    });
}
