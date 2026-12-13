import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import * as schema from "@om-electron/database/migrations/schema";
import { Constants } from "@/global/Constants";
import { text } from "@/timeline/timelineText";
import { moveInSentence } from "@/timeline/timelineRangeWords";
import {
    deriveLayers,
    MAX_LAYER,
    type LayerClash,
    type LayerRow,
} from "@/timeline/layerOrder";
import type { DbConnection, DbTransaction } from "./types";
import { TimelineWriteError } from "./timelineErrors";
import { marcherLabels, readMoveWords } from "./timelineMoveNames";

/**
 * The layer module (spec §6.2 L-6, ADR 0012 §8.2; fork #1458): the one writer of
 * `timeline_assignments.layer`. Every edit ends by setting the layers of the marchers it touched
 * from the rule (`layerOrder.ts`), in the same transaction (`transactionWithHistory` calls
 * `keepLayersTrueInTransaction`). No other code chooses a layer.
 *
 * So that every state an edit passes through is valid in both directions (I-A3, spec §6.1), the
 * rows whose layer changes first move to a temporary negative layer, distinct for the marcher's
 * changed rows, then to their worked-out layer. Worked-out layers are never negative, so neither
 * step can land on a layer another overlapping row has, in any order; undo replays the same
 * steps backwards.
 *
 * Writers insert new rows at `placeholderLayer`, one above whatever they overlap, only so the row
 * can be written; its real layer is set here before the edit commits.
 */

/** One marcher's assignments with whether each is a page's own move, as `deriveLayers` reads them. */
export async function readLayerRows(
    db: DbConnection | DbTransaction,
    marcherIds: readonly number[] | "all",
): Promise<LayerRow[]> {
    if (marcherIds !== "all" && marcherIds.length === 0) return [];
    const a = schema.timeline_assignments;
    const t = schema.timeline_transitions;
    const p = schema.timeline_page_moves;
    const query = db
        .select({
            id: a.id,
            marcherId: a.marcher_id,
            start: a.start_beat,
            end: a.end_beat,
            layer: a.layer,
            rankStart: a.rank_start_beat,
            rankEnd: a.rank_end_beat,
            page: p.timeline_id,
        })
        .from(a)
        .innerJoin(t, eq(t.id, a.transition_id))
        .leftJoin(p, eq(p.timeline_id, t.timeline_id));
    const rows = await (marcherIds === "all"
        ? query.all()
        : query.where(inArray(a.marcher_id, [...marcherIds])).all());
    return rows.map(({ page, ...row }) => ({ ...row, base: page !== null }));
}

/**
 * The layer new assignments of `marcherIds` over `[start, end)` are written at: 0 where none of
 * them has a row there, else one above the highest layer among those that overlap, so the write
 * never lands on a layer an overlapping row has (I-A3). A placeholder: the layer module sets the
 * real one before the edit commits.
 */
export const placeholderLayer = async (
    tx: DbTransaction,
    marcherIds: readonly number[],
    start: number,
    end: number,
    /** Ends the refusal's message, after "the range already has assignments at the highest layer" */
    consequence = "so a new track can't be added over it",
): Promise<number> => {
    const a = schema.timeline_assignments;
    const overlapping = await tx
        .select({ layer: a.layer })
        .from(a)
        .where(
            and(
                inArray(a.marcher_id, [...marcherIds]),
                lt(a.start_beat, end),
                gt(a.end_beat, start),
            ),
        )
        .all();
    if (overlapping.length === 0) return 0;
    const layer = Math.max(0, ...overlapping.map((o) => o.layer)) + 1;
    if (layer > MAX_LAYER)
        throw new TimelineWriteError(
            "E-A3",
            `the range already has assignments at the highest layer (${MAX_LAYER}), ${consequence}`,
        );
    return layer;
};

