import { z } from "zod";
import { and, inArray, notInArray } from "drizzle-orm";
import tolgee from "@/global/singletons/Tolgee";
import { schema } from "@/global/database/db";
import type { DbConnection, DbTransaction } from "@/db-functions/types";
import { splitTimelineAtBeatInTransaction } from "@/db-functions/timelineSplitAtBeat";
import { lockedItemMarcherIdsInTransaction } from "@/db-functions/lockedItems";
import {
    deleteTimelineAndCompareInTransaction,
    renameTimelineInTransaction,
    shiftTimelineInTransaction,
} from "@/db-functions/timelineCommands";
import { pageMoveTakenOver } from "@/db-functions/timelineMoveNames";
import { readPageGrid, showStartBeat } from "@/db-functions/timelinePageGrid";
import {
    readTimelineResizeLimits,
    resizeTimelineInTransaction,
    timelineResizeRefusal,
} from "@/db-functions/timelineResize";
import {
    mergeFits,
    mergeMovesInTransaction,
    splitMarchersIntoNewMoveInTransaction,
    splitMembershipBlocker,
    splitRefusal,
} from "@/db-functions/timelineSplitMoves";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    autoMoveNumber,
    moveLabels,
    normalizeMoveName,
    pageTimelineIds,
    pageTimelineOver,
} from "@/timeline/timelineViewModel";
import { translateTimelineText } from "@/timeline/translateTimelineText";
import { idSchema } from "@/agents/agentIds";
import { isolationRefusal } from "./when";
import { refuse, succeed } from "./runCommand";
import { NothingChanged, RefusedInWrite, writeStep } from "./writeStep";
import type { CommandRefusal, CommandResult, CommandWarning } from "./result";
import type { CommandDefinition } from "./types";

/**
 * Expert move commands for agents (fork #1600, #357):
 * - `split_move`: Split at playhead (`splitTimelineAtBeatInTransaction`)
 * - `merge_move_into_page`: Merge a move into a page's own move or another move (`mergeMovesInTransaction`)
 * - `split_marchers_out`: Split selected marchers into a new move (`splitMarchersIntoNewMoveInTransaction`)
 * - `retime_move`: Shift a move or resize its start/end edges (`shiftTimelineInTransaction`, `resizeTimelineInTransaction`)
 * - `rename_move`: Rename a move (`renameTimelineInTransaction`)
 * - `deleteMoveCommand` (internal, gated behind `delete_move`'s request card in `moveTools.ts`)
 */

const atSchema = z
    .object({
        page: idSchema(
            "pg",
            "A page's id like pg_31 (not its number). Not the first page (Home).",
        ),
        count: z
            .number()
            .int()
            .min(1)
            .describe(
                "The count in that page, 1 to its counts, as get_context's playhead reports it.",
            ),
    })
    .strict();

const performerSchema = idSchema(
    "m",
    "A performer in the move, like m_41: the move is the one this performer is in at `at`.",
);

const moveIdSchema = (description: string) => idSchema("mv", description);

/** A stored move as the commands and `list_moves` read it */
export interface StoredMove {
    readonly id: number;
    readonly name: string | null;
    readonly start: number;
    readonly end: number;
    readonly marcherIds: ReadonlySet<number>;
}

/** The moves, the page boxes, which moves are pages' own, and computed clip labels */
export async function readMoves(db: DbConnection | DbTransaction) {
    const { pages } = await readShowTiming(db);
    const flags = pageFlags(pages);
    const boxes = flags.flatMap((f) => (f.range ? [f.range] : []));
    const timelines = await db
        .select({
            id: schema.timelines.id,
            name: schema.timelines.name,
            start: schema.timelines.start_beat,
            end: schema.timelines.end_beat,
        })
        .from(schema.timelines)
        .all();
    const transitions = await db
        .select({
            id: schema.timeline_transitions.id,
            timeline: schema.timeline_transitions.timeline_id,
        })
        .from(schema.timeline_transitions)
        .all();
    const timelineOf = new Map(transitions.map((t) => [t.id, t.timeline]));
    const transitionIds = transitions.map((t) => t.id);
    const rows =
        transitionIds.length === 0
            ? []
            : await db
                  .select({
                      marcher: schema.timeline_assignments.marcher_id,
                      transition: schema.timeline_assignments.transition_id,
                  })
                  .from(schema.timeline_assignments)
                  .where(
                      inArray(
                          schema.timeline_assignments.transition_id,
                          transitionIds,
                      ),
                  )
                  .all();
    const members = new Map<number, Set<number>>();
    for (const row of rows) {
        const timeline = timelineOf.get(row.transition);
        if (timeline === undefined) continue;
        let set = members.get(timeline);
        if (!set) members.set(timeline, (set = new Set()));
        set.add(row.marcher);
    }
    const moves: StoredMove[] = timelines.map((t) => ({
        ...t,
        marcherIds: members.get(t.id) ?? new Set(),
    }));
    const pageMoveIds = pageTimelineIds(moves, boxes);
    const labels = moveLabels(moves, boxes);
    const pageOfMove = new Map<number, { id: number; name: string }>();
    for (const f of flags) {
        if (!f.range) continue;
        const pageMove = moves.find(
            (m) =>
                pageMoveIds.has(m.id) &&
                m.start === f.range!.start &&
                m.end === f.range!.end,
        );
        if (pageMove)
            pageOfMove.set(pageMove.id, { id: f.page.id, name: f.page.name });
    }
    return { flags, boxes, moves, pageMoveIds, labels, pageOfMove };
}

export type ShowMoves = Awaited<ReturnType<typeof readMoves>>;

const ids = (set: ReadonlySet<number>) => [...set].sort((a, b) => a - b);

