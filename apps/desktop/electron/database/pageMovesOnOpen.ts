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
import { createResolver, type Resolver } from "@openmarch/core";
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
 *    After a count-in (page 1 starting later than beat 1), also the oldest timeline over
 *    `[1, page 1's flag)`: until fork #1757 was fixed, page 1's box was drawn from home's flag,
 *    so a drag with page 1 selected made its move over that window.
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
    // 1b. Page 1's move over the count-in too, where page 1's box was drawn before fork #1757
    const first = boxes[0];
    if (first && first.start > 1) {
        const oldest = timelines
            .filter((l) => l.start === 1 && l.end === first.end)
            .sort((a, b) => a.id - b.id)[0];
        if (oldest) labels.set(oldest.id, first.id);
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

/** Where a span's winner changed, how many points inside it are compared (ends included). */
const SAMPLES_PER_SPAN = 8;

/**
 * The marchers whose playback changes when their rows' layers go from each row's `layer` to
 * `newLayers`, sorted. Only layers change, so playback can differ only over a span (between two
 * of the marcher's row edges) where a different row plays (R-2: the highest layer running); a
 * marcher is named when its position differs somewhere in such a span, compared between the two
 * resolvers at the span's ends and points inside it. Comparing whole counts alone would miss a
 * change inside one count (an arc and a direct move that meet on every count).
 *
 * Pure.
 */
export function marchersWhosePlaybackChanges(
    rows: readonly LayerRow[],
    newLayers: ReadonlyMap<number, number>,
    before: Pick<Resolver, "positionAt">,
    after: Pick<Resolver, "positionAt">,
): number[] {
    const byMarcher = new Map<number, LayerRow[]>();
    for (const row of rows) {
        const list = byMarcher.get(row.marcherId);
        if (list) list.push(row);
        else byMarcher.set(row.marcherId, [row]);
    }
    const winner = (
        list: readonly LayerRow[],
        at: number,
        layerOf: (r: LayerRow) => number,
    ) => {
        let best: LayerRow | undefined;
        for (const r of list)
            if (
                r.start <= at &&
                at < r.end &&
                (!best || layerOf(r) > layerOf(best))
            )
                best = r;
        return best?.id;
    };
    const changed: number[] = [];
    for (const [marcherId, list] of byMarcher) {
        const edges = [...new Set(list.flatMap((r) => [r.start, r.end]))].sort(
            (a, b) => a - b,
        );
        const differs = (a: number, b: number) => {
            for (let k = 0; k <= SAMPLES_PER_SPAN; k++) {
                const beat = a + ((b - a) * k) / SAMPLES_PER_SPAN;
                const [x0, y0] = before.positionAt(marcherId, beat);
                const [x1, y1] = after.positionAt(marcherId, beat);
                if (
                    Math.abs(x0 - x1) > SAME_POSITION ||
                    Math.abs(y0 - y1) > SAME_POSITION
                )
                    return true;
            }
            return false;
        };
        for (let i = 0; i + 1 < edges.length; i++) {
            const [a, b] = [edges[i]!, edges[i + 1]!];
            const was = winner(list, a, (r) => r.layer);
            const now = winner(list, a, (r) => newLayers.get(r.id) ?? r.layer);
            if (was !== now && differs(a, b)) {
                changed.push(marcherId);
                break;
            }
        }
    }
    return changed.sort((a, b) => a - b);
}

/** What `labelPageMovesOnOpen` did, for its tests and the parity check. */
export interface PageMovesOnOpenReport {
    /** The timelines it labelled, with their page */
    readonly labelled: ReadonlyMap<number, number>;
    /** Assignments whose layer changed */
    readonly rowsRestacked: number;
    /** Marchers named in the notice, sorted: playback changed by the layers, or `alsoChanged` */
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
    {
        alsoChanged = [],
    }: {
        /** Marchers the open changed another way, named in the same notice (a follow-the-leader
         * move into a stored shape that became direct, #505) */
        alsoChanged?: readonly number[];
    } = {},
): Promise<PageMovesOnOpenReport> {
    const begun = !rawDb.isTransaction;
    if (begun) rawDb.exec("BEGIN IMMEDIATE");
    try {
        const report = await label(orm, rawDb, alsoChanged);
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
    alsoChanged: readonly number[],
): Promise<PageMovesOnOpenReport> {
    const grid = await readPageGrid(orm);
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
    const before = createResolver((await readTimelineTables(orm)).snapshot);

    const labelled = guessPageMoves(grid, rows);
    const insert = rawDb.prepare(
        "INSERT OR IGNORE INTO timeline_page_moves (timeline_id, page_id) VALUES (?, ?)",
    );
    for (const [timelineId, pageId] of labelled) insert.run(timelineId, pageId);

    // Every layer from the rule; a pair the rule can't rank keeps the order it played in
    const layerRows = rawDb
        .prepare(
            `SELECT a.id AS id, a.marcher_id AS marcherId, a.start_beat AS start,
                    a.end_beat AS end, a.layer AS layer, a.rank_start_beat AS rankStart,
                    a.rank_end_beat AS rankEnd, (p.timeline_id IS NOT NULL) AS base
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
                rankStart: r.rankStart == null ? null : Number(r.rankStart),
                rankEnd: r.rankEnd == null ? null : Number(r.rankEnd),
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

    const restacked =
        rowsRestacked > 0
            ? marchersWhosePlaybackChanges(
                  layerRows,
                  layers,
                  before,
                  createResolver((await readTimelineTables(orm)).snapshot),
              )
            : [];
    const changedMarchers = [...new Set([...restacked, ...alsoChanged])].sort(
        (a, b) => a - b,
    );
    const note = rawDb.prepare(
        "INSERT OR IGNORE INTO timeline_stacking_notice (marcher_id) VALUES (?)",
    );
    for (const id of changedMarchers) note.run(id);
    return { labelled, rowsRestacked, changedMarchers };
}
