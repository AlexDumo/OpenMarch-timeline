/**
 * Stored shapes become plain end spots (ADR 0012 §8.8, fork #505), before migration
 * `0033_page_moves_no_stored_shapes` drops `timeline_shapes` and `timeline_transitions.dest_shape_id`.
 *
 * A transition into a stored shape had no spots of its own: playback sampled the shape for each
 * slot (spec R-13). This gives every slot the spot the shape gave it, as a row of
 * `timeline_slot_destinations`, and clears `dest_shape_id`, so the show plays the same without
 * the shape. SQL can't sample a circle, so this is code; the migration runner runs it first on
 * every path that runs 0033 (`DrizzleMigrationService`). The sampling is the resolver's as it was
 * before #505, copied here: the resolver no longer reads shapes.
 *
 * A follow-the-leader move into a shape followed the shape itself, with no trail route. With the
 * shape gone nothing is left to follow (I-T5′ now needs a trail), so it becomes a `direct` move to
 * the same spots.
 *
 * Runs with the file's triggers dropped (the migration runner drops them first), so it logs no
 * undo step and no change; 0033 clears undo and redo anyway. A file without the table, or with no
 * transition into a shape, is left as it is.
 */
import type { DatabaseSync } from "node:sqlite";

type XY = readonly [number, number];

export interface StoredShape {
    kind: string;
    geometry: Record<string, unknown>;
}

const dist = (a: XY, b: XY): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

const lerp = (a: XY, b: XY, t: number): XY =>
    t <= 0
        ? a
        : t >= 1
          ? b
          : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

const cumOf = (pts: readonly XY[]): number[] => {
    const c = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
        total += dist(pts[i - 1]!, pts[i]!);
        c.push(total);
    }
    return c;
};

function pointAtDistance(
    pts: readonly XY[],
    cum: readonly number[],
    d: number,
): XY {
    if (d <= 0) return pts[0]!;
    const L = cum[cum.length - 1]!;
    if (d >= L) return pts[pts.length - 1]!;
    let lo = 1;
    let hi = cum.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid]! >= d) hi = mid;
        else lo = mid + 1;
    }
    return lerp(
        pts[lo - 1]!,
        pts[lo]!,
        (d - cum[lo - 1]!) / (cum[lo]! - cum[lo - 1]!),
    );
}

const xy = (value: unknown): XY => {
    const [x, y] = value as [number, number];
    return [Number(x), Number(y)];
};

/** Sample `i` of `n`'s parameter: closed paths wrap, open paths span [0, 1] (R-13). */
const paramT = (closed: boolean, i: number, n: number): number =>
    closed ? i / n : n === 1 ? 0 : i / (n - 1);

/** The spots a stored shape gave `n` slots (spec R-13), as the resolver sampled them. */
export function sampleStoredShape(shape: StoredShape, n: number): XY[] {
    const g = shape.geometry;
    if (shape.kind === "block") {
        const origin = xy(g.origin);
        const spacing = xy(g.spacing);
        const cols = Number(g.cols);
        return Array.from(
            { length: n },
            (_, i): XY => [
                origin[0] + (i % cols) * spacing[0],
                origin[1] + Math.floor(i / cols) * spacing[1],
            ],
        );
    }
    if (shape.kind === "circle") {
        const center = xy(g.center);
        const radius = Number(g.radius);
        const start = Number(g.start_angle);
        const dir = g.clockwise ? -1 : 1;
        const L = 2 * Math.PI * radius;
        return Array.from({ length: n }, (_, i): XY => {
            const s = paramT(true, i, n) * L;
            const a = start + dir * (Math.max(0, Math.min(L, s)) / radius);
            return [
                center[0] + radius * Math.cos(a),
                center[1] + radius * Math.sin(a),
            ];
        });
    }
    let pts: XY[];
    let closed = false;
    if (shape.kind === "box") {
        const [x, y] = xy(g.origin);
        const w = Number(g.width);
        const h = Number(g.height);
        pts = [
            [x, y],
            [x + w, y],
            [x + w, y + h],
            [x, y + h],
            [x, y],
        ];
        closed = true;
    } else if (shape.kind === "line" || shape.kind === "freehand") {
        pts = (g.points as unknown[]).map(xy);
    } else {
        throw new Error(`Unknown stored shape kind "${shape.kind}"`);
    }
    const cum = cumOf(pts);
    const L = cum[cum.length - 1]!;
    return Array.from({ length: n }, (_, i) =>
        pointAtDistance(pts, cum, paramT(closed, i, n) * L),
    );
}

