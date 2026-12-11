import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { idSchema } from "@/agents/agentIds";
import { showRevision } from "@/agents/showRevision";
import { getMarcherRowsIncludingItems } from "@/db-functions/marcher";
import type Page from "@/global/classes/Page";
import { readShowTiming } from "@/timeline/showTiming";
import { moveMarchersAndOfferFollowUp } from "@/timeline/timelineMoveThemToo";
import { timelineResolverSettled } from "@/timeline/timelineStore";
import { setMarchersToNeighborPage } from "@/utilities/setMarchersToNeighborPage";
import { refuse, succeed } from "./runCommand";
import { timelineRefusal } from "./timelineRefusals";
import { resolveWhen } from "./when";
import type { CommandResult, CommandWarning } from "./result";
import type { CommandContext, CommandDefinition } from "./types";

/**
 * **Clear this page** and **Next page spots** for agents (fork #1600 phase 2), running the same
 * function the person's batch-edit actions do (`setMarchersToNeighborPage`), with the agent's
 * write quiet (nothing toasted or offered to the person) and checked against the show's revision
 * inside the write, as every agent position edit is (`positionEdit.ts`).
 */

const performers = z
    .union([
        z.literal("all"),
        z
            .array(idSchema("m"))
            .min(1)
            .max(1000)
            .refine((ids) => new Set(ids).size === ids.length, {
                message: "each marcher once",
            }),
    ])
    .describe(
        'The marchers, by id like m_41, or "all" for every marcher (props and equipment stay put).',
    );

const page = idSchema(
    "pg",
    "The page whose positions change, by id like pg_31 (not its number).",
);

/** A quiet note the person's action would have shown, as a warning */
const partlyDone = (message: string): CommandWarning => ({
    code: "partly_done",
    message,
});

/** The write found the show changed since the read */
class ChangedSinceRead extends Error {}

/**
 * The page and the show's pages, once the page exists, no move is isolated (positions would be
 * read from its plan) and it has the neighbor the action copies from; else the result to give
 */
async function neighborPageOf(
    ctx: CommandContext,
    pageId: number,
    direction: "previous" | "next",
): Promise<{ selectedPage: Page; pages: Page[] } | { result: CommandResult }> {
    const where = await resolveWhen({ page: pageId }, ctx.db);
    if ("refusal" in where) return { result: where.refusal };
    const { pages } = await readShowTiming(ctx.db);
    const selectedPage = pages.find((p) => p.id === pageId)!;
    const neighbor =
        direction === "previous"
            ? selectedPage.previousPageId
            : selectedPage.nextPageId;
    if (neighbor === null)
        return {
            result: refuse(
                "edit_refused",
                tolgee.t(
                    direction === "previous"
                        ? "commands.clearPositions.firstPage"
                        : "commands.copyPositions.lastPage",
                ),
                { param: "page" },
            ),
        };
    if (ctx.dryRun)
        return {
            result: succeed(tolgee.t("commands.results.wouldApply"), {
                target: { page: pageId },
                dryRun: true,
            }),
        };
    return { selectedPage, pages };
}

/**
 * Runs one of the neighbor-page actions on `pageId` for `marcherIds`. What would have been
 * toasted to the person comes back as warnings; a refusal as the command's refusal.
 */