/** `at` as a beat, or why it can't be one */
function beatOf(
    at: { page: number; count: number },
    show: ShowMoves,
): { beat: number } | { refusal: CommandRefusal } {
    const flag = show.flags.find((f) => f.page.id === at.page);
    if (!flag)
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", { param: "at.page" }),
                { param: "at.page", ids: [at.page] },
            ),
        };
    if (!flag.range)
        return {
            refusal: refuse(
                "invalid_params",
                tolgee.t("commands.refusals.invalidParams", {
                    param: "at.page",
                }),
                {
                    param: "at.page",
                    expected: "a page after the first one (Home has no moves)",
                },
            ),
        };
    const counts = flag.range.end - flag.range.start;
    if (at.count > counts)
        return {
            refusal: refuse(
                "invalid_params",
                tolgee.t("commands.refusals.invalidParams", {
                    param: "at.count",
                }),
                {
                    param: "at.count",
                    expected: `1 to ${counts}, the counts of that page`,
                },
            ),
        };
    return { beat: flag.range.start + at.count };
}

/** The performer exists and is a performer or prop of the show, or the refusal */
async function performerRefusal(
    db: DbConnection | DbTransaction,
    performer: number,
): Promise<CommandRefusal | undefined> {
    const row = await db
        .select({ id: schema.marchers.id })
        .from(schema.marchers)
        .where(inArray(schema.marchers.id, [performer]))
        .get();
    if (row) return undefined;
    return refuse(
        "not_found",
        tolgee.t("commands.refusals.notFound", { param: "performer" }),
        { param: "performer", ids: [performer] },
    );
}

/** Looks up a move by id, refusing `not_found` if missing or `edit_refused` if page-only disallowed */
function findMove(
    show: ShowMoves,
    moveId: number,
    param: string,
    {
        allowPageMove,
        pageReasonKey,
    }: { allowPageMove: boolean; pageReasonKey?: string },
): StoredMove | { refusal: CommandRefusal } {
    const move = show.moves.find((m) => m.id === moveId);
    if (!move)
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", { param }),
                { param, ids: [moveId] },
            ),
        };
    if (!allowPageMove && show.pageMoveIds.has(move.id))
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t(pageReasonKey ?? "commands.moves.refusedPageMove"),
                { param, ids: [moveId] },
            ),
        };
    return move;
}

/**
 * The move `performer` is in around `beat`: moves they are in that contain it (`inside` says how),
 * a move of its own before a page's, as the timeline's Split at playhead prefers. Or the refusal.
 */
function moveOf(
    show: ShowMoves,
    performer: number,
    inside: (move: StoredMove) => boolean,
    { pagesToo }: { pagesToo: boolean },
): StoredMove | { refusal: CommandRefusal } {
    const theirs = show.moves.filter(
        (m) => m.marcherIds.has(performer) && inside(m),
    );
    const own = theirs.filter((m) => !show.pageMoveIds.has(m.id));
    const candidates = own.length > 0 || !pagesToo ? own : theirs;
    if (candidates.length === 1) return candidates[0]!;
    return {
        refusal: refuse(
            "edit_refused",
            tolgee.t(
                candidates.length === 0
                    ? "commands.moves.refusedNoMove"
                    : "commands.moves.refusedSeveral",
            ),
            { param: "performer" },
        ),
    };
}

/** Checks shared by `{ performer, at }` forms, before anything is written */
async function checked(
    db: DbConnection | DbTransaction,
    performer: number,
    at: { page: number; count: number },
): Promise<{ show: ShowMoves; beat: number } | { refusal: CommandRefusal }> {
    const isolated = isolationRefusal();
    if (isolated) return { refusal: { ...isolated, param: "at" } };
    const missing = await performerRefusal(db, performer);
    if (missing) return { refusal: missing };
    const show = await readMoves(db);
    const beat = beatOf(at, show);
    if ("refusal" in beat) return beat;
    return { show, beat: beat.beat };
}

/**
 * A locked item isn't edited by accident: when the edit would change the motion of locked items
 * among `marcherIds`, the refusal naming them
 */
export async function lockedMoveMembersRefusal(
    db: DbConnection | DbTransaction,
    marcherIds: Iterable<number>,
    param = "performer",
): Promise<CommandRefusal | undefined> {
    const list = [...marcherIds];
    if (list.length === 0) return undefined;
    const locked = await lockedItemMarcherIdsInTransaction(
        db as unknown as DbTransaction,
        list,
    );
    if (locked.size === 0) return undefined;
    return refuse("locked", tolgee.t("commands.refusals.locked"), {
        param,
        ids: ids(locked),
        ...(param === "performer" || param === "performers"
            ? {}
            : { idsKind: "m" as const }),
    });
}

// ---------------------------------------------------------------------------------------------
// split_move

const splitAtDescription =
    "Where to split: the page and the count in it. The count must be strictly inside the move, not its first or last count.";

const splitParams = z
    .object({
        performer: performerSchema.optional(),
        move: moveIdSchema(
            "The move's id like mv_5 (from list_moves or get_motion). Give `move` or `performer`.",
        ).optional(),
        at: atSchema.describe(splitAtDescription),
    })
    .strict()
    .refine((p) => (p.performer !== undefined) !== (p.move !== undefined), {
        message: "give performer or move, not both",
        path: ["performer"],
    });

export type SplitMoveParams = z.infer<typeof splitParams>;

