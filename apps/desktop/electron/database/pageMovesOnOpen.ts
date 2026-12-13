/**
 * Labels a file's page moves once, when it opens (ADR 0012 §8.2, fork #1458).
 *
 * A file from before the label (`timeline_page_moves`) says nothing about which moves a page made,
 * so two guesses stood in for it. The open runs both once: a move is a page's own if either picks
 * it (`guessPageMoves`). Then every marcher's layers are worked out from the rule
 * (`layerOrder.ts`), and the marchers whose playback that changes, at any count, are written to
 * `timeline_stacking_notice`, which the app names in one notice and then empties
 * (`useStackingNoticeOnOpen`).
 *
 * The migration runner calls it after the migrations, with the triggers dropped, so it is no undo
 * step and logs no change, on every file at version 8 to 26 (`DrizzleMigrationService`). A page-era
 * file (version 7) is labelled by its conversion instead, which writes a label for every page move
 * it makes; when it next opens, the guesses find nothing new.
 */
import type { DatabaseSync } from "node:sqlite";
import { createResolver } from "@openmarch/core";
import { deriveLayers, type LayerRow } from "@/timeline/layerOrder";
import { readTimelineTables } from "@/timeline/timelineRows";
import { readPageGrid, type PageGrid } from "@/db-functions/timelinePageGrid";
import type { DB } from "./db";

/** How far a position may move, in field units, and still count as unchanged */
const SAME_POSITION = 1e-6;

interface Span {
    readonly id: number;
    readonly start: number;
    readonly end: number;
}

export interface GuessRows {
    readonly timelines: readonly Span[];
    readonly transitions: readonly (Span & { readonly timelineId: number })[];
    readonly assignments: readonly (Span & {
        readonly transitionId: number;
        readonly layer: number;
    })[];
}

/**
 * The page moves of a file without labels, by timeline id, with their page: every timeline either
 * old guess picks.
 *
 * 1. The page box's timeline (UI-25): the oldest timeline over exactly a page's box.
 * 2. The page delete's test (`isPageMove` before #1458): a timeline with at least one transition,
 *    each lying inside the same page's box, with every assignment at layer 0 covering its whole
 *    transition. This also picks Basic's moves over part of a page. (The old test skipped moves
 *    into a stored shape; migration 0033 has made those plain spots by the time this runs, so they
 *    count like any other.)
 *
 * Pure.
 */
export function guessPageMoves(
    grid: Pick<PageGrid, "pages">,
    { timelines, transitions, assignments }: GuessRows,
): Map<number, number> {
    const boxes = grid.pages.slice(1);
    const labels = new Map<number, number>();
    // 1. The oldest over each box
    for (const box of boxes) {
        const oldest = timelines
            .filter((l) => l.start === box.start && l.end === box.end)
            .sort((a, b) => a.id - b.id)[0];
        if (oldest) labels.set(oldest.id, box.id);
    }
    // 2. Layer-0 moves inside a box
    const rowsOf = new Map<number, GuessRows["assignments"][number][]>();
    for (const a of assignments) {
        const list = rowsOf.get(a.transitionId);
        if (list) list.push(a);
        else rowsOf.set(a.transitionId, [a]);
    }
    const transitionsOf = new Map<number, GuessRows["transitions"][number][]>();
    for (const t of transitions) {
        const list = transitionsOf.get(t.timelineId);
        if (list) list.push(t);
        else transitionsOf.set(t.timelineId, [t]);
    }
    for (const l of timelines) {
        if (labels.has(l.id)) continue;
        const owned = transitionsOf.get(l.id) ?? [];
        if (owned.length === 0) continue;
        const box = boxes.find((b) =>
            owned.every((t) => t.start >= b.start && t.end <= b.end),
        );
        if (!box) continue;
        const flat = owned.every((t) =>
            (rowsOf.get(t.id) ?? []).every(
                (a) => a.layer === 0 && a.start === t.start && a.end === t.end,
            ),
        );
        if (flat) labels.set(l.id, box.id);
    }
    return labels;
}

/** Every marcher's position at every beat, by marcher id. */
async function positions(
    db: DB,
    beats: number,
): Promise<Map<number, Float64Array>> {
    const resolver = createResolver((await readTimelineTables(db)).snapshot);
    const out = new Map<number, Float64Array>();
    for (const id of resolver.marcherIds()) {
        const xy = new Float64Array((beats + 1) * 2);
        for (let beat = 0; beat <= beats; beat++) {
            const [x, y] = resolver.positionAt(id, beat);
            xy[beat * 2] = x;
            xy[beat * 2 + 1] = y;
        }
        out.set(id, xy);
    }
    return out;
}

