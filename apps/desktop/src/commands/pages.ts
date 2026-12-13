import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { queryClient } from "@/global/queryClient";
import { appendPageOfCountsInTransaction } from "@/db-functions/appendPages";
import {
    FIRST_PAGE_ID,
    updatePagesInTransaction,
    type ModifiedPageArgs,
} from "@/db-functions/page";
import {
    addPageFlagInTransaction,
    movePageFlagInTransaction,
    planPageFlagMoveLimits,
    type PageFlagMoveBlock,
} from "@/db-functions/pageFlags";
import { readPageGrid, readRippleRows } from "@/db-functions/timelineRipple";
import { measureKeys } from "@/hooks/queries/useMeasures";
import { invalidatePageQueries } from "@/hooks/queries/usePages";
import { isBasicMode } from "@/stores/EditorModeStore";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { idSchema } from "@/agents/agentIds";
import { refuse, succeed } from "./runCommand";
import { isolationRefusal } from "./when";
import { NothingChanged, RefusedInWrite, writeStep } from "./writeStep";
import type { CommandRefusal, CommandResult } from "./result";
import type { DbConnection, DbTransaction } from "@/db-functions/types";
import type { CommandContext, CommandDefinition } from "./types";

/**
 * Page commands for agents (fork #1600, #357): **Add pages** after the last one, **Split page**
 * at a count, **Edit pages** (subset flag and notes), and **Move page flag** (roll edit). Each is
 * one undo step running the timeline's own page writes.
 */

/** The pages as `new_pages` lists them: id, name and counts, in show order */
async function pagesNow(ctx: CommandContext) {
    const { pages } = await readShowTiming(ctx.db);
    return pages.map((page) => ({
        id: page.id,
        name: page.name,
        counts: page.counts,
    }));
}

/** The page queries see the write (ADR 0022 §4.6) */
async function refreshPages(): Promise<void> {
    await invalidatePageQueries(queryClient);
    await queryClient.invalidateQueries({ queryKey: measureKeys.all() });
}

// ---------------------------------------------------------------------------------------------
// add_pages

const addParams = z
    .object({
        counts: z
            .array(z.number().int().min(1).max(256))
            .min(1)
            .max(100)
            .describe(
                "One entry per new page, in order: how many counts each has. [16, 16, 8] adds three pages after the last one.",
            ),
        subset: z
            .boolean()
            .optional()
            .describe(
                "When true, each added page is a subset page (numbered with a letter after the previous page, like 6A, 6B).",
            ),
    })
    .strict();

export type AddPagesParams = z.infer<typeof addParams>;

export const addPagesCommand: CommandDefinition<AddPagesParams> = {
    id: "addPages",
    params: addParams,
    writes: true,
    forAgents: {
        name: "add_pages",
        titleKey: "commands.addPages.title",
        descriptionKey: "commands.addPages.description",
        destructive: false,
        idempotent: false,
    },
    stepLabel: ({ counts }) =>
        tolgee.t("commands.addPages.step", { count: counts.length }),
    run: async ({ counts, subset }, ctx): Promise<CommandResult> => {
        if (ctx.dryRun)
            return succeed(
                tolgee.t("commands.addPages.summaryDryRun", {
                    count: counts.length,
                }),
                { dryRun: true },
            );
        const written = await writeStep(ctx, "addPages", async (tx) => {
            const ids: number[] = [];
            for (const count of counts)
                ids.push(
                    (
                        await appendPageOfCountsInTransaction({
                            tx,
                            counts: count,
                            subset: subset ?? false,
                        })
                    ).page.id,
                );
            return ids;
        });
        if ("refusal" in written) return written.refusal;
        const added = written.result;
        await refreshPages();
        const made = (await pagesNow(ctx)).filter((page) =>
            added.includes(page.id),
        );
        return succeed(
            tolgee.t("commands.addPages.summary", {
                count: added.length,
                first: made[0]?.name ?? "",
                last: made[made.length - 1]?.name ?? "",
            }),
            { changed: { pages: added }, new_pages: made },
        );
    },
};

// ---------------------------------------------------------------------------------------------
// split_page

const splitParams = z
    .object({
        page: idSchema(
            "pg",
            "The id of the page to split, like pg_31 (not its number, and not the first page, Home).",
        ),
        at_count: z
            .number()
            .int()
            .min(1)
            .describe(
                "The count to split at, from 1 to the page's counts minus 1. Counts 1 to at_count become a new page before it; the rest stay in this page, which keeps its id. Later pages are numbered one higher unless subset is true.",
            ),
        subset: z
            .boolean()
            .optional()
            .describe(
                "When true, the new page is a subset page (like 2A), so later pages keep their numbers.",
            ),
    })
    .strict();