/** The move to split and the beat, or the refusal */
async function splitPlan(
    db: DbConnection | DbTransaction,
    params: SplitMoveParams,
) {
    if (params.move !== undefined) {
        const isolated = isolationRefusal();
        if (isolated) return { refusal: { ...isolated, param: "at" } };
        const show = await readMoves(db);
        const move = findMove(show, params.move, "move", {
            allowPageMove: true,
        });
        if ("refusal" in move) return move;
        const beat = beatOf(params.at, show);
        if ("refusal" in beat) return beat;
        if (!(move.start < beat.beat && beat.beat < move.end))
            return {
                refusal: refuse(
                    "edit_refused",
                    tolgee.t("commands.moves.refusedSplitOutside"),
                    { param: "at" },
                ),
            };
        return { move, beat: beat.beat };
    }
    const base = await checked(db, params.performer!, params.at);
    if ("refusal" in base) return base;
    const move = moveOf(
        base.show,
        params.performer!,
        (m) => m.start < base.beat && base.beat < m.end,
        { pagesToo: true },
    );
    if ("refusal" in move) return move;
    return { move, beat: base.beat };
}

export const splitMoveCommand: CommandDefinition<SplitMoveParams> = {
    id: "splitMove",
    params: splitParams,
    actionId: "timelineSplitMoveAtPlayhead",
    expertOnly: true,
    writes: true,
    forAgents: {
        name: "split_move",
        titleKey: "commands.splitMove.title",
        descriptionKey: "commands.splitMove.description",
        destructive: false,
        idempotent: false,
    },
    stepLabel: ({ at }) =>
        tolgee.t("commands.splitMove.step", { count: at.count }),
    stepPage: ({ at }) => at.page,
    run: async (params, ctx): Promise<CommandResult> => {
        const planned = await splitPlan(ctx.db, params);
        if ("refusal" in planned) return planned.refusal;
        const target = {
            page: params.at.page,
            count: params.at.count,
            beat: planned.beat,
        };
        if (ctx.dryRun)
            return succeed(tolgee.t("commands.splitMove.summaryDryRun"), {
                target,
                changed: { marchers: ids(planned.move.marcherIds) },
                dryRun: true,
            });
        const marcherParam =
            params.performer !== undefined ? "performer" : "move";
        const written = await writeStep(
            ctx,
            "splitMove",
            async (tx) => {
                // Again inside the write: a change while it waited for the lock could have moved it
                const now = await splitPlan(tx, params);
                if ("refusal" in now) throw new RefusedInWrite(now.refusal);
                const split = await splitTimelineAtBeatInTransaction({
                    tx,
                    timelineId: now.move.id,
                    beat: now.beat,
                });
                // Positions at the split stay; a locked item whose motion around it changed is refused
                const locked = await lockedMoveMembersRefusal(
                    tx,
                    split.motionChanged.map((m) => m.marcherId),
                    marcherParam,
                );
                if (locked) throw new RefusedInWrite(locked);
                return {
                    move: now.move,
                    beforeId: split.before.id,
                    motionChanged: split.motionChanged,
                };
            },
            { marcherParam },
        );
        if ("refusal" in written) return written.refusal;
        const { move, beforeId, motionChanged } = written.result;
        const warnings: CommandWarning[] =
            motionChanged.length === 0
                ? []
                : [
                      {
                          code: "motion_changed",
                          message: tolgee.t(
                              "commands.splitMove.warnings.motionChanged",
                              { count: motionChanged.length },
                          ),
                          ids: motionChanged.map((m) => m.marcherId),
                      },
                  ];
        return succeed(tolgee.t("commands.splitMove.summary"), {
            target,
            changed: {
                moves: [beforeId, move.id],
                marchers: ids(move.marcherIds),
            },
            ...(warnings.length > 0 ? { warnings } : {}),
        });
    },
};

// ---------------------------------------------------------------------------------------------
// merge_move_into_page (P5: widened to merge into any move or page)

const mergeParams = z
    .object({
        performer: performerSchema.optional(),
        at: atSchema
            .describe(
                "A count the move covers, in the page to merge it into: the page and the count in it (with `performer`). The move is one of its own, not a page's.",
            )
            .optional(),
        move: moveIdSchema(
            "The custom move to merge away, like mv_5 (from list_moves or get_motion). Cannot be a page's own move. Pass with `into` or `into_page`.",
        ).optional(),
        into: moveIdSchema(
            "The destination move to merge into, like mv_2 (another custom move or a page's own move). Its counts and name win.",
        ).optional(),
        into_page: idSchema(
            "pg",
            "The page whose own move to merge into, like pg_3 (not Home). Its counts win.",
        ).optional(),
    })
    .strict()
    .refine(
        (p) => {
            const byPerformer = p.performer !== undefined || p.at !== undefined;
            const byMove =
                p.move !== undefined ||
                p.into !== undefined ||
                p.into_page !== undefined;
            if (byPerformer && byMove) return false;
            if (byPerformer)
                return p.performer !== undefined && p.at !== undefined;
            if (byMove)
                return (
                    p.move !== undefined &&
                    (p.into !== undefined) !== (p.into_page !== undefined)
                );
            return false;
        },
        {
            message:
                "give `performer` with `at`, or `move` with `into` or `into_page`",
            path: ["move"],
        },
    );

export type MergeMoveParams = z.infer<typeof mergeParams>;

/** Validates merging `move` into `into` (shared by all parameter forms) */
async function checkMergePair(
    db: DbConnection | DbTransaction,
    move: StoredMove,
    into: StoredMove,
    pageId: number | null,
    memberParam: string,
    targetParam: string,
): Promise<
    | { move: StoredMove; into: StoredMove; pageId: number | null }
    | { refusal: CommandRefusal }
