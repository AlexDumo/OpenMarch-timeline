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
 * SQL test on the row whose marcher and layer are `marcher` and `layer`.
 */
export const buriedAtSql = ({
    marcher,
    layer,
    beat,
}: {
    marcher: SQL;
    layer: SQL;
    beat: SQL;
}): SQL => sql`EXISTS (
    SELECT 1 FROM timeline_assignments over_row
     WHERE over_row.marcher_id = ${marcher} AND over_row.layer > ${layer}
       AND over_row.start_beat < ${beat} - 1e-9 AND over_row.end_beat > ${beat} + 1e-9
)`;