export type SplitPageParams = z.infer<typeof splitParams>;

/** The beat to split `page` at, or why it can't be split there */
async function splitBeat(
    db: DbConnection | DbTransaction,
    page: number,
    atCount: number,
): Promise<{ beat: number } | { refusal: CommandRefusal }> {
    const { pages } = await readShowTiming(db);
    const flag = pageFlags(pages).find((f) => f.page.id === page);
    if (!flag)
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", { param: "page" }),
                { param: "page", ids: [page] },
            ),
        };
    const { range } = flag;
    if (!range || atCount >= range.end - range.start)
        return {
            refusal: refuse(
                "invalid_params",
                tolgee.t("commands.splitPage.refusedCount"),
                { param: "at_count" },
            ),
        };
    return { beat: range.start + atCount };
}

export const splitPageCommand: CommandDefinition<SplitPageParams> = {
    id: "splitPage",
    params: splitParams,
    writes: true,
    forAgents: {
        name: "split_page",
        titleKey: "commands.splitPage.title",
        descriptionKey: "commands.splitPage.description",
        destructive: false,
        idempotent: false,
    },
    stepLabel: ({ at_count }) =>
        tolgee.t("commands.splitPage.step", { count: at_count }),
    stepPage: ({ page }) => page,
    run: async ({ page, at_count, subset }, ctx): Promise<CommandResult> => {
        const checked = await splitBeat(ctx.db, page, at_count);
        if ("refusal" in checked) return checked.refusal;
        if (ctx.dryRun)
            return succeed(tolgee.t("commands.splitPage.summaryDryRun"), {
                dryRun: true,
            });
        const written = await writeStep(ctx, "splitPage", async (tx) => {
            // Again inside the write: a page edit that landed while this call waited
            // for the history lock could have moved or deleted the page
            const now = await splitBeat(tx, page, at_count);
            if ("refusal" in now) throw new RefusedInWrite(now.refusal);
            return (
                await addPageFlagInTransaction({
                    tx,
                    beat: now.beat,
                    // Basic splits each move at the new flag, as its + does
                    splitMoves: isBasicMode(),
                    subset: subset ?? false,
                })
            ).page.id;
        });
        if ("refusal" in written) return written.refusal;
        const added = written.result;
        await refreshPages();
        const pages = await pagesNow(ctx);
        const made = pages.filter((p) => p.id === added);
        return succeed(
            tolgee.t("commands.splitPage.summary", {
                made: made[0]?.name ?? "",
                kept: pages.find((p) => p.id === page)?.name ?? "",
            }),
            {
                target: { page },
                changed: { pages: [added, page] },
                new_pages: made,
            },
        );
    },
};

// ---------------------------------------------------------------------------------------------
// edit_pages (P1 subset pages, P2 page notes)

const editPagesParams = z
    .object({
        pages: z
            .array(idSchema("pg", "A page's id like pg_31 (not its number)."))
            .min(1)
            .max(100)
            .refine((ids) => new Set(ids).size === ids.length, {
                message: "each page once",
            })
            .describe("The pages to edit, by id."),
        subset: z
            .boolean()
            .optional()
            .describe(
                "Set whether each page is a subset page (like 3A instead of 4). Not allowed on the first page (Home).",
            ),
        notes: z
            .string()
            .max(10_000)
            .nullable()
            .optional()
            .describe(
                'Page notes (HTML or plain text, as the Inspector stores them). Pass "" or null to clear.',
            ),
    })
    .strict()
    .refine((p) => p.subset !== undefined || p.notes !== undefined, {
        message: "give subset or notes",
        path: ["subset"],
    });

export type EditPagesParams = z.infer<typeof editPagesParams>;

