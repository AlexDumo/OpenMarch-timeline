import type { QueryClient } from "@tanstack/react-query";
import { db } from "@/global/database/db";
import { transactionWithHistory } from "@/db-functions/history";
import { plainWalkEndsAt } from "@/db-functions/shapeWalkUpkeep";
import {
    deleteShapeRecipeInTransaction,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
import { historyKeys } from "@/hooks/queries/useHistory";
import {
    timelineCoordinateRecords,
    transformMarchersInSelection,
    type CanvasEditPlan,
} from "@/timeline/timelineCoordinateWrites";
import { toastTimelineError } from "@/timeline/timelineErrorMessages";
import { invalidatePlacedBoxes } from "./placedBoxStore";

type Mark = Pick<StoredShapeRecipe, "id" | "shapeKey" | "beat" | "members">;

/**
 * **Make shape match previous page** (ADR 0006 §8.5): deletes shape mark `mark` and puts its
 * members back on the spots the shape's previous mark (`previous`, same `shapeKey`) carries them
 * to, as one edit at the edit window `plan`, which stands at the mark's count. The members both
 * marks list go back to where they stand at the previous mark's count; a member only the later
 * mark lists stays where it is. A member walking round the shape to the mark (the bean, P8) goes
 * back to where its walk takes it round the shape where the walk starts, so the walk is static
 * again (`plainWalkEndsAt`). The positions go through the canvas drag's path, so a Basic page
 * whose members end up where the page started lets them follow from before again (a drag back),
 * and the page then carries the previous mark. Positions and mark are one undo step. False when
 * the write failed (a toast says why).
 */
export async function writeMatchPreviousPage({
    mark,
    previous,
    plan,
    queryClient,
    failure,
}: {
    mark: Mark;
    previous: Pick<StoredShapeRecipe, "beat" | "members">;
    plan: CanvasEditPlan;
    queryClient: QueryClient;
    /** The toast's title if the write fails */
    failure: string;
}): Promise<boolean> {
    const listed = new Set(previous.members.map((m) => m.marcherId));
    const marcherIds = mark.members
        .map((m) => m.marcherId)
        .filter((id) => listed.has(id));
    let carried: Map<number, { x: number; y: number }>;
    try {
        carried = new Map(
            timelineCoordinateRecords(previous.beat, marcherIds).map((c) => [
                c.marcher_id,
                { x: c.x, y: c.y },
            ]),
        );
        for (const [id, [x, y]] of await plainWalkEndsAt(
            db,
            mark.shapeKey,
            mark.beat,
            marcherIds,
        ))
            carried.set(id, { x, y });
    } catch (e) {
        toastTimelineError(e, failure);
        return false;
    }
    let deleted = false;
    const deleteMark = async (
        tx: Parameters<typeof deleteShapeRecipeInTransaction>[0],
    ) => {
        if (deleted) return;
        deleted = true;
        await deleteShapeRecipeInTransaction(tx, mark.id);
    };
    try {
        if (marcherIds.length > 0)
            await transformMarchersInSelection({
                db,
                marcherIds,
                plan,
                keepPlayhead: true,
                // The mark is this edit's to delete: placed shapes aren't kept up to date around it
                writesShapes: true,
                transform: (current) =>
                    current.flatMap((c) => {
                        const to = carried.get(c.marcher_id);
                        return to ? [{ ...c, x: to.x, y: to.y }] : [];
                    }),
                afterWrite: async (tx) => {
                    await deleteMark(tx);
                    return true;
                },
            });
        // Nobody moved (the mark changed only the shape, not where anyone stands): the mark goes
        // in an edit of its own
        if (!deleted)
            await transactionWithHistory(db, "matchPreviousShape", deleteMark);
    } catch (e) {
        toastTimelineError(e, failure);
        return false;
    } finally {
        invalidatePlacedBoxes();
    }
    // Not a React Query mutation, so refresh what one would
    void queryClient.invalidateQueries({ queryKey: historyKeys.all() });
    return true;
}
