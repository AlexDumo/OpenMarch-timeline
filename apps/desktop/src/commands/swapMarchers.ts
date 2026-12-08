import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { queryClient } from "@/global/queryClient";
import { allItemsQueryOptions } from "@/hooks/queries/useItems";
import { lockedItemMarcherIdsInTransaction } from "@/db-functions/lockedItems";
import type { DbTransaction } from "@/db-functions/types";
import { getSelectedMarchers } from "@/stores/SelectedMarchersStore";
import {
    planCanvasEdit,
    snapIsolatedPlayheadToEnd,
    timelineCoordinateRecords,
    toTimelineMoves,
} from "@/timeline/timelineCoordinateWrites";
import { moveMarchersAndOfferFollowUp } from "@/timeline/timelineMoveThemToo";
import { refuse, succeed } from "./runCommand";
import { timelineRefusal } from "./timelineRefusals";
import type { CommandDefinition } from "./types";

const marcherId = z.number().int().positive();

const params = z
    .object({
        marchers: z
            .array(marcherId)
            .length(2)
            .refine(([a, b]) => a !== b, {
                message: "two different marchers",
            })
            .describe(
                "The two marchers (or props) to swap, by id. Each takes the other's position.",
            ),
    })
    .strict();

export type SwapMarchersParams = z.infer<typeof params>;

/**
 * The selected marchers a swap acts on: the selection without the locked items, which stay where
 * they are (props epic, fork #1239), as `useUnlockedOnly` gives the handlers
 */
function unlockedSelection(): number[] {
    const items = queryClient.getQueryData(allItemsQueryOptions().queryKey);
    const locked = new Set(
        (items ?? []).filter((i) => i.locked).map((i) => i.marcher_id),
    );
    return getSelectedMarchers()
        .map((m) => m.id)
        .filter((id) => !locked.has(id));
}

/**
 * **Swap marchers** (fork #1503's reference selection edit): two marchers exchange positions where
 * the timeline's selection edits (UI-9 Editing: the selected move's end, or the homes), as one
 * undo step. The person's surfaces swap the two selected; an agent names them.
 */
export const swapMarchersCommand: CommandDefinition<SwapMarchersParams> = {
    id: "swapMarchers",
    actionId: "swapMarchers",
    params,
    writes: true,
    forAgents: {
        name: "swap_marchers",
        titleKey: "commands.swapMarchers.title",
        descriptionKey: "commands.swapMarchers.description",
        destructive: true,
        idempotent: false,
    },
    fromSelection: () => ({ marchers: unlockedSelection() }),
    run: async ({ marchers }, ctx) => {
        // Where the selection edits, and where the two stand there, read at once as the key
        // press always did, before anything waits
        const plan = planCanvasEdit();
        if (!plan.ok) return timelineRefusal(plan.error);
        let records;
        try {
            records = timelineCoordinateRecords(plan.beat, marchers);
        } catch (error) {
            return timelineRefusal(error);
        }
        // The resolver drops a marcher it doesn't know: one not in the show
        if (records.length !== 2) {
            const known = new Set(records.map((r) => r.marcher_id));
            return refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", { param: "marchers" }),
                {
                    param: "marchers",
                    ids: marchers.filter((id) => !known.has(id)),
                },
            );
        }
        // A locked item stays put: the write would move only the other one
        const locked = await lockedItemMarcherIdsInTransaction(
            ctx.db as unknown as DbTransaction,
            marchers,
        );
        if (locked.size > 0)
            return refuse("locked", tolgee.t("commands.refusals.locked"), {
                param: "marchers",
                ids: [...locked],
            });
        const [a, b] = records as [
            (typeof records)[number],
            (typeof records)[number],
        ];
        const moves = toTimelineMoves([
            { ...a, x: b.x, y: b.y },
            { ...b, x: a.x, y: a.y },
        ]);
        const changed = { marchers: [a.marcher_id, b.marcher_id] };
        if (ctx.dryRun)
            return succeed(tolgee.t("commands.swapMarchers.summaryDryRun"), {
                changed,
                dryRun: true,
            });

        snapIsolatedPlayheadToEnd();
        let written;
        try {
            written = await moveMarchersAndOfferFollowUp({
                database: ctx.db,
                target: plan.target,
                moves,
            });
        } catch (error) {
            // Past the commit, the write stands: the runner says so
            if (ctx.committed()) throw error;
            return timelineRefusal(error);
        }
        if (!ctx.committed())
            return succeed(tolgee.t("commands.results.unchanged"), {
                changed: { marchers: [] },
            });
        const skipped = written.skipped?.marcherIds ?? [];
        return succeed(tolgee.t("commands.swapMarchers.summary"), {
            changed,
            ...(skipped.length > 0
                ? {
                      warnings: [
                          {
                              code: "kept_in_move",
                              message: tolgee.t("commands.warnings.keptInMove"),
                              ids: [...skipped],
                          },
                      ],
                  }
                : {}),
        });
    },
};