/** What `labelPageMovesOnOpen` did, for its tests and the parity check. */
export interface PageMovesOnOpenReport {
    /** The timelines it labelled, with their page */
    readonly labelled: ReadonlyMap<number, number>;
    /** Assignments whose layer changed */
    readonly rowsRestacked: number;
    /** Marchers whose position changed at some beat, sorted */
    readonly changedMarchers: readonly number[];
}

/**
 * Labels the page moves of the file open on `rawDb` (`orm` over the same connection) by the two
 * guesses, works out every layer, and writes the marchers whose playback changed to
 * `timeline_stacking_notice`, in one transaction. Labels already stored (a converted file's) stay.
 */
export async function labelPageMovesOnOpen(
    orm: DB,
    rawDb: DatabaseSync,
): Promise<PageMovesOnOpenReport> {
    const begun = !rawDb.isTransaction;
    if (begun) rawDb.exec("BEGIN IMMEDIATE");
    try {
        const report = await label(orm, rawDb);
        if (begun) rawDb.exec("COMMIT");
        return report;
    } catch (error) {
        if (begun) rawDb.exec("ROLLBACK");
        throw error;
    }
}

async function label(
    orm: DB,
    rawDb: DatabaseSync,
): Promise<PageMovesOnOpenReport> {
    const grid = await readPageGrid(orm);
    const beats = grid.beatIds.length;
    const rows = {
        timelines: rawDb
            .prepare(
                "SELECT id, start_beat AS start, end_beat AS end FROM timelines",
            )
            .all() as unknown as Span[],
        transitions: rawDb
            .prepare(
                "SELECT id, timeline_id AS timelineId, start_beat AS start, end_beat AS end FROM timeline_transitions",
            )
            .all() as unknown as GuessRows["transitions"][number][],
        assignments: rawDb
            .prepare(
                "SELECT id, transition_id AS transitionId, start_beat AS start, end_beat AS end, layer FROM timeline_assignments",
            )
            .all() as unknown as GuessRows["assignments"][number][],
    };
    const before = await positions(orm, beats);

    const labelled = guessPageMoves(grid, rows);
    const insert = rawDb.prepare(
        "INSERT OR IGNORE INTO timeline_page_moves (timeline_id, page_id) VALUES (?, ?)",
    );
    for (const [timelineId, pageId] of labelled) insert.run(timelineId, pageId);

    // Every layer from the rule; a pair the rule can't rank keeps the order it played in
    const layerRows = rawDb
        .prepare(
            `SELECT a.id AS id, a.marcher_id AS marcherId, a.start_beat AS start,
                    a.end_beat AS end, a.layer AS layer,
                    (p.timeline_id IS NOT NULL) AS base
               FROM timeline_assignments a
               JOIN timeline_transitions t ON t.id = a.transition_id
               LEFT JOIN timeline_page_moves p ON p.timeline_id = t.timeline_id`,
        )
        .all()
        .map(
            (r): LayerRow => ({
                id: Number(r.id),
                marcherId: Number(r.marcherId),
                start: Number(r.start),
                end: Number(r.end),
                layer: Number(r.layer),
                base: Number(r.base) === 1,
            }),
        );
    const { layers } = deriveLayers(layerRows);
    const update = rawDb.prepare(
        "UPDATE timeline_assignments SET layer = ? WHERE id = ?",
    );
    let rowsRestacked = 0;
    for (const row of layerRows) {
        const layer = layers.get(row.id)!;
        if (layer === row.layer) continue;
        update.run(layer, row.id);
        rowsRestacked++;
    }

    const changedMarchers: number[] = [];
    if (rowsRestacked > 0) {
        const after = await positions(orm, beats);
        for (const [id, xy] of after) {
            const old = before.get(id);
            if (
                !old ||
                old.some((v, i) => Math.abs(v - xy[i]!) > SAME_POSITION)
            )
                changedMarchers.push(id);
        }
        changedMarchers.sort((a, b) => a - b);
        const note = rawDb.prepare(
            "INSERT OR IGNORE INTO timeline_stacking_notice (marcher_id) VALUES (?)",
        );
        for (const id of changedMarchers) note.run(id);
    }
    return { labelled, rowsRestacked, changedMarchers };
}
