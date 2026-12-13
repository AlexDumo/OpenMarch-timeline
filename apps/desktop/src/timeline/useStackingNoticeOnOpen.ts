import { useEffect } from "react";
import { asc, eq } from "drizzle-orm";
import { toast } from "sonner";
import tolgee from "@/global/singletons/Tolgee";
import { db, schema } from "@/global/database/db";
import type { DbConnection } from "@/db-functions/types";

/** How many drill numbers the notice names before "…" */
const NAMED = 12;

/**
 * The marchers whose playback changed when the open file's page moves were labelled
 * (`labelPageMovesOnOpen`, ADR 0012 §8.2) or its follow-the-leader moves into a stored shape became
 * direct (`convertStoredShapesToSpots`, §8.8), as drill numbers in drill order, and empties the list so
 * the notice shows once. Empty for a file the open didn't change, or one from before the table.
 */
export async function takeStackingNotice(
    database: DbConnection,
): Promise<string[]> {
    const N = schema.timeline_stacking_notice;
    const M = schema.marchers;
    let rows: { prefix: string; order: number }[];
    try {
        rows = await database
            .select({ prefix: M.drill_prefix, order: M.drill_order })
            .from(N)
            .innerJoin(M, eq(M.id, N.marcher_id))
            .orderBy(asc(M.drill_prefix), asc(M.drill_order))
            .all();
    } catch {
        // A file this build hasn't migrated has no such table
        return [];
    }
    if (rows.length > 0) await database.delete(N).run();
    return rows.map((r) => `${r.prefix}${r.order}`);
}

/**
 * Once a file opens (`fileOpen` becomes true): if labelling its page moves (ADR 0012 §8.2, fork
 * #1458) or dropping its stored shapes (§8.8, #505) changed how anyone plays, one notice names
 * them, in one wording for both causes.
 */
export function useStackingNoticeOnOpen(fileOpen: boolean) {
    useEffect(() => {
        if (!fileOpen) return;
        void takeStackingNotice(db).then((marchers) => {
            if (marchers.length === 0) return;
            const shown = marchers.slice(0, NAMED);
            toast.info(
                tolgee.t("timeline.stackingNotice", {
                    count: marchers.length,
                    marchers:
                        shown.join(", ") +
                        (marchers.length > shown.length ? ", …" : ""),
                }),
                { duration: 20_000 },
            );
        });
    }, [fileOpen]);
}