async function runNeighborPage(
    ctx: CommandContext,
    {
        pageId,
        who,
        direction,
        followBack,
        summaryKey,
    }: {
        pageId: number;
        who: "all" | number[];
        direction: "previous" | "next";
        followBack?: boolean;
        summaryKey: string;
    },
): Promise<CommandResult> {
    const ready = await neighborPageOf(ctx, pageId, direction);
    if ("result" in ready) return ready.result;
    const { selectedPage, pages } = ready;

    const performerIds = (await getMarcherRowsIncludingItems({ db: ctx.db }))
        .filter((row) => row.type !== "item")
        .map((row) => row.id);
    const notes: string[] = [];
    let failure: unknown;
    let changedSinceRead = false;
    // From when the call arrived (`runCommand`), before anything was read
    const revision = ctx.revisionAtStart ?? showRevision();
    const count = await setMarchersToNeighborPage({
        direction,
        scope: who === "all" ? "all" : "selected",
        selectedPage,
        pages,
        selectedMarcherIds: who === "all" ? [] : who,
        followBack,
        performerIds,
        writeTimeline: async (request) => {
            try {
                return await moveMarchersAndOfferFollowUp({
                    database: ctx.db,
                    ...request,
                    quiet: ctx.surface === "agent",
                    beforeWrite: () => {
                        if (showRevision() !== revision)
                            throw new ChangedSinceRead();
                    },
                });
            } catch (error) {
                if (error instanceof ChangedSinceRead) changedSinceRead = true;
                else failure = error;
                throw error;
            }
        },
        notify: {
            success: () => undefined,
            error: (message) => notes.push(message),
            note: (message) => notes.push(message),
        },
        t: (key, params) => tolgee.t(key, params),
        reportError: (error) => {
            failure = error;
        },
    });
    if (changedSinceRead && !ctx.committed())
        return refuse(
            "stale_revision",
            tolgee.t("commands.refusals.changedWhilePlanning"),
        );
    if (failure !== undefined && !ctx.committed())
        return timelineRefusal(failure);
    if (!ctx.committed())
        return succeed(tolgee.t("commands.results.unchanged"), {
            target: { page: pageId },
        });
    await timelineResolverSettled();
    // What the person's action would have said quietly: who it left alone and why
    const warnings: CommandWarning[] = notes.map(partlyDone);
    return succeed(tolgee.t(summaryKey, { count: count ?? 0 }), {
        target: { page: pageId },
        ...(warnings.length > 0 ? { warnings } : {}),
    });
}

// ---------------------------------------------------------------------------------------------
// clear_positions

const clearParams = z
    .object({
        performers,
        page,
        later_pages: z
            .enum(["keep", "follow_back"])
            .optional()
            .describe(
                '"keep" (default): the next page keeps where everyone stood. "follow_back": later pages that followed this one follow back too (Clear Page N, Pages N–M follow back).',
            ),
    })
    .strict();

export type ClearPositionsParams = z.infer<typeof clearParams>;

export const clearPositionsCommand: CommandDefinition<ClearPositionsParams> = {
    id: "clearPositions",
    params: clearParams,
    writes: true,
    forAgents: {
        name: "clear_positions",
        titleKey: "commands.clearPositions.title",
        descriptionKey: "commands.clearPositions.description",
        destructive: true,
        idempotent: true,
    },
    stepPage: ({ page: pageId }) => pageId,
    run: async ({ performers: who, page: pageId, later_pages }, ctx) =>
        runNeighborPage(ctx, {
            pageId,
            who,
            direction: "previous",
            followBack: later_pages === "follow_back",
            summaryKey: "commands.clearPositions.summary",
        }),
};

// ---------------------------------------------------------------------------------------------
// copy_positions

const copyParams = z
    .object({
        performers,
        page,
        from: z
            .literal("next_page")
            .describe(
                '"next_page": each marcher takes the spot it has on the page after (the app\'s Next page spots).',
            ),
    })
    .strict();

export type CopyPositionsParams = z.infer<typeof copyParams>;

export const copyPositionsCommand: CommandDefinition<CopyPositionsParams> = {
    id: "copyPositions",
    params: copyParams,
    writes: true,
    forAgents: {
        name: "copy_positions",
        titleKey: "commands.copyPositions.title",
        descriptionKey: "commands.copyPositions.description",
        destructive: true,
        idempotent: true,
    },
    stepPage: ({ page: pageId }) => pageId,
    run: async ({ performers: who, page: pageId }, ctx) =>
        runNeighborPage(ctx, {
            pageId,
            who,
            direction: "next",
            summaryKey: "commands.copyPositions.summary",
        }),
};
