import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { queryClient } from "@/global/queryClient";
import type { DbConnection, DbTransaction } from "@/db-functions/types";
import { afterCountEdit } from "@/tempo/countEditEffects";
import {
    deleteArgsFor,
    findFewerSafeEnd,
    insertArgsFor,
    planAddCounts,
    planRemoveCounts,
    wouldRemoveAnyPage,
    type AddCountsPlan,
    type CountDrillChoice,
    type RemoveCountsPlan,
} from "@/tempo/countEditPlan";
import {
    deleteCountsInTransaction,
    HiddenSetError,
    insertCountsInTransaction,
    readHiddenSetsIn,
    readMovesIn,
    type DeleteCountsArgs,
    type HiddenSet,
    type InsertCountsArgs,
} from "@/tempo/tempoWrites";
import { readTempo, type Tempo } from "./setTempo";
import {
    activeMeasures,
    invalidateTempoQueries,
    invalidMusicParam,
    musicCountSchema,
    pagesOver,
    resolveMeasure,
    resolveMusicCount,
} from "./musicEdits";
import { refuse, succeed } from "./runCommand";
import { RefusedInWrite, writeStep } from "./writeStep";
import type { CommandRefusal, CommandResult, CommandWarning } from "./result";
import type { CommandDefinition } from "./types";

/**
 * Adding and removing counts or whole measures for agents (gap audit T1 and T2):
 * - `insert_counts`: add counts before/after a count, or add whole measures before/after a
 *   measure, with the drill choice `keep`, `shift`, or `adjust`.
 * - `delete_counts`: remove a count, a range of counts, or whole measures, with the same drill
 *   choice and hidden-set checks (and optional `end_hidden_moves_early`).
 *
 * Both share `tempo/countEditPlan.ts` and `tempo/tempoWrites.ts` with Edit music (`TempoBand.tsx`).
 */

const drillChoiceSchema = z
    .enum(["keep", "shift", "adjust"])
    .describe(
        '"keep": re-space the measure so later music stays on the same seconds (single count only, as "Keep everything else in place" in Edit music), and moves over the spot keep their counts. "shift": shift later music in time while moves over the spot keep their counts. "adjust": shift later music in time and stretch or shrink moves over the spot (as "Shift everything after" in Edit music).',
    );

// ---------------------------------------------------------------------------------------------
// T1: insert_counts

const insertCountsParams = z
    .object({
        at: z
            .object({
                measure: z
                    .number()
                    .int()
                    .describe("The measure number as get_music returns it."),
                count: z
                    .number()
                    .int()
                    .min(1)
                    .optional()
                    .describe(
                        "1-based count in that measure (as get_music uses). Required when adding counts; omit when adding measures.",
                    ),
                position: z
                    .enum(["before", "after"])
                    .optional()
                    .describe(
                        'Insert "before" (default) or "after" the named count or measure.',
                    ),
            })
            .strict()
            .describe(
                "Where in the music to insert: a measure and count (when adding counts), or a measure (when adding measures).",
            ),
        counts: z
            .number()
            .int()
            .min(1)
            .max(200)
            .optional()
            .describe(
                "How many counts to insert. Give counts or measures, not both.",
            ),
        measures: z
            .number()
            .int()
            .min(1)
            .max(50)
            .optional()
            .describe(
                "How many whole measures to insert (each with the named measure's count length and time signature). Give counts or measures, not both.",
            ),
        drill: drillChoiceSchema,
    })
    .strict()
    .refine((p) => (p.counts === undefined) !== (p.measures === undefined), {
        message: "give counts or measures, not both",
        path: ["counts"],
    })
    .refine((p) => p.counts === undefined || p.at.count !== undefined, {
        message: "at.count is required when adding counts",
        path: ["at", "count"],
    })
    .refine((p) => p.measures === undefined || p.at.count === undefined, {
        message: "omit at.count when adding whole measures",
        path: ["at", "count"],
    })
    .refine(
        (p) =>
            p.drill !== "keep" || (p.measures === undefined && p.counts === 1),
        {
            message:
                'drill "keep" is only for inserting 1 count; use "shift" or "adjust" for multiple counts or measures',
            path: ["drill"],
        },
    );

export type InsertCountsParams = z.infer<typeof insertCountsParams>;

async function resolveInsertPlan(
    p: InsertCountsParams,
    conn: DbConnection | DbTransaction,
    tempo: Tempo,
): Promise<
    | { plan: AddCountsPlan; args: InsertCountsArgs; pages: number[] }
    | { refusal: CommandRefusal }