const hasColumn = (db: DatabaseSync, table: string, column: string) =>
    db
        .prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?")
        .get(table, column) !== undefined;

/** Whether the file still has transitions into stored shapes for `convertStoredShapesToSpots`. */
export function storedShapesPending(db: DatabaseSync): boolean {
    if (!hasColumn(db, "timeline_transitions", "dest_shape_id")) return false;
    return (
        db
            .prepare(
                "SELECT 1 FROM timeline_transitions WHERE dest_shape_id IS NOT NULL LIMIT 1",
            )
            .get() !== undefined
    );
}

/** What `convertStoredShapesToSpots` changed, for logs and tests. */
export interface StoredShapesConversion {
    /** Transitions that now hold their slots' spots */
    transitions: number[];
    /** Of those, the follow-the-leader moves that became `direct` */
    followToDirect: number[];
}

/** Gives every transition into a stored shape its slots' spots and clears the link (see above). */
export function convertStoredShapesToSpots(
    db: DatabaseSync,
): StoredShapesConversion {
    const done: StoredShapesConversion = {
        transitions: [],
        followToDirect: [],
    };
    if (!storedShapesPending(db)) return done;
    const rows = db
        .prepare(
            `SELECT t.id, t.slot_count, t.path_style, t.route_id, s.kind, s.geometry
               FROM timeline_transitions t
               JOIN timeline_shapes s ON s.id = t.dest_shape_id
              WHERE t.dest_shape_id IS NOT NULL
              ORDER BY t.id`,
        )
        .all() as {
        id: number;
        slot_count: number;
        path_style: string;
        route_id: number | null;
        kind: string;
        geometry: string;
    }[];
    const clearDestinations = db.prepare(
        "DELETE FROM timeline_slot_destinations WHERE transition_id = ?",
    );
    const insertDestination = db.prepare(
        "INSERT INTO timeline_slot_destinations (transition_id, slot_index, x, y) VALUES (?, ?, ?, ?)",
    );
    const clearLink = db.prepare(
        "UPDATE timeline_transitions SET dest_shape_id = NULL WHERE id = ?",
    );
    const toDirect = db.prepare(
        "UPDATE timeline_transitions SET path_style = 'direct', path_params = NULL WHERE id = ?",
    );
    for (const row of rows) {
        const spots = sampleStoredShape(
            {
                kind: row.kind,
                geometry: JSON.parse(row.geometry) as Record<string, unknown>,
            },
            row.slot_count,
        );
        clearDestinations.run(row.id);
        spots.forEach(([x, y], slot) =>
            insertDestination.run(row.id, slot, x, y),
        );
        // Direct first: until 0033 a follow-the-leader move needs a shape or a trail (CHECK
        // `timeline_transitions_ftl_shape_check`), so clearing the link first would fail
        if (row.path_style === "follow_the_leader" && row.route_id === null) {
            toDirect.run(row.id);
            done.followToDirect.push(row.id);
        }
        clearLink.run(row.id);
        done.transitions.push(row.id);
    }
    // A link to a shape that is missing (only possible with foreign keys off) names nothing to
    // sample; the join above skipped it, and it can't be played either way
    db.prepare(
        "UPDATE timeline_transitions SET path_style = 'direct', path_params = NULL WHERE dest_shape_id IS NOT NULL AND path_style = 'follow_the_leader' AND route_id IS NULL",
    ).run();
    db.prepare(
        "UPDATE timeline_transitions SET dest_shape_id = NULL WHERE dest_shape_id IS NOT NULL",
    ).run();
    return done;
}
