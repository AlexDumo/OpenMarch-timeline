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
import { resolveWhen, targetOf, whenSchema, type WhenState } from "./when";
import { idSchema } from "@/agents/agentIds";
import type { CommandRefusal, CommandWarning } from "./result";
import type { CommandContext, CommandDefinition } from "./types";

const marcherId = idSchema("m");

const params = z
    .object({
        marchers: z
            .array(marcherId)
            .length(2)
            .refine(([a, b]) => a !== b, {
                message: "two different marchers",
            })
            .describe(
                "The two marchers (or props) to swap, by id like m_41. Each takes the other's position.",
            ),
        when: whenSchema
            .optional()
            .describe(
                "Where to swap them: a page (by id), or the person's time selection as you read it with get_context (its `context` token). On a page, they swap their positions at the end of that page.",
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
    state?: WhenState,
): Promise<PlannedSwap | { refusal: CommandRefusal }> {
    const plan = state ? planCanvasEdit(state) : planCanvasEdit();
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
 * For agents (fork #1600) it takes `when`: a page, or the person's time selection as the agent
 * read it (`get_context`'s token), so the person's own timeline never steers an agent's call (ADR
 * 0022 §3). The person's surfaces leave `when` out and swap where their timeline edits.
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
        required: ["when"],
    },
    fromSelection: () => ({ marchers: unlockedSelection() }),
    stepPage: ({ when }) => (when && "page" in when ? when.page : null),
    run: async ({ marchers, when }, ctx) => {
        // An agent always says where (ADR 0022 §3: never the person's timeline by itself)
        if (ctx.surface === "agent" && !when)
            return refuse(
                "invalid_params",
                tolgee.t("commands.refusals.invalidParams", { param: "when" }),
                { param: "when" },
            );
        let state: WhenState | undefined;
        let target: ReturnType<typeof targetOf> | undefined;
        if (when) {
            const resolved = await resolveWhen(when, ctx.db);
            if ("refusal" in resolved) return resolved.refusal;
            state = resolved.state;
            target = targetOf(resolved);
        }
        const swap = await planSwap(marchers, ctx, state);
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
            target,
            changed: {
                marchers: swap.moved.filter((id) => !skipped.includes(id)),
            },
            ...(warnings.length > 0 ? { warnings } : {}),
        });
    },
};