> {
    if (move.id === into.id)
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.mergeMove.refusedSameMove"),
                { param: targetParam, ids: [into.id] },
            ),
        };
    const both = ids(move.marcherIds).filter((id) => into.marcherIds.has(id));
    if (both.length > 0)
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.mergeMove.refusedInBoth", {
                    count: both.length,
                }),
                {
                    param: memberParam,
                    ids: both,
                    ...(memberParam === "performer"
                        ? {}
                        : { idsKind: "m" as const }),
                },
            ),
        };
    // Fitting retimes the move's members; nothing moves when the counts are the same
    if (mergeFits(move, into)) {
        const locked = await lockedMoveMembersRefusal(
            db,
            move.marcherIds,
            memberParam,
        );
        if (locked) return { refusal: locked };
    }
    return { move, into, pageId };
}

/** The move, the destination move it merges into, and any page id, or the refusal */
async function mergePlan(
    db: DbConnection | DbTransaction,
    params: MergeMoveParams,
) {
    if (params.move !== undefined) {
        const isolated = isolationRefusal();
        if (isolated) return { refusal: { ...isolated, param: "move" } };
        const show = await readMoves(db);
        const move = findMove(show, params.move, "move", {
            allowPageMove: false,
            pageReasonKey: "commands.mergeMove.refusedPageSource",
        });
        if ("refusal" in move) return move;
        if (params.into !== undefined) {
            const into = findMove(show, params.into, "into", {
                allowPageMove: true,
            });
            if ("refusal" in into) return into;
            const pageId = show.pageOfMove.get(into.id)?.id ?? null;
            return checkMergePair(db, move, into, pageId, "move", "into");
        }
        const flag = show.flags.find((f) => f.page.id === params.into_page);
        if (!flag)
            return {
                refusal: refuse(
                    "not_found",
                    tolgee.t("commands.refusals.notFound", {
                        param: "into_page",
                    }),
                    { param: "into_page", ids: [params.into_page!] },
                ),
            };
        const pageMove = flag.range
            ? pageTimelineOver(show.moves, show.boxes, flag.range)
            : null;
        if (!pageMove || pageMove.id === move.id)
            return {
                refusal: refuse(
                    "edit_refused",
                    tolgee.t("commands.mergeMove.refusedNoPage"),
                    { param: "into_page" },
                ),
            };
        return checkMergePair(
            db,
            move,
            pageMove,
            flag.page.id,
            "move",
            "into_page",
        );
    }
    const base = await checked(db, params.performer!, params.at!);
    if ("refusal" in base) return base;
    const { show, beat } = base;
    const move = moveOf(
        show,
        params.performer!,
        (m) => m.start < beat && beat <= m.end,
        { pagesToo: false },
    );
    if ("refusal" in move) return move;
    // Into the page `at` names, one of the pages the move overlaps, as the person's move menu
    // offers Merge into each page it overlaps (`overlappedPageTimelines`)
    const flag = show.flags.find((f) => f.page.id === params.at!.page)!;
    const pageMove = pageTimelineOver(show.moves, show.boxes, flag.range!);
    if (!pageMove || pageMove.id === move.id)
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.mergeMove.refusedNoPage"),
                { param: "at" },
            ),
        };
    return checkMergePair(db, move, pageMove, flag.page.id, "performer", "at");
}

export const mergeMoveCommand: CommandDefinition<MergeMoveParams> = {
    id: "mergeMoveIntoPage",
    params: mergeParams,
    actionId: "mergeMoveIntoPage",
    expertOnly: true,
    writes: true,
    forAgents: {
        name: "merge_move_into_page",
        titleKey: "commands.mergeMove.title",
        descriptionKey: "commands.mergeMove.description",
        destructive: true,
        idempotent: false,
    },
    stepLabel: () => tolgee.t("commands.mergeMove.step"),
    stepPage: (params) =>
        params.at !== undefined
            ? params.at.page
            : params.into_page !== undefined
              ? params.into_page
              : null,
    run: async (params, ctx): Promise<CommandResult> => {
        const planned = await mergePlan(ctx.db, params);
        if ("refusal" in planned) return planned.refusal;
        const fits = mergeFits(planned.move, planned.into);
        const intoPage = planned.pageId !== null;
        const summaryOf = (dryRun: boolean) =>
            tolgee.t(
                dryRun
                    ? intoPage
                        ? "commands.mergeMove.summaryDryRun"
                        : "commands.mergeMove.summaryMoveDryRun"
                    : intoPage
                      ? "commands.mergeMove.summary"
                      : "commands.mergeMove.summaryMove",
                { fit: fits ? "yes" : "no" },
            );
        const target = {
            ...(planned.pageId !== null ? { page: planned.pageId } : {}),
            start_beat: planned.into.start,
            end_beat: planned.into.end,
        };
        if (ctx.dryRun)
            return succeed(summaryOf(true), {
                target,
                changed: {
                    moves: [planned.into.id],
                    removed_moves: [planned.move.id],
                    marchers: ids(planned.move.marcherIds),
                },
                dryRun: true,
            });
        const marcherParam =
            params.performer !== undefined ? "performer" : "move";
        const written = await writeStep(
            ctx,
            "mergeMoveIntoPage",
            async (tx) => {
                const now = await mergePlan(tx, params);
                if ("refusal" in now) throw new RefusedInWrite(now.refusal);
                const merged = await mergeMovesInTransaction({
                    tx,
                    sourceId: now.move.id,
                    targetId: now.into.id,
                });
                return {
                    sourceId: now.move.id,
                    targetId: now.into.id,
                    marcherIds: merged.marcherIds,
                };
            },
            { marcherParam },
        );
        if ("refusal" in written) return written.refusal;
        return succeed(summaryOf(false), {
            target,
            changed: {
                moves: [written.result.targetId],
                removed_moves: [written.result.sourceId],
                marchers: written.result.marcherIds,
            },
        });
    },
};

