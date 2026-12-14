import { inArray } from "drizzle-orm";
import { schema } from "@/global/database/db";
import type { DbTransaction } from "./types";
import type { DatabaseTimelineAssignment } from "./timelineAssignments";
import { removeAssignmentRowsInTransaction } from "./timelineMembership";
import { deleteTimelinesInTransaction } from "./timelines";
import { dropUngroupedLeavers } from "./shapeRecipes";

/**
 * A helper the move writers share (`timelineMoves`, `timelinePointMoves`, `timelineUnset` and
 * the holds cuts in `timelineMoveCuts`), kept apart so those modules don't import each other.
 */

/**
 * Deletes `rows` (marchers' own page moves, `ownPageMoves`) with their one-slot
 * transitions, and then each of their timelines that has no transition left, children first.
 *
 * With `tidyShared` (Basic's writes, whose rows may be slots of a converted page's shared
 * transition), a shared transition they leave is compacted (`compact`) and one they empty is
 * deleted, so the edit makes no vacant slot (D-VACANT). A vacancy already in the last slot, or in
 * a transition sharing a marcher with an inheriting follow-the-leader one, stays (`compact`).
 *
 * An emptied page move goes too, even where a move drawn by hand shares its range: that move
 * stays a clip, and the page has no move until marchers are added (owner, 2026-10-18; ADR 0012
 * §8.2). Ungrouped marks at the moves' ends let go of `dropLeavers`,
 * the marchers the edit clears off them (`dropUngroupedLeavers`). A shape keeps them listed here:
 * off their spots they show as open spots (ADR 0006 §9.1, ADR 0012 §8.4). Clear this page and
 * Remove keyframe take them out of a shape at its own count afterwards
 * (`leaveShapesAtCountInTransaction`); the hold commands don't.
 */
export const clearOwnPageMoves = async (
    tx: DbTransaction,
    rows: readonly DatabaseTimelineAssignment[],
    {
        tidyShared = false,
        dropLeavers = [],
    }: {
        tidyShared?: boolean;
        /** The marchers cleared off these moves, who leave the ungrouped marks at their ends */
        dropLeavers?: readonly number[];
    } = {},
): Promise<void> => {
    if (rows.length === 0) return;
    const t = schema.timeline_transitions;
    const timelineIds = (
        await tx
            .selectDistinct({ id: t.timeline_id })
            .from(t)
            .where(
                inArray(
                    t.id,
                    rows.map((r) => r.transition_id),
                ),
            )
            .all()
    ).map((r) => r.id);
    await removeAssignmentRowsInTransaction({
        tx,
        removed: rows,
        compact: tidyShared,
        deleteEmptied: tidyShared,
    });
    // An Ungroup on a page they're cleared off no longer claims them (`dropUngroupedLeavers`)
    await dropUngroupedLeavers(tx, timelineIds, dropLeavers);
    const left = new Set(
        (
            await tx
                .selectDistinct({ id: t.timeline_id })
                .from(t)
                .where(inArray(t.timeline_id, timelineIds))
                .all()
        ).map((r) => r.id),
    );
    const emptied = timelineIds.filter((id) => !left.has(id));
    await deleteTimelinesInTransaction({
        tx,
        timelineIds: new Set(emptied),
    });
};