/** Plans which page rows actually change, or why `edit_pages` can't run */
async function planEditPages(
    db: DbConnection | DbTransaction,
    { pages: pageIds, subset, notes }: EditPagesParams,
): Promise<{ modified: ModifiedPageArgs[] } | { refusal: CommandRefusal }> {
    const { pages } = await readShowTiming(db);
    const byId = new Map(pages.map((p) => [p.id, p]));
    const missing = pageIds.filter((id) => !byId.has(id));
    if (missing.length > 0)
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", { param: "pages" }),
                { param: "pages", ids: missing },
            ),
        };
    if (subset !== undefined && pageIds.includes(FIRST_PAGE_ID))
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.editPages.refusedHomeSubset"),
                { param: "pages", ids: [FIRST_PAGE_ID] },
            ),
        };
    const nextNotes =
        notes === undefined ? undefined : notes === "" ? null : notes;
    const modified: ModifiedPageArgs[] = [];
    for (const id of pageIds) {
        const current = byId.get(id)!;
        const change: ModifiedPageArgs = { id };
        let differs = false;
        if (subset !== undefined && current.isSubset !== subset) {
            change.is_subset = subset;
            differs = true;
        }
        if (nextNotes !== undefined && (current.notes ?? null) !== nextNotes) {
            change.notes = nextNotes;
            differs = true;
        }
        if (differs) modified.push(change);
    }
    return { modified };
}

export const editPagesCommand: CommandDefinition<EditPagesParams> = {
    id: "editPages",
    params: editPagesParams,
    writes: true,
    forAgents: {
        name: "edit_pages",
        titleKey: "commands.editPages.title",
        descriptionKey: "commands.editPages.description",
        destructive: true,
        idempotent: true,
    },
    stepLabel: ({ pages }) =>
        tolgee.t("commands.editPages.step", { count: pages.length }),
    stepPage: ({ pages }) => (pages.length === 1 ? pages[0]! : null),
    run: async (params, ctx): Promise<CommandResult> => {
        const planned = await planEditPages(ctx.db, params);
        if ("refusal" in planned) return planned.refusal;
        const ids = planned.modified.map((m) => m.id);
        if (ctx.dryRun)
            return succeed(
                ids.length === 0
                    ? tolgee.t("commands.results.unchanged")
                    : tolgee.t("commands.editPages.summaryDryRun", {
                          count: ids.length,
                      }),
                {
                    target: { pages: params.pages },
                    changed: { pages: ids },
                    dryRun: true,
                },
            );
        const written = await writeStep(ctx, "editPages", async (tx) => {
            const now = await planEditPages(tx, params);
            if ("refusal" in now) throw new RefusedInWrite(now.refusal);
            if (now.modified.length === 0)
                throw new NothingChanged<number[]>([]);
            const updated = await updatePagesInTransaction({
                tx,
                modifiedPages: now.modified,
            });
            return updated.map((p) => p.id);
        });
        if ("refusal" in written) return written.refusal;
        if (written.committed) await refreshPages();
        const changed = written.result;
        return succeed(
            changed.length === 0
                ? tolgee.t("commands.results.unchanged")
                : tolgee.t("commands.editPages.summary", {
                      count: changed.length,
                  }),
            {
                target: { pages: params.pages },
                changed: { pages: changed },
            },
        );
    },
};

// ---------------------------------------------------------------------------------------------
// move_page_flag (P3 drag a page flag: roll edit)

const movePageFlagParams = z
    .object({
        page: idSchema(
            "pg",
            "The id of the page whose ending flag moves, like pg_31 (not its number, and not Home).",
        ),
        by_counts: z
            .number()
            .int()
            .min(-1000)
            .max(1000)
            .optional()
            .describe(
                "How many counts to roll the page's ending flag: positive makes this page longer (and the next page shorter, or extends the last page), negative makes it shorter. Give by_counts or to_count.",
            ),
        to_count: z
            .number()
            .int()
            .min(1)
            .max(2000)
            .optional()
            .describe(
                "The page's new length in counts (rolls its ending flag to count `to_count` of this page). Give by_counts or to_count.",
            ),
    })
    .strict()
    .refine((p) => (p.by_counts !== undefined) !== (p.to_count !== undefined), {
        message: "give by_counts or to_count, not both",
        path: ["by_counts"],
    });

export type MovePageFlagParams = z.infer<typeof movePageFlagParams>;

/** Plain reason why a page flag can't land there (no user-written names, ADR 0022 §6) */
function flagBlockReason(block: PageFlagMoveBlock): string {
    if (block.kind === "flag")
        return tolgee.t("commands.movePageFlag.refusedNeighborFlag");
    if (block.kind === "move") {
        if (block.reason === "sharesRange")
            return tolgee.t("commands.movePageFlag.refusedSharesRange");
        if (block.reason === "leftBehind")
            return tolgee.t("commands.movePageFlag.refusedLeftBehind");
        return tolgee.t("commands.movePageFlag.refusedMoveInWay");
    }
    return tolgee.t("commands.refusals.editRefused");
}

