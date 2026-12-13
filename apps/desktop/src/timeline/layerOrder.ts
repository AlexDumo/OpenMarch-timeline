/**
 * How moves stack (ADR 0012 §8.2, spec §6.2 L-1 to L-5, D-18; fork #1458): every assignment's
 * `layer` is worked out from the timeline, never chosen by an edit.
 *
 * - **L-1:** a page's own move (a base row: its timeline is in `timeline_page_moves`) sits under
 *   every move drawn by hand where they overlap. Base rows rank among themselves by L-2 and L-3.
 * - **L-2:** between two overlapping rows of one marcher of the same kind, the later start wins.
 * - **L-3:** on the same start, the shorter wins; the longer one resumes after it.
 * - **A cut never changes who plays** (ADR 0012 §8.2, 2026-12-13): L-2 and L-3 read a row's rank
 *   counts, the start and end of the row it was cut from (`rankStart`, `rankEnd`), where a cut
 *   set them, else its own.
 * - **L-4:** two rows of one marcher of the same kind over exactly the same counts can't be ranked,
 *   so an edit that would make them is refused (`E-ARGS`, `LayerClash`).
 * - **L-5:** a row's layer is 0 if it beats no row it overlaps; otherwise one more than the highest
 *   layer among the overlapping rows it beats. A row that would need more than 1000 is refused
 *   (`E-A3`).
 *
 * Pure: the layer module (`db-functions/timelineLayers.ts`) reads the rows and writes the result.
 */

/** The highest layer a row may have (spec I-N2). */
export const MAX_LAYER = 1000;

/** One assignment, as the rule reads it. */
export interface LayerRow {
    readonly id: number;
    readonly marcherId: number;
    readonly start: number;
    readonly end: number;
    /** A page's own move (L-1) */
    readonly base: boolean;
    /** The layer it has now: only `keepWinner` reads it, to rank two rows L-4 can't */
    readonly layer: number;
    /** The start it ranks from (a cut's later part: the cut row's start); null or absent: `start` */
    readonly rankStart?: number | null;
    /** The end it ranks to (a cut's earlier part: the cut row's end); null or absent: `end` */
    readonly rankEnd?: number | null;
}

/** The start and end `row` ranks by (L-2, L-3): the row it was cut from, or its own. */
export const rankSpan = (row: LayerRow): [number, number] => [
    row.rankStart ?? row.start,
    row.rankEnd ?? row.end,
];

/** Two rows of one marcher of the same kind over the same counts (L-4). */
export interface LayerClash {
    readonly marcherId: number;
    readonly start: number;
    readonly end: number;
    readonly base: boolean;
    readonly rowIds: readonly [number, number];
}

export interface DerivedLayers {
    /** Every row's layer, by assignment id */
    readonly layers: Map<number, number>;
    /** L-4 pairs; ranked by the rows' layers then (`keepWinner`), refused otherwise */
    readonly clashes: readonly LayerClash[];
    /** Rows that would need a layer above `MAX_LAYER` (L-5) */
    readonly tooHigh: readonly LayerRow[];
}

/**
 * The order the rule ranks one marcher's rows in, lowest first: base rows first, then the earlier
 * start, then the later end. Every row a row beats comes before it. Two rows the rule can't rank
 * (L-4) are ordered by their layers now, then by id, which is how a file from before the rule is
 * read without changing who plays there (`keepWinner`).
 */
const rankOrder = (a: LayerRow, b: LayerRow): number =>
    Number(a.base === false) - Number(b.base === false) ||
    rankSpan(a)[0] - rankSpan(b)[0] ||
    rankSpan(b)[1] - rankSpan(a)[1] ||
    a.layer - b.layer ||
    a.id - b.id;

const overlap = (a: LayerRow, b: LayerRow): boolean =>
    a.start < b.end && b.start < a.end;

/**
 * Works out every row's layer from L-1 to L-5 (see the module comment). `rows` may hold several
 * marchers; each marcher's rows are ranked on their own.
 */
export function deriveLayers(rows: readonly LayerRow[]): DerivedLayers {
    const byMarcher = new Map<number, LayerRow[]>();
    for (const row of rows) {
        const list = byMarcher.get(row.marcherId);
        if (list) list.push(row);
        else byMarcher.set(row.marcherId, [row]);
    }
    const layers = new Map<number, number>();
    const clashes: LayerClash[] = [];
    const tooHigh: LayerRow[] = [];
    for (const list of byMarcher.values()) {
        list.sort(rankOrder);
        const derived: number[] = [];
        for (let i = 0; i < list.length; i++) {
            const row = list[i]!;
            let layer = 0;
            for (let j = 0; j < i; j++) {
                const below = list[j]!;
                if (!overlap(below, row)) continue;
                layer = Math.max(layer, derived[j]! + 1);
                if (
                    below.base === row.base &&
                    below.start === row.start &&
                    below.end === row.end
                )
                    clashes.push({
                        marcherId: row.marcherId,
                        start: row.start,
                        end: row.end,
                        base: row.base,
                        rowIds: [below.id, row.id],
                    });
            }
            if (layer > MAX_LAYER) tooHigh.push(row);
            derived.push(layer);
            layers.set(row.id, Math.min(layer, MAX_LAYER));
        }
    }
    return { layers, clashes, tooHigh };
}

/**
 * Who plays at each beat, by the resolver's rule (R-2: the highest layer among the rows running
 * there), from `layers`. For tests and the parity check: the winner by layer must match the rule
 * read straight off the rows (the latest start, then the shortest; base rows only where nothing
 * else runs).
 */
export function winnerAt(
    rows: readonly LayerRow[],
    layers: ReadonlyMap<number, number>,
    beat: number,
): LayerRow | undefined {
    let best: LayerRow | undefined;
    for (const row of rows) {
        if (row.start > beat || beat >= row.end) continue;
        if (
            best === undefined ||
            (layers.get(row.id) ?? 0) > (layers.get(best.id) ?? 0)
        )
            best = row;
    }
    return best;
}
