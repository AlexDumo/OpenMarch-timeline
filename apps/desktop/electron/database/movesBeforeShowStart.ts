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
 * - a timeline ending at or before beat 1 then holds nothing and goes, with the shape recipes
 *   saved on it (a recipe's `ON DELETE CASCADE`, done by hand since foreign keys may be off here).
 *
 * The file keeps its version: older builds read it as before, just without the moves. The undo
 * and redo stacks are emptied when anything goes, so no step puts a deleted row back. Run with the
 * history triggers dropped, so the cleanup is no undo step; the open backs the file up first
 * (`versionMarkPending`). One transaction.
 */
import type { DatabaseSync } from "node:sqlite";
import { emptyHistory } from "./emptyHistory";

/** The beat ordinal of show time 0: beat 0 has no length, so no move can end at or before it. */
export const SHOW_START_BEAT = 1;

const TABLES = [
    "timelines",
    "timeline_transitions",
    "timeline_assignments",
    "timeline_slot_destinations",
];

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

/** Deletes the moves that end before the show starts (see the file comment). */
export function dropMovesBeforeShowStart(db: DatabaseSync): void {
    if (!movesBeforeShowStartPending(db)) return;
    const early = `SELECT id FROM timeline_transitions WHERE end_beat <= ${SHOW_START_BEAT}`;
    const earlyTimelines = `SELECT id FROM timelines WHERE end_beat <= ${SHOW_START_BEAT}`;
    db.exec("BEGIN IMMEDIATE");
    try {
        if (hasTable(db, "timeline_lanes"))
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
        if (hasTable(db, "timeline_shape_recipes")) {
            if (hasTable(db, "timeline_shape_recipe_marchers"))
                db.exec(
                    `DELETE FROM timeline_shape_recipe_marchers WHERE recipe_id IN
                     (SELECT id FROM timeline_shape_recipes WHERE timeline_id IN (${earlyTimelines}))`,
                );
            db.exec(
                `DELETE FROM timeline_shape_recipes WHERE timeline_id IN (${earlyTimelines})`,
            );
        }
        db.exec(
            `DELETE FROM timelines WHERE end_beat <= ${SHOW_START_BEAT}
             AND id NOT IN (SELECT timeline_id FROM timeline_transitions)`,
        );
        emptyHistory(db);
        db.exec("COMMIT");
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}