> {
    const position = p.at.position ?? "before";
    let atBeat: number;
    let totalCounts: number;
    let asMeasure = false;
    let measureCount = 1;
    let copyFollowingMeter = true;

    if (p.measures !== undefined) {
        const found = resolveMeasure(p.at.measure, tempo.data, "at.measure");
        if ("refusal" in found) return found;
        const { measure } = found;
        atBeat =
            position === "after"
                ? measure.start + measure.counts
                : measure.start;
        totalCounts = measure.counts * p.measures;
        asMeasure = true;
        measureCount = p.measures;
        copyFollowingMeter = position === "before";
    } else {
        const resolved = resolveMusicCount(
            { measure: p.at.measure, count: p.at.count! },
            tempo.data,
            "at",
        );
        if ("refusal" in resolved) return resolved;
        atBeat = position === "after" ? resolved.beat + 1 : resolved.beat;
        totalCounts = p.counts!;
    }

    const pageStarts = new Set(
        tempo.flags.flatMap((f) => (f.range ? [f.range.start] : [])),
    );
    const moves = await readMovesIn(conn);
    const plan = planAddCounts({
        data: tempo.data,
        at: atBeat,
        count: totalCounts,
        asMeasure,
        measureCount,
        copyFollowingMeter,
        moves,
        isPageStart: (beat) => pageStarts.has(beat),
    });
    const args = insertArgsFor(plan, p.drill);
    if (!args) {
        return invalidMusicParam(
            "drill",
            '"shift" or "adjust" (keep is only for inserting 1 count)',
        );
    }
    const pages = pagesOver(
        tempo,
        Math.max(1, atBeat - 1),
        Math.max(1, atBeat - 1) + 1,
    );
    return { plan, args, pages };
}

function insertSummary(p: InsertCountsParams, dryRun: boolean): string {
    const position = p.at.position ?? "before";
    if (p.measures !== undefined) {
        return tolgee.t(
            dryRun
                ? "commands.insertCounts.measuresDryRun"
                : "commands.insertCounts.measuresDone",
            {
                count: p.measures,
                measure: String(p.at.measure),
                position,
            },
        );
    }
    return tolgee.t(
        dryRun
            ? "commands.insertCounts.countsDryRun"
            : "commands.insertCounts.countsDone",
        {
            count: p.counts!,
            measure: String(p.at.measure),
            beat: String(p.at.count!),
            position,
        },
    );
}

export const insertCountsCommand: CommandDefinition<InsertCountsParams> = {
    id: "insertCounts",
    params: insertCountsParams,
    writes: true,
    forAgents: {
        name: "insert_counts",
        titleKey: "commands.insertCounts.title",
        descriptionKey: "commands.insertCounts.description",
        destructive: false,
        idempotent: false,
    },
    stepLabel: (p) =>
        p.measures !== undefined
            ? tolgee.t("commands.insertCounts.stepMeasures", {
                  count: p.measures,
              })
            : tolgee.t("commands.insertCounts.stepCounts", {
                  count: p.counts ?? 1,
              }),
    run: async (p, ctx): Promise<CommandResult> => {
        const tempo = await readTempo(ctx.db);
        const planned = await resolveInsertPlan(p, ctx.db, tempo);
        if ("refusal" in planned) return planned.refusal;
        const target = {
            start_beat: planned.plan.at,
            end_beat: planned.plan.at + planned.plan.count,
        };
        if (ctx.dryRun) {
            return succeed(insertSummary(p, true), {
                target,
                changed: { pages: planned.pages },
                dryRun: true,
            });
        }
        const written = await writeStep(ctx, "insertCounts", async (tx) => {
            const now = await readTempo(tx);
            const again = await resolveInsertPlan(p, tx, now);
            if ("refusal" in again) throw new RefusedInWrite(again.refusal);
            const editResult = await insertCountsInTransaction(tx, again.args);
            return {
                editResult,
                target: {
                    start_beat: again.plan.at,
                    end_beat: again.plan.at + again.plan.count,
                },
                pages: again.pages,
            };
        });
        if ("refusal" in written) return written.refusal;
        await invalidateTempoQueries();
        afterCountEdit(written.result.editResult, queryClient);
        const warnings: CommandWarning[] =
            written.result.editResult.couldNotKeep > 0
                ? [
                      {
                          code: "moves_could_not_keep",
                          message: tolgee.t(
                              "commands.countEdits.warningCouldNotKeep",
                              { count: written.result.editResult.couldNotKeep },
                          ),
                      },
                  ]
                : [];
        return succeed(insertSummary(p, false), {
            target: written.result.target,
            changed: { pages: written.result.pages },
            ...(warnings.length ? { warnings } : {}),
        });
    },
};

// ---------------------------------------------------------------------------------------------
// T2: delete_counts

