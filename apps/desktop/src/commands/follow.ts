import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { idSchema } from "@/agents/agentIds";
import {
    dragTrailInTransaction,
    followOrderAt,
    tailFirstOf,
    trailDragRefusalFor,
    type TrailDragInput,
} from "@/db-functions/timelineTrailDrag";
import { isBasicMode } from "@/stores/EditorModeStore";
import { followWindowIn } from "@/pathways/followTool";
import { groupMoveAt } from "@/pathways/pathTarget";
import { refuse, succeed } from "./runCommand";
import { resolveWhen, targetOf, whenSchema } from "./when";
import { writeStep } from "./writeStep";
import {
    fieldProperties,
    pathPointSchema,
    pathRefusalOfText,
    performerIds,
    performersRefusal,
    pointsInField,
    settledResolver,
    withPathRefusals,
} from "./paths";
import type { CommandResult } from "./result";
import type { CommandContext, CommandDefinition } from "./types";

/**
 * **Follow the leader** for agents (fork #1600, pathways): the person's Follow tool (Shift+L) with
 * the trail given instead of dragged. The line is the performers named; the leader is the end the
 * trail starts from; the trail's points are where the leader walks, the last where it ends. The
 * write is the tool's own (`dragTrailInTransaction`, AP-T8 and AP-T9), with what the tool reads
 * when it opens worked out from the show rather than the screen: the window from the `when` as the
 * tool takes it from the start flag and the playhead (`followWindowIn`), and the leader it offers
 * from the line's order (`followOrderAt`). One undo step, quiet, checked against the show's
 * revision from when the call arrived.
 *
 * Ripple in waits: it needs the form's entrance, which the person picks with the pointer.
 */

const params = z
    .object({
        performers: performerIds(
            2,
            "The line, by id like m_41: two or more marchers standing in a line, curve or arc where the page starts. Name the whole line and nobody else.",
        ),
        when: whenSchema.describe(
            "Where: a page (by id), or the person's time selection as you read it with get_context (its `context` token). The line walks the trail over that page's counts, from where it stands at the page's start.",
        ),
        trail: z
            .array(pathPointSchema)
            .min(1)
            .max(200)
            .describe(
                'Where the leader walks, in steps from the field\'s center front, in walking order: corners (or smooth points) of the trail, the last where the leader ends. Everyone behind walks the same trail. With `ends: "keep"` the last point is where the trail meets the end spots.',
            ),
        leader: idSchema(
            "m",
            "The marcher at the end of the line that leads, by id like m_41. Left out: the line's leader from its order (set_marcher_order), or else the end the app offers.",
        ).optional(),
        spacing_steps: z
            .number()
            .min(0.25)
            .max(100)
            .optional()
            .describe(
                'Even: every marcher ends this many steps from the next along the trail. Left out: each keeps its distance to the next (Keep spacing). Not used with `ends: "keep"`.',
            ),
        ends: z
            .enum(["trail", "keep"])
            .optional()
            .describe(
                "`trail` (default): where the line stops along the trail becomes its end spots. `keep`: the line follows the trail into the end spots it already has on this page.",
            ),
    })
    .strict();

export type SetFollowParams = z.infer<typeof params>;

// eslint-disable-next-line max-lines-per-function, complexity
async function runSetFollow(
    {
        performers: ids,
        when,
        trail,
        leader,
        spacing_steps,
        ends = "trail",
    }: SetFollowParams,
    ctx: CommandContext,
): Promise<CommandResult> {
    const resolved = await resolveWhen(when, ctx.db);
    if ("refusal" in resolved) return resolved.refusal;
    const at = targetOf(resolved);
    // The window Follow drags a trail in: the page, as the tool takes it from the start flag and
    // the playhead (in Basic, the page box at the playhead)
    const window = followWindowIn(
        {
            selection: resolved.state.selection,
            pageBoxes: resolved.state.pageBoxes,
        },
        isBasicMode(),
    );
    if (!window)
        return refuse(
            "edit_refused",
            tolgee.t("commands.paths.refusals.noWindow"),
            { param: "when" },
        );
    const named = await performersRefusal(ids, ctx);
    if (named) return named;
    if (leader !== undefined && !ids.includes(leader))
        return refuse(
            "invalid_params",
            tolgee.t("commands.setFollow.leaderNotInLine"),
            { param: "leader", ids: [leader] },
        );
    const field = await fieldProperties();
    const points = pointsInField(trail, field);
    const settled = await settledResolver();
    if ("refusal" in settled) return settled.refusal;
    const { resolver } = settled;

    const sorted = [...ids].sort((a, b) => a - b);
    // The leader the tool offers when none is named: the last of the line in its order, tail first
    let leaderId = leader;
    if (leaderId === undefined) {
        const starts = sorted.map((m): [number, number] => {
            const [x, y] = resolver.positionAt(m, window.start);
            return [x, y];
        });
        const along = await followOrderAt(
            ctx.db,
            sorted,
            window.start,
            starts,
            window.end,
        );
        if (!along)
            return refuse(
                "edit_refused",
                tolgee.t("commands.paths.refusals.notFitted"),
                { param: "performers" },
            );
        leaderId = sorted[tailFirstOf(along).at(-1)!]!;
    }
    // Keep end spots follows into the move every one of them is in at the page's end (the playhead)
    const selection = resolved.state.selection;
    const beat = selection.kind === "range" ? selection.end : 0;
    const move =
        ends === "keep" ? await groupMoveAt(ctx.db, sorted, beat) : null;
    const input: TrailDragInput = {
        window,
        marcherIds: sorted,
        leaderId,
        points,
        spacing:
            spacing_steps === undefined
                ? { kind: "keep" }
                : { kind: "even", steps: spacing_steps },
        step: field.pixelsPerStep,
        ends,
        keepMove: move?.kind === "move" ? move.timelineId : null,
    };
    if (ctx.dryRun) {
        // The tool's own checks before anything is drawn, reading only
        const refusal = await ctx.db.transaction((tx) =>
            trailDragRefusalFor(
                tx,
                window,
                sorted,
                leaderId,
                ends,
                input.keepMove,
            ),
        );
        if (refusal)
            return (
                pathRefusalOfText(refusal, "performers") ??
                refuse(
                    "edit_refused",
                    tolgee.t("commands.refusals.editRefused"),
                )
            );
        return succeed(
            tolgee.t("commands.setFollow.summaryDryRun", {
                count: sorted.length,
            }),
            { target: at, changed: { marchers: sorted }, dryRun: true },
        );
    }
    const written = await writeStep(
        ctx,
        "dragTrail",
        withPathRefusals(
            (tx) => dragTrailInTransaction(tx, input),
            "performers",
        ),
        { marcherParam: "performers" },
    );
    if ("refusal" in written) return written.refusal;
    const { result } = written;
    return succeed(
        tolgee.t("commands.setFollow.summary", { count: sorted.length }),
        {
            target: at,
            changed: {
                marchers: sorted,
                ...(result.recipeId !== undefined
                    ? { shapes: [result.recipeId] }
                    : {}),
            },
        },
    );
}

export const setFollowCommand: CommandDefinition<SetFollowParams> = {
    id: "setFollow",
    params,
    writes: true,
    forAgents: {
        name: "set_follow",
        titleKey: "commands.setFollow.title",
        descriptionKey: "commands.setFollow.description",
        destructive: true,
        idempotent: false,
    },
    stepLabel: () => tolgee.t("commands.setFollow.step"),
    stepPage: ({ when }) => ("page" in when ? when.page : null),
    run: runSetFollow,
};