// ---------------------------------------------------------------------------------------------
// split_marchers_out (P4: split selected marchers into a new move)

const splitMarchersOutParams = z
    .object({
        move: moveIdSchema(
            "The move to peel performers out of, like mv_5 (from list_moves or get_motion). May be a page's own move or a custom move.",
        ),
        performers: z
            .array(idSchema("m", "A marcher or prop id like m_41."))
            .min(1)
            .max(1000)
            .refine((list) => new Set(list).size === list.length, {
                message: "each performer once",
            })
            .describe(
                "The performers to split into a new move over the same counts.",
            ),
    })
    .strict();

export type SplitMarchersOutParams = z.infer<typeof splitMarchersOutParams>;

async function planSplitMarchersOut(
    db: DbConnection | DbTransaction,
    { move: moveId, performers }: SplitMarchersOutParams,
) {
    const isolated = isolationRefusal();
    if (isolated) return { refusal: { ...isolated, param: "move" } };
    const found = await db
        .select({ id: schema.marchers.id })
        .from(schema.marchers)
        .where(inArray(schema.marchers.id, performers))
        .all();
    const known = new Set(found.map((m) => m.id));
    const missing = performers.filter((id) => !known.has(id));
    if (missing.length > 0)
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", {
                    param: "performers",
                }),
                { param: "performers", ids: missing },
            ),
        };
    const locked = await lockedMoveMembersRefusal(db, performers, "performers");
    if (locked) return { refusal: locked };
    const show = await readMoves(db);
    const move = findMove(show, moveId, "move", { allowPageMove: true });
    if ("refusal" in move) return move;
    const isPage = show.pageMoveIds.has(move.id);
    const blocker = splitMembershipBlocker(
        move.marcherIds,
        performers,
        tolgee.t("timeline.where.thisMove"),
        { pageMove: isPage },
    );
    if (blocker)
        return {
            refusal: refuse("edit_refused", translateTimelineText(blocker), {
                param: "performers",
            }),
        };
    const chosen = performers.filter((id) => move.marcherIds.has(id));
    const shared = await splitRefusal(
        db as unknown as DbTransaction,
        move.id,
        chosen,
    );
    if (shared)
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t(
                    shared.reason === "shape"
                        ? "commands.splitMarchersOut.refusedShape"
                        : "commands.splitMarchersOut.refusedFollow",
                ),
                { param: "performers", ids: shared.leaving },
            ),
        };
    return {
        move,
        chosen: [...chosen].sort((a, b) => a - b),
        notInMove: performers
            .filter((id) => !move.marcherIds.has(id))
            .sort((a, b) => a - b),
    };
}

export const splitMarchersOutCommand: CommandDefinition<SplitMarchersOutParams> =
    {
        id: "splitMarchersOut",
        params: splitMarchersOutParams,
        actionId: "splitSelectedIntoNewMove",
        expertOnly: true,
        writes: true,
        forAgents: {
            name: "split_marchers_out",
            titleKey: "commands.splitMarchersOut.title",
            descriptionKey: "commands.splitMarchersOut.description",
            destructive: false,
            idempotent: false,
        },
        stepLabel: ({ performers }) =>
            tolgee.t("commands.splitMarchersOut.step", {
                count: performers.length,
            }),
        run: async (params, ctx): Promise<CommandResult> => {
            const planned = await planSplitMarchersOut(ctx.db, params);
            if ("refusal" in planned) return planned.refusal;
            const target = {
                start_beat: planned.move.start,
                end_beat: planned.move.end,
            };
            const notInMoveWarning = (
                notInMove: readonly number[],
            ): CommandWarning[] =>
                notInMove.length === 0
                    ? []
                    : [
                          {
                              code: "not_in_move",
                              message: tolgee.t(
                                  "commands.splitMarchersOut.warnings.notInMove",
                                  { count: notInMove.length },
                              ),
                              ids: [...notInMove],
                          },
                      ];
            if (ctx.dryRun) {
                const warnings = notInMoveWarning(planned.notInMove);
                return succeed(
                    tolgee.t("commands.splitMarchersOut.summaryDryRun", {
                        count: planned.chosen.length,
                    }),
                    {
                        target,
                        changed: {
                            moves: [planned.move.id],
                            marchers: planned.chosen,
                        },
                        ...(warnings.length > 0 ? { warnings } : {}),
                        dryRun: true,
                    },
                );
            }
            const written = await writeStep(
                ctx,
                "splitMarchersOut",
                async (tx) => {
                    const now = await planSplitMarchersOut(tx, params);
                    if ("refusal" in now) throw new RefusedInWrite(now.refusal);
                    return await splitMarchersIntoNewMoveInTransaction({
                        tx,
                        timelineId: now.move.id,
                        marcherIds: params.performers,
                    });
                },
                { marcherParam: "performers" },
            );
            if ("refusal" in written) return written.refusal;
            const split = written.result;
            const warnings = notInMoveWarning(split.notInMove);
            return succeed(
                tolgee.t("commands.splitMarchersOut.summary", {
                    count: split.marcherIds.length,
                }),
                {
                    target: {
                        start_beat: split.timeline.start_beat,
                        end_beat: split.timeline.end_beat,
                    },
                    changed: {
                        moves: [split.timeline.id, split.fromTimelineId],
                        marchers: split.marcherIds,
                    },
                    ...(warnings.length > 0 ? { warnings } : {}),
                },
            );
        },
    };

// ---------------------------------------------------------------------------------------------
// retime_move (P6 shift a move, P7 resize start or end edge)