/** Refuses an edit that leaves two rows of one marcher of the same kind over the same counts (L-4). */
async function refuseClash(
    db: DbConnection | DbTransaction,
    clash: LayerClash,
): Promise<never> {
    const { boxes, moves } = await readMoveWords(db);
    const marcher =
        (await marcherLabels(db, [clash.marcherId])).get(clash.marcherId) ??
        String(clash.marcherId);
    throw new TimelineWriteError(
        "E-ARGS",
        text.t("timeline.refusals.layers.sameCounts", {
            marcher,
            move: moveInSentence(
                { start: clash.start, end: clash.end },
                boxes,
                moves,
            ),
        }),
    );
}

/** Writes `layer` for each id, in one statement per chunk. */
async function setLayers(
    db: DbConnection | DbTransaction,
    layers: readonly (readonly [number, number])[],
): Promise<void> {
    const CHUNK = 500;
    for (let i = 0; i < layers.length; i += CHUNK) {
        const part = layers.slice(i, i + CHUNK);
        const cases = part
            .map(([id, layer]) => `WHEN ${Number(id)} THEN ${Number(layer)}`)
            .join(" ");
        const ids = part.map(([id]) => Number(id)).join(", ");
        await db.run(
            sql.raw(
                `UPDATE "timeline_assignments" SET "layer" = CASE "id" ${cases} END WHERE "id" IN (${ids})`,
            ),
        );
    }
}

/**
 * A temporary negative layer for each of `moving` (rows of `rows`): distinct among one marcher's,
 * and none a negative layer one of its rows has now (an edit may have lifted rows already, see
 * `liftToTemporaryLayersInTransaction`), so no write lands on another row's layer (I-A3).
 */
function temporaryLayers(
    rows: readonly { id: number; marcherId: number; layer: number }[],
    moving: readonly { id: number; marcherId: number }[],
): [number, number][] {
    const used = new Map<number, Set<number>>();
    for (const r of rows)
        if (r.layer < 0) {
            const set = used.get(r.marcherId) ?? new Set<number>();
            set.add(r.layer);
            used.set(r.marcherId, set);
        }
    const next = new Map<number, number>();
    return moving.map((m): [number, number] => {
        const taken = used.get(m.marcherId) ?? new Set<number>();
        let layer = next.get(m.marcherId) ?? -1;
        while (taken.has(layer)) layer--;
        if (layer < -MAX_LAYER)
            throw new TimelineWriteError(
                "E-A3",
                `marcher ${m.marcherId} has more than ${MAX_LAYER} rows to re-layer in one edit`,
            );
        next.set(m.marcherId, layer - 1);
        return [m.id, layer];
    });
}

/**
 * Lifts the assignments `ids` to temporary negative layers (L-6), so an edit can move them in time
 * over any other row of their marcher without landing on its layer (I-A3). The edit's end
 * (`keepLayersTrueInTransaction`), or the caller, sets their real layers.
 */
export async function liftToTemporaryLayersInTransaction(
    tx: DbTransaction,
    ids: readonly number[],
): Promise<void> {
    if (ids.length === 0) return;
    const a = schema.timeline_assignments;
    const moving = await tx
        .select({ id: a.id, marcherId: a.marcher_id })
        .from(a)
        .where(inArray(a.id, [...ids]))
        .all();
    const rows = await tx
        .select({ id: a.id, marcherId: a.marcher_id, layer: a.layer })
        .from(a)
        .where(
            inArray(a.marcher_id, [...new Set(moving.map((m) => m.marcherId))]),
        )
        .all();
    await setLayers(tx, temporaryLayers(rows, moving));
}

/** What `deriveLayersInTransaction` did. */
export interface LayerUpdate {
    /** Rows whose layer changed, with the layer they had and the one they have now */
    readonly changed: readonly {
        readonly id: number;
        readonly marcherId: number;
        readonly was: number;
        readonly now: number;
    }[];
    /** L-4 pairs ranked by the layers they had (`keepWinner` only) */
    readonly clashes: readonly LayerClash[];
}

/**
 * Sets the layers of `marcherIds`' rows (or every marcher's) from the rule. Refuses an L-4 pair
 * (`E-ARGS`) and a row that would need a layer above 1000 (`E-A3`), unless `keepWinner`: the open
 * of a file from before the rule ranks such a pair by the layers it had, so the move that played
 * there still does (ADR 0012 §8.2 doesn't say; the 2026-10-16 amendment left it open).
 */
