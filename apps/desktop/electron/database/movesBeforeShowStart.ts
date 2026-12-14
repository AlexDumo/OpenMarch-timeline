/**
 * Moves that end before the show starts (fork #1764). Every show starts with the fixed,
 * zero-length beat 0 (`src/timeline/timeMap.ts`), so beat 1 is show time 0, the same moment as
 * beat 0. A move over `[0, 1)` has no counts: the timeline doesn't draw it (UI-5), Home shows and
 * edits the starting spots at beat 0, yet playback and every page after it read the move's
 * destinations from beat 1 on. Older builds could store one (a move dragged or resized down to
 * the show's start), and then the show played from wherever it went, not from the set made on
 * Home, while Home kept showing that set.
 *
 * Opening such a file deletes those moves, written as the file opens like the prop-turn move
 * (`propTurnsToFacing.ts`), so the show starts from its starting spots as Home shows them:
 *
 * - every transition ending at or before beat 1 goes, with its lanes, destinations and
 *   assignments, and so does any other assignment or Held mark ending there;
 * - a timeline ending at or before beat 1 then holds nothing and goes, with its page-move label
 *   (`timeline_page_moves`) and the shape recipes saved on it (both `ON DELETE CASCADE`, done by
 *   hand since foreign keys may be off here). A file saved before 0032 says which recipes those
 *   are (`timeline_id`), but the open runs 0032 first, which puts each at its move's end and drops
 *   the column: so the open reads them before its migrations (`recipesOnMovesBeforeShowStart`)
 *   and hands them to the cleanup;
 * - in a file that already stood its recipes at a count (0032) when it was saved, nothing says
 *   whose a recipe was, so a shape or ungroup mark standing after the starting spots but at or
 *   before beat 1 goes when it lists a marcher whose deleted move ends exactly there: that is
 *   where such a move's recipe was put (its move's end, or its timeline's). A mark there that
 *   lists none of them isn't that move's, so it stays, as does any designer data the moves don't
 *   explain. Order marks stand at a count of their own, not a move's end, so they stay;
 * - a route those moves walked that nobody walks any more goes too, with its lanes and links,
 *   as `sweepOrphanRoutesInTransaction` does after an edit (E-R3: every route is walked).
 *
 * The file keeps its version: older builds read it as before, just without the moves. The undo
 * and redo stacks are emptied when anything goes, so no step puts a deleted row back. Run with the
 * history triggers dropped, so the cleanup is no undo step; the open backs the file up first
 * (`versionMarkPending`). One transaction.
 */
import type { DatabaseSync } from "node:sqlite";
import { SHOW_START_BEAT } from "@/timeline/timeMap";
import { emptyHistory } from "./emptyHistory";

const TABLES = [
    "timelines",
    "timeline_transitions",
    "timeline_assignments",
    "timeline_slot_destinations",
];