const retimeMoveParams = z
    .object({
        move: moveIdSchema(
            "The custom move to shift or resize, like mv_5 (from list_moves or get_motion). For a page's own move, use move_page_flag.",
        ),
        shift_counts: z
            .number()
            .int()
            .min(-10000)
            .max(10000)
            .optional()
            .describe(
                "Counts to shift the whole move in time: positive moves it later, negative earlier. Cannot be combined with start_beat or end_beat.",
            ),
        start_beat: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe(
                "New start beat of the move (as list_moves reports start_beat). Leave out to keep the start where it is.",
            ),
        end_beat: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
                "New end beat of the move (as list_moves reports end_beat). Leave out to keep the end where it is.",
            ),
    })
    .strict()
    .refine(
        (p) => {
            const hasShift = p.shift_counts !== undefined;
            const hasResize =
                p.start_beat !== undefined || p.end_beat !== undefined;
            return hasShift !== hasResize;
        },
        {
            message:
                "give either shift_counts or at least one of start_beat/end_beat",
            path: ["shift_counts"],
        },
    );

export type RetimeMoveParams = z.infer<typeof retimeMoveParams>;

/** Checks shift overlap (E-A3) before writing so dry runs catch collisions too */
async function shiftOverlapRefusal(
    db: DbConnection | DbTransaction,
    timelineId: number,
    delta: number,
): Promise<CommandRefusal | undefined> {
    const T = schema.timeline_transitions;
    const A = schema.timeline_assignments;
    const transitionIds = (
        await db
            .select({ id: T.id })
            .from(T)
            .where(inArray(T.timeline_id, [timelineId]))
            .all()
    ).map((t) => t.id);
    if (transitionIds.length === 0) return undefined;
    const moved = await db
        .select()
        .from(A)
        .where(inArray(A.transition_id, transitionIds))
        .all();
    if (moved.length === 0) return undefined;
    const marcherIds = [...new Set(moved.map((a) => a.marcher_id))];
    const others = await db
        .select()
        .from(A)
        .where(
            and(
                inArray(A.marcher_id, marcherIds),
                notInArray(A.transition_id, transitionIds),
            ),
        )
        .all();
    const overlapping = new Set<number>();
    for (const a of moved) {
        const start = a.start_beat + delta;
        const end = a.end_beat + delta;
        if (
            others.some(
                (o) =>
                    o.marcher_id === a.marcher_id &&
                    o.layer === a.layer &&
                    o.start_beat < end &&
                    start < o.end_beat,
            )
        )
            overlapping.add(a.marcher_id);
    }
    if (overlapping.size === 0) return undefined;
    return refuse(
        "edit_refused",
        tolgee.t("commands.retimeMove.refusedOverlap"),
        { param: "shift_counts", ids: ids(overlapping), idsKind: "m" },
    );
}

interface RetimePlan {
    readonly move: StoredMove;
    readonly mode: "shift" | "resize";
    readonly delta: number;
    readonly start: number;
    readonly end: number;
}

async function planShiftMove(
    db: DbConnection | DbTransaction,
    move: StoredMove,
    delta: number,
    minStart: number,
): Promise<RetimePlan | { refusal: CommandRefusal }> {
    const start = move.start + delta;
    const end = move.end + delta;
    if (delta === 0) return { move, mode: "shift", delta: 0, start, end };
    if (start < minStart)
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.retimeMove.refusedBeforeStart"),
                { param: "shift_counts" },
            ),
        };
    if (
        await pageMoveTakenOver(db as unknown as DbTransaction, move.id, {
            start,
            end,
        })
    )
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.retimeMove.refusedPageTakeover"),
                { param: "shift_counts" },
            ),
        };
    const overlap = await shiftOverlapRefusal(db, move.id, delta);
    if (overlap) return { refusal: overlap };
    return { move, mode: "shift", delta, start, end };
}

async function planResizeMove(
    db: DbConnection | DbTransaction,
    move: StoredMove,
    startBeat: number | undefined,
    endBeat: number | undefined,
    minStart: number,
): Promise<RetimePlan | { refusal: CommandRefusal }> {
    const start = startBeat ?? move.start;
    const end = endBeat ?? move.end;
    if (start === move.start && end === move.end)
        return { move, mode: "resize", delta: 0, start, end };
    if (start !== move.start && start < minStart)
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.retimeMove.refusedBeforeStart"),
                { param: "start_beat" },
            ),
        };
    const limits = await readTimelineResizeLimits(db, move.id);
    if (!limits)
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", { param: "move" }),
                { param: "move", ids: [move.id] },
            ),
        };
    const why = timelineResizeRefusal(limits, start, end);
    if (why)
        return {
            refusal: refuse("edit_refused", translateTimelineText(why), {
                param:
                    start !== move.start && end === move.end
                        ? "start_beat"
                        : end !== move.end && start === move.start
                          ? "end_beat"
                          : "move",
            }),
        };
    return { move, mode: "resize", delta: 0, start, end };
}

async function planRetimeMove(
    db: DbConnection | DbTransaction,
    params: RetimeMoveParams,
): Promise<RetimePlan | { refusal: CommandRefusal }> {
    const isolated = isolationRefusal();
    if (isolated) return { refusal: { ...isolated, param: "move" } };
    const show = await readMoves(db);
    const move = findMove(show, params.move, "move", {
        allowPageMove: false,
        pageReasonKey: "commands.retimeMove.refusedPageMove",
    });
    if ("refusal" in move) return move;
    const locked = await lockedMoveMembersRefusal(db, move.marcherIds, "move");
    if (locked) return { refusal: locked };
    const minStart = showStartBeat(await readPageGrid(db));
    return params.shift_counts !== undefined
        ? planShiftMove(db, move, params.shift_counts, minStart)
        : planResizeMove(
              db,
              move,
              params.start_beat,
              params.end_beat,
              minStart,
          );
}