const deleteCountsParams = z
    .object({
        range: z
            .object({
                start: musicCountSchema.describe(
                    "First count to remove (inclusive).",
                ),
                end: musicCountSchema
                    .optional()
                    .describe(
                        "Last count to remove (inclusive). Omit to remove only start.",
                    ),
            })
            .strict()
            .optional()
            .describe(
                "A single count or inclusive range of counts to remove. Give range or measures, not both.",
            ),
        measures: z
            .object({
                first_measure: z
                    .number()
                    .int()
                    .describe(
                        "First measure to remove, by its number as get_music returns it.",
                    ),
                last_measure: z
                    .number()
                    .int()
                    .optional()
                    .describe(
                        "Last measure to remove (inclusive). Omit to remove only first_measure.",
                    ),
            })
            .strict()
            .optional()
            .describe(
                "One measure or an inclusive range of whole measures to remove. Give range or measures, not both.",
            ),
        drill: drillChoiceSchema,
        end_hidden_moves_early: z
            .boolean()
            .optional()
            .describe(
                "When removing these counts would leave an inner move (keyframe) ending on the same count as the move under it (hiding that set), set true to end the inner move one count earlier instead. Default false (refused with details).",
            ),
    })
    .strict()
    .refine((p) => (p.range === undefined) !== (p.measures === undefined), {
        message: "give range or measures, not both",
        path: ["range"],
    });

export type DeleteCountsParams = z.infer<typeof deleteCountsParams>;

function resolveDeleteSpan(
    p: DeleteCountsParams,
    tempo: Tempo,
): { from: number; to: number } | { refusal: CommandRefusal } {
    if (p.range) {
        const start = resolveMusicCount(
            p.range.start,
            tempo.data,
            "range.start",
        );
        if ("refusal" in start) return start;
        if (!p.range.end) return { from: start.beat, to: start.beat + 1 };
        const end = resolveMusicCount(p.range.end, tempo.data, "range.end");
        if ("refusal" in end) return end;
        if (end.beat < start.beat) {
            return invalidMusicParam(
                "range.end",
                "a count at or after range.start",
            );
        }
        return { from: start.beat, to: end.beat + 1 };
    }
    const { first_measure, last_measure } = p.measures!;
    const measures = activeMeasures(tempo.data);
    const numbers = measures.map((m) => m.number);
    const span =
        numbers.length > 0
            ? `${Math.min(...numbers)} to ${Math.max(...numbers)}`
            : "none: the show has no counts";
    const first = measures.findIndex((m) => m.number === first_measure);
    if (first < 0)
        return invalidMusicParam(
            "measures.first_measure",
            `a measure number, ${span}`,
        );
    const lastNumber = last_measure ?? first_measure;
    const last = measures.findIndex(
        (m, i) => i >= first && m.number === lastNumber,
    );
    if (last < 0)
        return invalidMusicParam(
            "measures.last_measure",
            `first_measure or a later measure number, ${span}`,
        );
    const endMeasure = measures[last]!;
    return {
        from: measures[first]!.start,
        to: Math.min(
            endMeasure.start + endMeasure.counts,
            tempo.data.durations.length,
        ),
    };
}

async function hiddenSetRefusal(
    conn: DbConnection | DbTransaction,
    from: number,
    to: number,
    hidden: readonly HiddenSet[],
    tooShort: boolean,
): Promise<CommandRefusal> {
    const marchers = [...new Set(hidden.flatMap((h) => h.marchers))].sort(
        (a, b) => a - b,
    );
    const fewerTo = await findFewerSafeEnd(from, to, conn);
    return refuse(
        "edit_refused",
        tooShort
            ? tolgee.t("commands.deleteCounts.refusedHiddenTooShort")
            : tolgee.t("commands.deleteCounts.refusedHidden"),
        {
            ids: marchers,
            idsKind: "m",
            current: {
                hidden_sets: hidden.length,
                can_end_early: !tooShort,
                ...(fewerTo !== null
                    ? { max_safe_counts: fewerTo - from }
                    : {}),
            },
        },
    );
}

async function resolveDeletePlan(
    p: DeleteCountsParams,
    conn: DbConnection | DbTransaction,
    tempo: Tempo,
): Promise<
    | { plan: RemoveCountsPlan; args: DeleteCountsArgs; pages: number[] }
    | { refusal: CommandRefusal }
> {
    const span = resolveDeleteSpan(p, tempo);
    if ("refusal" in span) return span;
    const { from, to } = span;
    if (
        wouldRemoveAnyPage(
            tempo.flags.map((f) => f.range),
            from,
            to,
        )
    ) {
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("tempoMode.errors.wouldRemovePage"),
            ),
        };
    }
    const [moves, hidden] = await Promise.all([
        readMovesIn(conn),
        readHiddenSetsIn(conn, from, to),
    ]);
    if (moves.some((m) => m.start >= from && m.end <= to)) {
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.deleteCounts.refusedEmptyMove"),
            ),
        };
    }
    const plan = planRemoveCounts({
        data: tempo.data,
        from,
        to,
        moves,
        hidden,
    });
    const endEarly = p.end_hidden_moves_early === true;
    if (plan.hidden.length && (!endEarly || plan.tooShort)) {
        return {
            refusal: await hiddenSetRefusal(
                conn,
                from,
                to,
                plan.hidden,
                plan.tooShort,
            ),
        };
    }
    const args = deleteArgsFor(plan, p.drill as CountDrillChoice, endEarly);
    if (!args) {
        return invalidMusicParam(
            "drill",
            '"shift" or "adjust" (keep is only for removing 1 count from a measure with at least 2 counts)',
        );
    }
    return { plan, args, pages: pagesOver(tempo, from, to) };
}