/** Whether `table` has `column`. */
const hasColumn = (db: DatabaseSync, table: string, column: string): boolean =>
    db
        .prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`)
        .get(column) !== undefined;

/** Whether `table` exists in the file. */
const hasTable = (db: DatabaseSync, table: string): boolean =>
    db
        .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?",
        )
        .get(table) !== undefined;

/** Whether the file stores a move, a part of one, or a Held mark that ends before the show starts. */
export function movesBeforeShowStartPending(db: DatabaseSync): boolean {
    if (!TABLES.every((t) => hasTable(db, t))) return false;
    const ends = [
        "timelines",
        "timeline_transitions",
        "timeline_assignments",
        ...(hasTable(db, "timeline_held_marks") ? ["timeline_held_marks"] : []),
    ];
    return ends.some(
        (table) =>
            db
                .prepare(
                    `SELECT 1 FROM ${table} WHERE end_beat <= ${SHOW_START_BEAT} LIMIT 1`,
                )
                .get() !== undefined,
    );
}

/**
 * The shape recipes saved on a timeline that ends before the show starts, read while recipes
 * still hang off a move (`timeline_id`, before 0032): the open reads them before its migrations
 * and passes them to `dropMovesBeforeShowStart`, since 0032 puts each at its move's end and drops
 * the column that says whose it was. Null when the file's recipes don't hang off a move, or
 * nothing ends before the show starts.
 */
export function recipesOnMovesBeforeShowStart(
    db: DatabaseSync,
): readonly number[] | null {
    if (
        !movesBeforeShowStartPending(db) ||
        !hasTable(db, "timeline_shape_recipes") ||
        !hasColumn(db, "timeline_shape_recipes", "timeline_id")
    )
        return null;
    return db
        .prepare(
            `SELECT id FROM timeline_shape_recipes
              WHERE timeline_id IN (SELECT id FROM timelines WHERE end_beat <= ${SHOW_START_BEAT})
              ORDER BY id`,
        )
        .all()
        .map((r) => Number(r.id));
}

/**
 * Deletes the moves that end before the show starts (see the file comment). `savedOnThem` is what
 * `recipesOnMovesBeforeShowStart` read before the open's migrations: exactly those recipes go,
 * whatever the file's recipes look like now. Without it, the file's own columns say.
 */
export function dropMovesBeforeShowStart(
    db: DatabaseSync,
    savedOnThem: readonly number[] | null = null,
): void {
    if (!movesBeforeShowStartPending(db)) return;
    const early = `SELECT id FROM timeline_transitions WHERE end_beat <= ${SHOW_START_BEAT}`;
    const earlyTimelines = `SELECT id FROM timelines WHERE end_beat <= ${SHOW_START_BEAT}`;
    const lanes = hasTable(db, "timeline_lanes");
    const routes = hasTable(db, "timeline_routes");
    const atCount = savedOnThem === null && recipesStandAtCount(db);
    db.exec("BEGIN IMMEDIATE");
    try {
        if (atCount) readEarlyEnds(db, early);
        // The routes the early moves walk, read before their rows go
        if (routes) {
            db.exec("CREATE TEMP TABLE early_routes (id INTEGER PRIMARY KEY)");
            if (lanes)
                db.exec(
                    `INSERT OR IGNORE INTO early_routes
                     SELECT route_id FROM timeline_lanes WHERE transition_id IN (${early})`,
                );
            if (hasColumn(db, "timeline_transitions", "route_id"))
                db.exec(
                    `INSERT OR IGNORE INTO early_routes
                     SELECT route_id FROM timeline_transitions
                      WHERE end_beat <= ${SHOW_START_BEAT} AND route_id IS NOT NULL`,
                );
        }
        if (lanes)
            db.exec(
                `DELETE FROM timeline_lanes WHERE transition_id IN (${early})`,
            );
        db.exec(
            `DELETE FROM timeline_slot_destinations WHERE transition_id IN (${early})`,
        );
        db.exec(
            `DELETE FROM timeline_assignments
             WHERE transition_id IN (${early}) OR end_beat <= ${SHOW_START_BEAT}`,
        );
        db.exec(
            `DELETE FROM timeline_transitions WHERE end_beat <= ${SHOW_START_BEAT}`,
        );
        if (hasTable(db, "timeline_held_marks"))
            db.exec(
                `DELETE FROM timeline_held_marks WHERE end_beat <= ${SHOW_START_BEAT}`,
            );
        const earlyRecipes =
            savedOnThem === null
                ? earlyRecipesSql(db, earlyTimelines)
                : hasTable(db, "timeline_shape_recipes")
                  ? `SELECT value AS id FROM json_each('${JSON.stringify(savedOnThem.map(Number))}')`
                  : null;
        if (earlyRecipes) deleteRecipes(db, earlyRecipes);
        const goneTimelines = `SELECT id FROM timelines WHERE end_beat <= ${SHOW_START_BEAT}
             AND id NOT IN (SELECT timeline_id FROM timeline_transitions)`;
        if (hasTable(db, "timeline_page_moves"))
            db.exec(
                `DELETE FROM timeline_page_moves WHERE timeline_id IN (${goneTimelines})`,
            );
        db.exec(`DELETE FROM timelines WHERE id IN (${goneTimelines})`);
        if (routes) {
            sweepEarlyRoutes(db, lanes);
            db.exec("DROP TABLE temp.early_routes");
        }
        if (atCount) db.exec("DROP TABLE temp.early_ends");
        emptyHistory(db);
        db.exec("COMMIT");
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

/**
 * Notes in `temp.early_ends` where each early move of each marcher ends (its own end and its
 * timeline's), read before their rows go: the shape marks such a move left stand there and list
 * its marcher. `early` selects the early moves' ids.
 */
function readEarlyEnds(db: DatabaseSync, early: string): void {
    db.exec(
        "CREATE TEMP TABLE early_ends (marcher_id INTEGER NOT NULL, end_beat REAL NOT NULL)",
    );
    db.exec(
        `INSERT INTO temp.early_ends
         SELECT marcher_id, end_beat FROM timeline_assignments
          WHERE transition_id IN (${early}) OR end_beat <= ${SHOW_START_BEAT}
         UNION
         SELECT a.marcher_id, t.end_beat FROM timeline_assignments a
           JOIN timeline_transitions t ON t.id = a.transition_id
          WHERE t.end_beat <= ${SHOW_START_BEAT}
         UNION
         SELECT a.marcher_id, tl.end_beat FROM timeline_assignments a
           JOIN timeline_transitions t ON t.id = a.transition_id
           JOIN timelines tl ON tl.id = t.timeline_id
          WHERE tl.end_beat <= ${SHOW_START_BEAT}`,
    );
}

/**
 * Deletes the recipes `ids` selects, and their members. The ids are read once, first: which marks
 * go can depend on whom they list, and their members go first.
 */
function deleteRecipes(db: DatabaseSync, ids: string): void {
    db.exec(`CREATE TEMP TABLE early_recipes AS SELECT id FROM (${ids})`);
    if (hasTable(db, "timeline_shape_recipe_marchers"))
        db.exec(
            "DELETE FROM timeline_shape_recipe_marchers WHERE recipe_id IN (SELECT id FROM temp.early_recipes)",
        );
    db.exec(
        "DELETE FROM timeline_shape_recipes WHERE id IN (SELECT id FROM temp.early_recipes)",
    );
    db.exec("DROP TABLE temp.early_recipes");
}

/** Whether the file's shape recipes stand at a count (0032), not on a move */
function recipesStandAtCount(db: DatabaseSync): boolean {
    return (
        hasTable(db, "timeline_shape_recipes") &&
        !hasColumn(db, "timeline_shape_recipes", "timeline_id") &&
        hasColumn(db, "timeline_shape_recipes", "beat")
    );
}

/**
 * The shape recipes the early moves leave behind (see the file comment), as a query of their ids,
 * or null when the file has no recipes. A recipe hangs off a move (`timeline_id`) before 0032 and
 * stands at a count (`beat`) after it: there, in a file saved that way, only a shape or ungroup
 * mark that lists a marcher at a count one of its early moves ends (`temp.early_ends`, filled by
 * `dropMovesBeforeShowStart`).
 */
function earlyRecipesSql(
    db: DatabaseSync,
    earlyTimelines: string,
): string | null {
    if (!hasTable(db, "timeline_shape_recipes")) return null;
    if (hasColumn(db, "timeline_shape_recipes", "timeline_id"))
        return `SELECT id FROM timeline_shape_recipes WHERE timeline_id IN (${earlyTimelines})`;
    if (
        !recipesStandAtCount(db) ||
        !hasTable(db, "timeline_shape_recipe_marchers")
    )
        return null;
    return `SELECT r.id FROM timeline_shape_recipes r
             WHERE r.beat > 0 AND r.beat <= ${SHOW_START_BEAT} AND r.kind NOT IN ('order', 'orderClear')
               AND EXISTS (SELECT 1 FROM timeline_shape_recipe_marchers m
                             JOIN temp.early_ends e ON e.marcher_id = m.marcher_id
                            WHERE m.recipe_id = r.id AND abs(e.end_beat - r.beat) < 1e-9)`;
}

/**
 * Deletes the routes in `temp.early_routes` that nobody walks now: no lane of theirs holds a
 * marcher and no move follows them (the rule `sweepOrphanRoutesInTransaction` and E-R3 use).
 * Their lanes go first, then their links in `timeline_route_sources`, then the routes.
 */
function sweepEarlyRoutes(db: DatabaseSync, lanes: boolean): void {
    const walkedByLane = lanes
        ? `EXISTS (SELECT 1 FROM timeline_lanes l
                     JOIN timeline_assignments a
                       ON a.transition_id = l.transition_id AND a.slot_index = l.slot_index
                    WHERE l.route_id = r.id)`
        : "0";
    const walkedByMove = hasColumn(db, "timeline_transitions", "route_id")
        ? "EXISTS (SELECT 1 FROM timeline_transitions t WHERE t.route_id = r.id)"
        : "0";
    db.exec(
        `DELETE FROM temp.early_routes WHERE id IN
         (SELECT r.id FROM timeline_routes r WHERE ${walkedByLane} OR ${walkedByMove})`,
    );
    const orphans = "SELECT id FROM temp.early_routes";
    if (lanes)
        db.exec(`DELETE FROM timeline_lanes WHERE route_id IN (${orphans})`);
    if (hasTable(db, "timeline_route_sources"))
        db.exec(
            `DELETE FROM timeline_route_sources
             WHERE route_id IN (${orphans}) OR source_route_id IN (${orphans})`,
        );
    db.exec(`DELETE FROM timeline_routes WHERE id IN (${orphans})`);
}