function retimeSummary(
    mode: "shift" | "resize",
    delta: number,
    changed: boolean,
    dryRun: boolean,
): string {
    if (!changed) return tolgee.t("commands.results.unchanged");
    const key =
        mode === "shift"
            ? dryRun
                ? "commands.retimeMove.summaryShiftDryRun"
                : "commands.retimeMove.summaryShift"
            : dryRun
              ? "commands.retimeMove.summaryResizeDryRun"
              : "commands.retimeMove.summaryResize";
    return tolgee.t(key, {
        counts: Math.abs(delta),
        direction: delta > 0 ? "later" : "earlier",
    });
}

export const retimeMoveCommand: CommandDefinition<RetimeMoveParams> = {
    id: "retimeMove",
    params: retimeMoveParams,
    expertOnly: true,
    writes: true,
    forAgents: {
        name: "retime_move",
        titleKey: "commands.retimeMove.title",
        descriptionKey: "commands.retimeMove.description",
        destructive: true,
        idempotent: false,
    },
    stepLabel: (params) =>
        tolgee.t(
            params.shift_counts !== undefined
                ? "commands.retimeMove.stepShift"
                : "commands.retimeMove.stepResize",
        ),
    run: async (params, ctx): Promise<CommandResult> => {
        const planned = await planRetimeMove(ctx.db, params);
        if ("refusal" in planned) return planned.refusal;
        const unchanged =
            planned.start === planned.move.start &&
            planned.end === planned.move.end;
        const target = { start_beat: planned.start, end_beat: planned.end };
        if (ctx.dryRun)
            return succeed(
                retimeSummary(planned.mode, planned.delta, !unchanged, true),
                {
                    target,
                    changed: unchanged
                        ? { moves: [], marchers: [] }
                        : {
                              moves: [planned.move.id],
                              marchers: ids(planned.move.marcherIds),
                          },
                    dryRun: true,
                },
            );
        const written = await writeStep(
            ctx,
            "retimeMove",
            async (tx) => {
                const now = await planRetimeMove(tx, params);
                if ("refusal" in now) throw new RefusedInWrite(now.refusal);
                if (now.start === now.move.start && now.end === now.move.end)
                    throw new NothingChanged({
                        start: now.start,
                        end: now.end,
                        changed: false,
                        memberIds: [] as number[],
                    });
                const next =
                    now.mode === "shift"
                        ? await shiftTimelineInTransaction({
                              tx,
                              timelineId: now.move.id,
                              delta: now.delta,
                          }).then((r) => ({
                              start: r.startBeat,
                              end: r.endBeat,
                          }))
                        : (
                              await resizeTimelineInTransaction({
                                  tx,
                                  timelineId: now.move.id,
                                  start: now.start,
                                  end: now.end,
                              })
                          ).to;
                return {
                    ...next,
                    changed: true,
                    memberIds: ids(now.move.marcherIds),
                };
            },
            { marcherParam: "move" },
        );
        if ("refusal" in written) return written.refusal;
        const { start, end, changed, memberIds: moved } = written.result;
        return succeed(
            retimeSummary(planned.mode, planned.delta, changed, false),
            {
                target: { start_beat: start, end_beat: end },
                changed: changed
                    ? { moves: [params.move], marchers: moved }
                    : { moves: [], marchers: [] },
            },
        );
    },
};

// ---------------------------------------------------------------------------------------------
// rename_move (P8 part 1: quiet undoable rename)

const renameMoveParams = z
    .object({
        move: moveIdSchema(
            "The custom move to rename, like mv_5 (from list_moves or get_motion). Page moves take their page's name and cannot be renamed.",
        ),
        name: z
            .string()
            .max(100)
            .nullable()
            .describe(
                'The move\'s new name. Pass "" or null to reset a custom name to an automatic "Move N" name.',
            ),
    })
    .strict();

export type RenameMoveParams = z.infer<typeof renameMoveParams>;

async function planRenameMove(
    db: DbConnection | DbTransaction,
    { move: moveId, name }: RenameMoveParams,
) {
    const show = await readMoves(db);
    const move = findMove(show, moveId, "move", {
        allowPageMove: false,
        pageReasonKey: "commands.renameMove.refusedPageMove",
    });
    if ("refusal" in move) return move;
    const next = normalizeMoveName(name);
    const unchanged =
        move.name === next ||
        (next === null && autoMoveNumber(move.name) !== null);
    return { move, unchanged };
}

export const renameMoveCommand: CommandDefinition<RenameMoveParams> = {
    id: "renameMove",
    params: renameMoveParams,
    expertOnly: true,
    writes: true,
    forAgents: {
        name: "rename_move",
        titleKey: "commands.renameMove.title",
        descriptionKey: "commands.renameMove.description",
        destructive: false,
        idempotent: true,
    },
    stepLabel: () => tolgee.t("commands.renameMove.step"),
    run: async (params, ctx): Promise<CommandResult> => {
        const planned = await planRenameMove(ctx.db, params);
        if ("refusal" in planned) return planned.refusal;
        const target = {
            start_beat: planned.move.start,
            end_beat: planned.move.end,
        };
        if (ctx.dryRun)
            return succeed(
                planned.unchanged
                    ? tolgee.t("commands.results.unchanged")
                    : tolgee.t("commands.renameMove.summaryDryRun"),
                {
                    target,
                    changed: { moves: planned.unchanged ? [] : [params.move] },
                    dryRun: true,
                },
            );
        const written = await writeStep(ctx, "renameMove", async (tx) => {
            const now = await planRenameMove(tx, params);
            if ("refusal" in now) throw new RefusedInWrite(now.refusal);
            const renamed = await renameTimelineInTransaction({
                tx,
                timelineId: now.move.id,
                name: params.name,
            });
            if (!renamed) throw new NothingChanged(false);
            return true;
        });
        if ("refusal" in written) return written.refusal;
        const changed = written.result;
        return succeed(
            changed
                ? tolgee.t("commands.renameMove.summary")
                : tolgee.t("commands.results.unchanged"),
            {
                target,
                changed: { moves: changed ? [params.move] : [] },
            },
        );
    },
};