export async function deriveLayersInTransaction(
    db: DbConnection | DbTransaction,
    marcherIds: readonly number[] | "all",
    { keepWinner = false }: { keepWinner?: boolean } = {},
): Promise<LayerUpdate> {
    const rows = await readLayerRows(db, marcherIds);
    if (rows.length === 0) return { changed: [], clashes: [] };
    const { layers, clashes, tooHigh } = deriveLayers(rows);
    if (!keepWinner && clashes.length > 0) await refuseClash(db, clashes[0]!);
    if (tooHigh.length > 0)
        throw new TimelineWriteError(
            "E-A3",
            `a row of marcher ${tooHigh[0]!.marcherId} would need a layer above ${MAX_LAYER}`,
        );
    const changed = rows
        .filter((r) => layers.get(r.id) !== r.layer)
        .map((r) => ({
            id: r.id,
            marcherId: r.marcherId,
            was: r.layer,
            now: layers.get(r.id)!,
        }));
    if (changed.length === 0) return { changed, clashes };
    // A distinct temporary negative layer per changed row of a marcher, then the real ones
    await setLayers(db, temporaryLayers(rows, changed));
    await setLayers(
        db,
        changed.map((c): [number, number] => [c.id, c.now]),
    );
    return { changed, clashes };
}

/** The marchers whose assignments this transaction changed so far, from the change log. */
async function marchersInChangeLog(tx: DbTransaction): Promise<number[]> {
    const log = schema.timeline_change_log;
    const rows = await tx
        .select({
            before: sql<
                number | null
            >`json_extract(${log.before}, '$.marcher')`,
            after: sql<number | null>`json_extract(${log.after}, '$.marcher')`,
        })
        .from(log)
        .where(eq(log.tbl, "assignments"))
        .all();
    const ids = new Set<number>();
    for (const { before, after } of rows) {
        if (before !== null) ids.add(Number(before));
        if (after !== null) ids.add(Number(after));
    }
    return [...ids];
}

/** Whether the undo group `group` writes `timeline_page_moves` (a label made, moved or deleted). */
async function groupWritesPageMoves(
    tx: DbTransaction,
    group: number,
): Promise<boolean> {
    const rows = (await tx.all(
        sql.raw(
            `SELECT 1 AS hit FROM ${Constants.UndoHistoryTableName} WHERE "history_group" = ${Number(group)} AND "sql" LIKE '%"timeline_page_moves"%' LIMIT 1`,
        ),
    )) as unknown[];
    return rows.length > 0;
}

/**
 * Clears rank counts that say nothing (ADR 0012 §8.2): a `rank_start_beat` at or after the row's
 * own start, or a `rank_end_beat` at or before its own end, as when parts of a cut move are joined
 * again and the joined row starts where the original did.
 */
async function tidyRankCountsInTransaction(tx: DbTransaction): Promise<void> {
    const a = schema.timeline_assignments;
    await tx
        .update(a)
        .set({ rank_start_beat: null })
        .where(sql`${a.rank_start_beat} >= ${a.start_beat}`);
    await tx
        .update(a)
        .set({ rank_end_beat: null })
        .where(sql`${a.rank_end_beat} <= ${a.end_beat}`);
}

/**
 * The end of every edit (L-6): sets the layers of every marcher the edit touched, from the rule.
 * A marcher is touched when one of its assignments was written (the change log), and every
 * marcher is when a page's label was (a move became or stopped being a page's own).
 */
export async function keepLayersTrueInTransaction(
    tx: DbTransaction,
    undoGroup: number,
): Promise<void> {
    await tidyRankCountsInTransaction(tx);
    const labels = await groupWritesPageMoves(tx, undoGroup);
    const marchers = labels ? "all" : await marchersInChangeLog(tx);
    if (marchers !== "all" && marchers.length === 0) return;
    await deriveLayersInTransaction(tx, marchers);
}
