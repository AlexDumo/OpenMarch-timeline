import type { ExactPath } from "@openmarch/core";
import type { DbConnection } from "@/db-functions/types";
import { TimelineWriteError } from "@/db-functions/timelineErrors";
import { moveMarchersInTarget } from "@/db-functions/timelineMoves";
import { setExactPathAtCountInTransaction } from "@/db-functions/timelineExactPaths";
import { marcherName, routeRefusal } from "@/db-functions/timelineRoutes";
import { dropPartsAfterGoneInTransaction } from "@/db-functions/timelineShapeWalk";
import { timelineErrorMessage } from "@/timeline/timelineErrorMessages";

/** What saving a take wrote: the marchers whose paths were saved, and why the others weren't */
export interface TakeWritten {
    readonly saved: readonly number[];
    readonly skipped: ReadonlyMap<number, string>;
}

/**
 * Writes a Record path take over `[start, end]` as one edit: each marcher moved to its end spot
 * (`moves`) in the window's move, made or joined as a drag over it would (passing any flags
 * inside), and its recorded walk (`paths`) stored as that move's exact path. A marcher who can't
 * walk a recorded path there (a hold that ends it early, a follow move, an end spot kept so no
 * move over the window was written for it, Held ones too) keeps its old way there and is named in
 * `skipped`; the others' takes still save. A take that replaces part of a walk round a shape cut
 * in parts leaves the parts after it walking straight to their end spots
 * (`dropPartsAfterGoneInTransaction`).
 */
export async function writeTake({
    database,
    start,
    end,
    paths,
    moves,
}: {
    database: DbConnection;
    start: number;
    end: number;
    paths: readonly { marcherId: number; path: ExactPath }[];
    moves: readonly { marcherId: number; x: number; y: number }[];
}): Promise<TakeWritten> {
    const saved: number[] = [];
    const skipped = new Map<number, string>();
    await moveMarchersInTarget({
        db: database,
        target: { kind: "range", start, end },
        moves: [...moves],
        // Called with the count the edit wrote at, not a move: each walk goes to the move its
        // marcher arrives in there
        afterWrite: async (tx, beat, marcherIds) => {
            let wrote = false;
            for (const { marcherId, path } of paths) {
                if (!marcherIds.includes(marcherId)) continue;
                const refused = await exactPathRefusal(() =>
                    setExactPathAtCountInTransaction({
                        tx,
                        start,
                        beat,
                        marcherId,
                        path,
                    }),
                );
                if (refused !== null) {
                    skipped.set(marcherId, refused);
                    continue;
                }
                if (!saved.includes(marcherId)) saved.push(marcherId);
                wrote = true;
            }
            // A take over a walk's part leaves the parts after it walking straight to their end
            // spots, not a stretch of the old walk with no link
            await dropPartsAfterGoneInTransaction(tx, marcherIds);
            return wrote;
        },
    });
    // One the edit wrote nothing for (an end spot kept inside a hold) has no move to walk there
    for (const { marcherId } of paths)
        if (!saved.includes(marcherId) && !skipped.has(marcherId))
            skipped.set(
                marcherId,
                timelineErrorMessage(
                    new TimelineWriteError(
                        "E-ARGS",
                        routeRefusal.notInMove(
                            await marcherName(database, marcherId),
                        ),
                    ),
                ),
            );
    return { saved, skipped };
}

/**
 * Runs a write that may refuse (a `TimelineWriteError` with text, thrown before it writes): its
 * reason, or null when it wrote. Anything else is thrown on, failing the take's save.
 */
async function exactPathRefusal(
    write: () => Promise<unknown>,
): Promise<string | null> {
    try {
        await write();
        return null;
    } catch (error) {
        // A refusal for the user (it carries its text) is checked before anything is written
        if (error instanceof TimelineWriteError && error.text)
            return timelineErrorMessage(error);
        throw error;
    }
}