/** Validates moving `page`'s flag and computes its target beat, limits and affected pages */
async function planMovePageFlag(
    db: DbConnection | DbTransaction,
    { page, by_counts, to_count }: MovePageFlagParams,
): Promise<
    | {
          from: number;
          beat: number;
          affectedPages: number[];
      }
    | { refusal: CommandRefusal }
> {
    const isolated = isolationRefusal();
    if (isolated) return { refusal: { ...isolated, param: "page" } };
    const grid = await readPageGrid(db);
    const index = grid.pages.findIndex((p) => p.id === page);
    if (index < 0)
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", { param: "page" }),
                { param: "page", ids: [page] },
            ),
        };
    if (page === FIRST_PAGE_ID)
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.movePageFlag.refusedHome"),
                { param: "page", ids: [FIRST_PAGE_ID] },
            ),
        };
    const current = grid.pages[index]!;
    const next = grid.pages[index + 1];
    const from = current.end;
    const beat =
        by_counts !== undefined ? from + by_counts : current.start + to_count!;
    const deltaParam = by_counts !== undefined ? "by_counts" : "to_count";
    if (beat <= current.start)
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.movePageFlag.refusedNeighborFlag"),
                { param: deltaParam },
            ),
        };
    const affectedPages = next ? [page, next.id] : [page];
    if (beat === from) return { from, beat, affectedPages };
    const limits = planPageFlagMoveLimits(
        grid,
        await readRippleRows(db as unknown as DbTransaction),
        page,
    )!;
    const hole = limits.holes.find((h) => h.beat === beat);
    if (beat < limits.min || beat > limits.max || hole) {
        const block =
            hole?.block ??
            (beat < limits.min ? limits.minBlock : limits.maxBlock);
        return {
            refusal: refuse("edit_refused", flagBlockReason(block), {
                param: deltaParam,
                ...(block.kind === "move" && block.timelineId !== undefined
                    ? { ids: [block.timelineId], idsKind: "mv" as const }
                    : {}),
            }),
        };
    }
    return { from, beat, affectedPages };
}

export const movePageFlagCommand: CommandDefinition<MovePageFlagParams> = {
    id: "movePageFlag",
    params: movePageFlagParams,
    writes: true,
    forAgents: {
        name: "move_page_flag",
        titleKey: "commands.movePageFlag.title",
        descriptionKey: "commands.movePageFlag.description",
        destructive: true,
        idempotent: false,
    },
    stepLabel: () => tolgee.t("commands.movePageFlag.step"),
    stepPage: ({ page }) => page,
    run: async (params, ctx): Promise<CommandResult> => {
        const planned = await planMovePageFlag(ctx.db, params);
        if ("refusal" in planned) return planned.refusal;
        const delta = planned.beat - planned.from;
        if (ctx.dryRun)
            return succeed(
                delta === 0
                    ? tolgee.t("commands.results.unchanged")
                    : tolgee.t("commands.movePageFlag.summaryDryRun", {
                          counts: Math.abs(delta),
                          direction: delta > 0 ? "later" : "earlier",
                      }),
                {
                    target: { page: params.page, beat: planned.beat },
                    changed: {
                        pages: delta === 0 ? [] : planned.affectedPages,
                    },
                    dryRun: true,
                },
            );
        const written = await writeStep(ctx, "movePageFlag", async (tx) => {
            const now = await planMovePageFlag(tx, params);
            if ("refusal" in now) throw new RefusedInWrite(now.refusal);
            if (now.beat === now.from)
                throw new NothingChanged({
                    from: now.from,
                    to: now.beat,
                    affectedPages: [] as number[],
                });
            const moved = await movePageFlagInTransaction({
                tx,
                pageId: params.page,
                beat: now.beat,
            });
            return {
                from: moved.from,
                to: moved.to,
                affectedPages: now.affectedPages,
            };
        });
        if ("refusal" in written) return written.refusal;
        if (written.committed) await refreshPages();
        const { from, to, affectedPages } = written.result;
        const movedBy = to - from;
        return succeed(
            movedBy === 0
                ? tolgee.t("commands.results.unchanged")
                : tolgee.t("commands.movePageFlag.summary", {
                      counts: Math.abs(movedBy),
                      direction: movedBy > 0 ? "later" : "earlier",
                  }),
            {
                target: { page: params.page, beat: to },
                changed: { pages: affectedPages },
            },
        );
    },
};