function deleteSummary(
    removed: number,
    endedHiddenEarly: boolean,
    dryRun: boolean,
): string {
    const base = tolgee.t(
        dryRun
            ? "commands.deleteCounts.summaryDryRun"
            : "commands.deleteCounts.summaryDone",
        { count: removed },
    );
    if (!endedHiddenEarly) return base;
    return `${base} ${tolgee.t(
        dryRun
            ? "commands.deleteCounts.endedEarlyDryRun"
            : "commands.deleteCounts.endedEarlyDone",
    )}`;
}

function deleteWarnings(
    plan: RemoveCountsPlan,
    couldNotKeep: number,
): CommandWarning[] {
    const warnings: CommandWarning[] = [];
    if (plan.lostMarks.length > 0) {
        warnings.push({
            code: "rehearsal_marks_removed",
            message: tolgee.t("commands.deleteCounts.warningMarksLost", {
                count: plan.lostMarks.length,
            }),
        });
    }
    if (couldNotKeep > 0) {
        warnings.push({
            code: "moves_could_not_keep",
            message: tolgee.t("commands.countEdits.warningCouldNotKeep", {
                count: couldNotKeep,
            }),
        });
    }
    return warnings;
}

export const deleteCountsCommand: CommandDefinition<DeleteCountsParams> = {
    id: "deleteCounts",
    params: deleteCountsParams,
    writes: true,
    forAgents: {
        name: "delete_counts",
        titleKey: "commands.deleteCounts.title",
        descriptionKey: "commands.deleteCounts.description",
        destructive: true,
        idempotent: false,
    },
    stepLabel: () => tolgee.t("commands.deleteCounts.step"),
    run: async (p, ctx): Promise<CommandResult> => {
        const tempo = await readTempo(ctx.db);
        const planned = await resolveDeletePlan(p, ctx.db, tempo);
        if ("refusal" in planned) return planned.refusal;
        const target = {
            start_beat: planned.plan.from,
            end_beat: planned.plan.to,
        };
        const endedEarly =
            planned.plan.hidden.length > 0 && p.end_hidden_moves_early === true;
        if (ctx.dryRun) {
            const warnings = deleteWarnings(planned.plan, 0);
            return succeed(
                deleteSummary(planned.plan.removed, endedEarly, true),
                {
                    target,
                    changed: { pages: planned.pages },
                    ...(warnings.length ? { warnings } : {}),
                    dryRun: true,
                },
            );
        }
        const written = await writeStep(ctx, "deleteCounts", async (tx) => {
            const now = await readTempo(tx);
            const again = await resolveDeletePlan(p, tx, now);
            if ("refusal" in again) throw new RefusedInWrite(again.refusal);
            try {
                const editResult = await deleteCountsInTransaction(
                    tx,
                    again.args,
                );
                return {
                    plan: again.plan,
                    editResult,
                    pages: again.pages,
                };
            } catch (error) {
                if (error instanceof HiddenSetError) {
                    throw new RefusedInWrite(
                        await hiddenSetRefusal(
                            tx,
                            again.plan.from,
                            again.plan.to,
                            error.hidden,
                            error.hidden.some((h) => h.counts < 2),
                        ),
                    );
                }
                if (
                    error instanceof Error &&
                    (error.message ===
                        tolgee.t("tempoMode.errors.wouldRemovePage") ||
                        error.message ===
                            tolgee.t("tempoMode.errors.cantRemoveLastCount"))
                ) {
                    throw new RefusedInWrite(
                        refuse("edit_refused", error.message),
                    );
                }
                throw error;
            }
        });
        if ("refusal" in written) return written.refusal;
        await invalidateTempoQueries();
        afterCountEdit(written.result.editResult, queryClient);
        const { plan, editResult, pages } = written.result;
        const warnings = deleteWarnings(plan, editResult.couldNotKeep);
        return succeed(
            deleteSummary(
                plan.removed,
                plan.hidden.length > 0 && p.end_hidden_moves_early === true,
                false,
            ),
            {
                target: { start_beat: plan.from, end_beat: plan.to },
                changed: { pages },
                ...(warnings.length ? { warnings } : {}),
            },
        );
    },
};