// ---------------------------------------------------------------------------------------------
// deleteMoveCommand (P8 part 2: internal command behind `delete_move`'s request card)

const moveSnapshotSchema = z
    .object({
        id: z.number().int().positive(),
        label: z.string(),
        start_beat: z.number().int(),
        end_beat: z.number().int(),
        members: z.array(z.number().int().positive()),
    })
    .strict();

export type MoveDeleteSnapshot = z.infer<typeof moveSnapshotSchema>;

const deleteMoveParams = z
    .object({
        move: moveIdSchema("The custom move to delete, like mv_5."),
        expected: moveSnapshotSchema.optional(),
    })
    .strict();

export type DeleteMoveParams = z.infer<typeof deleteMoveParams>;

/** Reads a custom move's snapshot for confirmation, or refuses if missing/page-move/locked */
export async function loadMoveDeleteSnapshot(
    db: DbConnection | DbTransaction,
    moveId: number,
): Promise<{ snapshot: MoveDeleteSnapshot } | { refusal: CommandRefusal }> {
    const isolated = isolationRefusal();
    if (isolated) return { refusal: { ...isolated, param: "move" } };
    const show = await readMoves(db);
    const move = findMove(show, moveId, "move", {
        allowPageMove: false,
        pageReasonKey: "commands.deleteMove.refusedPageMove",
    });
    if ("refusal" in move) return move;
    const locked = await lockedMoveMembersRefusal(db, move.marcherIds, "move");
    if (locked) return { refusal: locked };
    return {
        snapshot: {
            id: move.id,
            label:
                show.labels.get(move.id) ??
                move.name ??
                tolgee.t("timeline.moveName.unnamed"),
            start_beat: move.start,
            end_beat: move.end,
            members: ids(move.marcherIds),
        },
    };
}

/** Verifies the move shown on the confirmation card still matches before deleting */
export async function verifyMoveDeleteSnapshot(
    db: DbConnection | DbTransaction,
    expected: MoveDeleteSnapshot,
): Promise<{ ok: true } | { ok: false; reason: "missing" | "changed" }> {
    const show = await readMoves(db);
    const move = show.moves.find((m) => m.id === expected.id);
    if (!move || show.pageMoveIds.has(move.id))
        return { ok: false, reason: "missing" };
    const currentMembers = ids(move.marcherIds);
    const sameMembers =
        currentMembers.length === expected.members.length &&
        currentMembers.every((id, i) => id === expected.members[i]);
    if (
        move.start !== expected.start_beat ||
        move.end !== expected.end_beat ||
        !sameMembers
    )
        return { ok: false, reason: "changed" };
    return { ok: true };
}

/**
 * Deletes a custom move (one undoable step). Intentionally NOT flagged `forAgents`: agents must go
 * through `delete_move` in `agents/tools/moveTools.ts`, which requires the person's confirmation
 * on the destructive request card (ADR 0022 amendment 2026-12-13).
 */
export const deleteMoveCommand: CommandDefinition<DeleteMoveParams> = {
    id: "deleteMove",
    params: deleteMoveParams,
    expertOnly: true,
    writes: true,
    stepLabel: () => tolgee.t("commands.deleteMove.step"),
    run: async ({ move: moveId, expected }, ctx): Promise<CommandResult> => {
        const loaded = await loadMoveDeleteSnapshot(ctx.db, moveId);
        if ("refusal" in loaded) return loaded.refusal;
        const { snapshot } = loaded;
        if (ctx.dryRun)
            return succeed(tolgee.t("commands.deleteMove.summaryDryRun"), {
                target: {
                    start_beat: snapshot.start_beat,
                    end_beat: snapshot.end_beat,
                },
                changed: {
                    removed_moves: [moveId],
                    marchers: snapshot.members,
                },
                dryRun: true,
            });
        const written = await writeStep(
            ctx,
            "deleteMove",
            async (tx) => {
                if (expected) {
                    const check = await verifyMoveDeleteSnapshot(tx, expected);
                    if (!check.ok)
                        throw new RefusedInWrite(
                            refuse(
                                check.reason === "missing"
                                    ? "not_found"
                                    : "stale_revision",
                                tolgee.t("agents.tools.deleteMove.moveChanged"),
                                { param: "move", ids: [moveId] },
                            ),
                        );
                }
                const now = await loadMoveDeleteSnapshot(tx, moveId);
                if ("refusal" in now) throw new RefusedInWrite(now.refusal);
                const { changedPages } =
                    await deleteTimelineAndCompareInTransaction({
                        tx,
                        timelineId: moveId,
                    });
                return {
                    snapshot: now.snapshot,
                    changedPages: changedPages.map((p) => p.id),
                };
            },
            { marcherParam: "move" },
        );
        if ("refusal" in written) return written.refusal;
        const { snapshot: done, changedPages } = written.result;
        return succeed(
            tolgee.t("commands.deleteMove.summary", {
                pages: changedPages.length,
            }),
            {
                target: {
                    start_beat: done.start_beat,
                    end_beat: done.end_beat,
                },
                changed: {
                    removed_moves: [done.id],
                    marchers: done.members,
                    ...(changedPages.length > 0 ? { pages: changedPages } : {}),
                },
            },
        );
    },
};
