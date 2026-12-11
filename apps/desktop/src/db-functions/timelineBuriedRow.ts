import { sql, type SQL } from "drizzle-orm";

/**
 * **A buried row** (#1571, #1572; ADR 0012 §8.2): a marcher's row ending at count `beat` is buried
 * there when a row of the same marcher on a higher layer runs across `beat` (starts before it and
 * ends after it). The marcher is still moving on that higher row at `beat`, so the buried row's end
 * never plays and it arrives nowhere. A page's own move under a move drawn by hand that was dragged
 * to end later is the usual case.
 *
 * The one rule for "this row arrives here", shared by the shape upkeep (`anyMemberArrivesAt` in
 * `shapeRecipeUpkeep`) and a Held mark's arrival (`arrivalRowSql` in `timelineHeldArrival`), as a
 * SQL test on the row whose marcher and layer are `marcher` and `layer`. With `rows`, the rows looked
 * at are those instead of `timeline_assignments` as it stands (`assignmentsBeforeEditSql`).
 */
export const buriedAtSql = ({
    marcher,
    layer,
    beat,
    rows = sql`timeline_assignments`,
}: {
    marcher: SQL;
    layer: SQL;
    beat: SQL;
    rows?: SQL;
}): SQL => sql`EXISTS (
    SELECT 1 FROM ${rows} over_row
     WHERE over_row.marcher_id = ${marcher} AND over_row.layer > ${layer}
       AND over_row.start_beat < ${beat} - 1e-9 AND over_row.end_beat > ${beat} + 1e-9
)`;

/**
 * `timeline_assignments` as it stood before the edit running in this transaction, as a SQL table
 * expression with the columns `buriedAtSql` reads (`id`, `marcher_id`, `layer`, `start_beat`,
 * `end_beat`): the rows the edit hasn't touched, plus each row it touched as it was before its
 * first change, from `timeline_change_log` (not yet drained while the edit's upkeep runs). A row
 * the edit inserted is left out. Only rows reaching count `around` (starting before it and ending
 * at it or later), all that a test of what played at `around` reads. Binds no list of row ids.
 */
export const assignmentsBeforeEditSql = (around: number): SQL => sql`(
    SELECT id, marcher_id, layer, start_beat, end_beat FROM timeline_assignments
     WHERE start_beat < ${around} - 1e-9 AND end_beat > ${around} - 1e-9
       AND NOT EXISTS (
            SELECT 1 FROM timeline_change_log touched
             WHERE touched.tbl = 'assignments' AND touched.row_id = timeline_assignments.id
       )
    UNION ALL
    SELECT * FROM (
        SELECT first_change.row_id AS id,
               json_extract(first_change.before, '$.marcher') AS marcher_id,
               json_extract(first_change.before, '$.layer') AS layer,
               json_extract(first_change.before, '$.start') AS start_beat,
               json_extract(first_change.before, '$.end') AS end_beat
          FROM timeline_change_log first_change
         WHERE first_change.tbl = 'assignments' AND first_change.before IS NOT NULL
           AND first_change.seq = (
                SELECT MIN(earlier.seq) FROM timeline_change_log earlier
                 WHERE earlier.tbl = 'assignments' AND earlier.row_id = first_change.row_id
           )
    ) WHERE start_beat < ${around} - 1e-9 AND end_beat > ${around} - 1e-9
)`;
