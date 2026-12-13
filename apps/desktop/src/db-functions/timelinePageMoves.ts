import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import * as schema from "@om-electron/database/migrations/schema";
import type { DbConnection, DbTransaction } from "./types";
import { readPageGrid, type PageGrid } from "./timelinePageGrid";

/**
 * Which moves a page made (ADR 0012 §8.2, fork #1458): `timeline_page_moves` labels each timeline
 * that is a page's own move with the page that made it. A page's own move sits under every move
 * drawn by hand (spec §6.2 L-1), and a page box stands for its own move (UI-25), so nothing guesses
 * from ranges any more.
 *
 * Every path that makes a page's move labels it when it makes it: a drag onto a page box
 * (`createRangeTimelineInTransaction`), both halves of a Basic point edit and Basic's Split page
 * (`pageMoveTimelineInTransaction`), a cut of a page's move (both parts stay the page's), Set as
 * shown, the converter and the drill import. A flag delete that merges a page into the next one points its
 * labels at that page (`movePageMovesInTransaction`). Deleting a timeline deletes its label (the
 * key cascades).
 */

/** The ids of every timeline that is a page's own move. */
export async function readPageMoveIds(
    db: DbConnection | DbTransaction,
): Promise<Set<number>> {
    const rows = await db
        .select({ id: schema.timeline_page_moves.timeline_id })
        .from(schema.timeline_page_moves)
        .all();
    return new Set(rows.map((r) => r.id));
}

/** Each page's own moves, by timeline id: the page that made it (`null` once that page is gone). */
export async function readPageMoves(
    db: DbConnection | DbTransaction,
): Promise<Map<number, number | null>> {
    const rows = await db
        .select()
        .from(schema.timeline_page_moves)
        .orderBy(asc(schema.timeline_page_moves.timeline_id))
        .all();
    return new Map(rows.map((r) => [r.timeline_id, r.page_id]));
}

/** Labels `timelineId` as a move page `pageId` made. */
export async function labelPageMoveInTransaction(
    tx: DbTransaction,
    timelineId: number,
    pageId: number | null,
): Promise<void> {
    await tx
        .insert(schema.timeline_page_moves)
        .values({ timeline_id: timelineId, page_id: pageId })
        .onConflictDoUpdate({
            target: schema.timeline_page_moves.timeline_id,
            set: { page_id: pageId },
        });
}

/** The page whose box is exactly `range`, or undefined (home has no box). */
export const pageOfBox = (
    grid: PageGrid,
    range: { readonly start: number; readonly end: number },
): number | undefined =>
    grid.pages.find(
        (p, i) => i > 0 && p.start === range.start && p.end === range.end,
    )?.id;

/** The page whose box holds `[start, end)`, or undefined. */
export const pageHolding = (
    grid: PageGrid,
    range: { readonly start: number; readonly end: number },
): number | undefined =>
    grid.pages.find(
        (p, i) => i > 0 && p.start <= range.start && range.end <= p.end,
    )?.id;

/** Points every label of the pages `from` at page `to` (a flag delete merges them into it). */
export async function movePageMovesInTransaction(
    tx: DbTransaction,
    from: readonly number[],
    to: number | null,
): Promise<void> {
    if (from.length === 0) return;
    await tx
        .update(schema.timeline_page_moves)
        .set({ page_id: to })
        .where(inArray(schema.timeline_page_moves.page_id, [...from]));
}

/**
 * Points the labels of page `from`'s own moves that lie inside `box` at page `to` (**+** splits a
 * page: the new page takes the part before the new flag, and its moves).
 */
export async function relabelPageMovesInsideInTransaction(
    tx: DbTransaction,
    from: number,
    to: number,
    box: { readonly start: number; readonly end: number },
): Promise<void> {
    const P = schema.timeline_page_moves;
    const L = schema.timelines;
    const inside = await tx
        .select({ id: P.timeline_id })
        .from(P)
        .innerJoin(L, eq(L.id, P.timeline_id))
        .where(
            and(
                eq(P.page_id, from),
                gte(L.start_beat, box.start),
                lte(L.end_beat, box.end),
            ),
        )
        .all();
    if (inside.length === 0) return;
    await tx
        .update(P)
        .set({ page_id: to })
        .where(
            inArray(
                P.timeline_id,
                inside.map((r) => r.id),
            ),
        );
}

/** `readPageGrid`, re-exported for the label writers. */
export { readPageGrid };
