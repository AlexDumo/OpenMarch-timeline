import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { queryClient } from "@/global/queryClient";
import { allItemsQueryOptions } from "@/hooks/queries/useItems";
import { lockedItemMarcherIdsInTransaction } from "@/db-functions/lockedItems";
import type { DbTransaction } from "@/db-functions/types";
import type {
    TimelineEditTarget,
    TimelineMarcherMove,
} from "@/db-functions/timelineMoves";
import { getSelectedMarchers } from "@/stores/SelectedMarchersStore";
import {
    planCanvasEdit,
    snapIsolatedPlayheadToEnd,
    timelineCoordinateRecords,
    toTimelineMoves,
} from "@/timeline/timelineCoordinateWrites";
import { moveMarchersAndOfferFollowUp } from "@/timeline/timelineMoveThemToo";
import { withoutLockedMarchers } from "@/timeline/basicLocks";
import { basicLockedRefusal } from "@/timeline/timelineEditRefusals";
import { timelineResolverSettled } from "@/timeline/timelineStore";
import { refuse, succeed } from "./runCommand";
import { timelineRefusal } from "./timelineRefusals";
import type { CommandRefusal, CommandWarning } from "./result";
import type { CommandContext, CommandDefinition } from "./types";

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

/** A warning naming `ids`, when there are any */
const warningFor = (code: string, key: string, ids: readonly number[]) =>
    ids.length > 0 ? [{ code, message: tolgee.t(key), ids: [...ids] }] : [];

/**
 * What the swap writes, where the timeline's selection edits: read at once, as the key press
 * always did, before anything waits. A refusal when it can't.
 */
interface PlannedSwap {
    readonly target: TimelineEditTarget;
    readonly moves: TimelineMarcherMove[];
    /** The marchers the swap moves: both, unless Basic keeps one where it is */
    readonly moved: number[];
    readonly warnings: CommandWarning[];
}

async function planSwap(
    marchers: readonly number[],
    ctx: CommandContext,
): Promise<PlannedSwap | { refusal: CommandRefusal }> {
    const plan = planCanvasEdit();
    if (!plan.ok) return { refusal: timelineRefusal(plan.error) };
    let records;
    try {
        records = timelineCoordinateRecords(plan.beat, marchers);
    } catch (error) {
        return { refusal: timelineRefusal(error) };
    }
    // The resolver drops a marcher it doesn't know: one not in the show
    if (records.length !== 2) {
        const known = new Set(records.map((r) => r.marcher_id));
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", { param: "marchers" }),
                {
                    param: "marchers",
                    ids: marchers.filter((id) => !known.has(id)),
                },
            ),
        };
    }
    // A locked item stays put: the write would move only the other one
    const locked = await lockedItemMarcherIdsInTransaction(
        ctx.db as unknown as DbTransaction,
        marchers,
    );
    if (locked.size > 0)
        return {
            refusal: refuse("locked", tolgee.t("commands.refusals.locked"), {
                param: "marchers",
                ids: [...locked],
            }),
        };
    const [a, b] = records as [
        (typeof records)[number],
        (typeof records)[number],
    ];
    const moves = toTimelineMoves([
        { ...a, x: b.x, y: b.y },
        { ...b, x: a.x, y: a.y },
    ]);
    // Basic leaves a marcher it can't edit on this page where it is (V-203), with its toast
    const basicLocked = withoutLockedMarchers(plan.target, moves).locked;
    // Neither can move here: the write would refuse it, so the dry run does too
    if (basicLocked.length === moves.length)
        return { refusal: timelineRefusal(basicLockedRefusal(basicLocked)) };
    return {
        target: plan.target,
        moves,
        moved: [a.marcher_id, b.marcher_id].filter(
            (id) => !basicLocked.includes(id),
        ),
        warnings: warningFor(
            "expert_moves_here",
            "commands.warnings.expertMovesHere",
            basicLocked,
        ),
    };
}

/**
 * **Swap marchers** (fork #1503's reference selection edit): two marchers exchange positions where
 * the timeline's selection edits (UI-9 Editing: the selected move's end, or the homes), as one
 * undo step. The person's surfaces swap the two selected.
 *
 * Not flagged for agents yet: where it writes still comes from the person's timeline selection,
 * which ADR 0022 §3 says can't steer an agent's call. It needs a target parameter (a page, a
 * count, or the homes) first; drill editing for agents comes after show setup anyway.
 */
export const swapMarchersCommand: CommandDefinition<SwapMarchersParams> = {
    id: "swapMarchers",
    actionId: "swapMarchers",
    params,
    writes: true,
    fromSelection: () => ({ marchers: unlockedSelection() }),
    run: async ({ marchers }, ctx) => {
        const swap = await planSwap(marchers, ctx);
        if ("refusal" in swap) return swap.refusal;
        if (ctx.dryRun)
            return succeed(tolgee.t("commands.swapMarchers.summaryDryRun"), {
                changed: { marchers: swap.moved },
                dryRun: true,
                ...(swap.warnings.length > 0
                    ? { warnings: swap.warnings }
                    : {}),
            });

        // The person's playhead follows their own edit, as the key press always did
        if (ctx.surface === "person") snapIsolatedPlayheadToEnd();
        let written;
        try {
            written = await moveMarchersAndOfferFollowUp({
                database: ctx.db,
                target: swap.target,
                moves: swap.moves,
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
        // The next read sees the swap (ADR 0022 §4.6)
        await timelineResolverSettled();
        const skipped = written.skipped?.marcherIds ?? [];
        const warnings = [
            ...swap.warnings,
            ...warningFor(
                "kept_in_move",
                "commands.warnings.keptInMove",
                skipped,
            ),
        ];
        return succeed(tolgee.t("commands.swapMarchers.summary"), {
            changed: {
                marchers: swap.moved.filter((id) => !skipped.includes(id)),
            },
            ...(warnings.length > 0 ? { warnings } : {}),
        });
    },
};
