import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { queryClient } from "@/global/queryClient";
import { beatKeys } from "@/hooks/queries/useBeats";
import { measureKeys } from "@/hooks/queries/useMeasures";
import { invalidatePageQueries } from "@/hooks/queries/usePages";
import {
    setAudioOffsetInTransaction,
    tempoSettingsKey,
} from "@/tempo/audioOffset";
import { HOLD_MAX_SECONDS, planSetHeldCounts } from "@/tempo/holdPlan";
import { MIN_COUNT_SECONDS } from "@/tempo/tempoMath";
import {
    durationEditChangesAnything,
    moveRehearsalMarkInTransaction,
    setMeasureNumberInTransaction,
    setRehearsalMarkInTransaction,
    writeDurationsInTransaction,
} from "@/tempo/tempoWrites";
import type { TempoData, TempoMeasure } from "@/tempo/useTempoData";
import { readTempo, type Tempo } from "./setTempo";
import { refuse, succeed } from "./runCommand";
import { NothingChanged, RefusedInWrite, writeStep } from "./writeStep";
import type { CommandRefusal, CommandResult, CommandWarning } from "./result";
import type { CommandDefinition } from "./types";

/**
 * Music and timing commands for agents (gap audit T3, T4, T5, T7):
 * - `edit_measure`: add, rename, clear or move rehearsal marks, and renumber a measure (T3/T5);
 * - `set_held_counts`: mark or unmark fermatas (held counts) and set their length in seconds (T4);
 * - `set_audio_offset`: set the music offset in seconds as one undoable step (T7).
 *
 * All measure and count parameters match `get_music`'s outputs (`measure`, `{ measure, count }`).
 */

/** A count in the music: the measure number and 1-based count in it, matching `get_music` */
export const musicCountSchema = z
    .object({
        measure: z
            .number()
            .int()
            .describe("The measure number as get_music returns it."),
        count: z
            .number()
            .int()
            .min(1)
            .describe("1-based count in that measure."),
    })
    .strict();

export type MusicCountRef = z.infer<typeof musicCountSchema>;

/** One refusal helper for invalid music parameters */
export const invalidMusicParam = (
    param: string,
    expected: string,
): { refusal: CommandRefusal } => ({
    refusal: refuse(
        "invalid_params",
        tolgee.t("commands.refusals.invalidParams", { param }),
        { param, expected },
    ),
});

/** Measures starting on a count of the show (the ones `get_music` returns) */
export function activeMeasures(
    data: Pick<TempoData, "measures" | "durations">,
) {
    return data.measures.filter(
        (m) => m.start >= 1 && m.start < data.durations.length,
    );
}

/** Look up a measure by its displayed number, or return an `invalid_params` refusal */
export function resolveMeasure(
    number: number,
    data: Pick<TempoData, "measures" | "durations">,
    param: string,
): { measure: TempoMeasure } | { refusal: CommandRefusal } {
    const measures = activeMeasures(data);
    const measure = measures.find((m) => m.number === number);
    if (!measure) {
        const numbers = measures.map((m) => m.number);
        return invalidMusicParam(
            param,
            numbers.length > 0
                ? `a measure number, ${Math.min(...numbers)} to ${Math.max(...numbers)}`
                : "a measure number: the show has no counts",
        );
    }
    return { measure };
}

/** Resolve `{ measure, count }` to its spec beat ordinal, or return an `invalid_params` refusal */
export function resolveMusicCount(
    ref: MusicCountRef,
    data: Pick<TempoData, "measures" | "durations">,
    paramPrefix: string,
): { beat: number; measure: TempoMeasure } | { refusal: CommandRefusal } {
    const found = resolveMeasure(ref.measure, data, `${paramPrefix}.measure`);
    if ("refusal" in found) return found;
    const { measure } = found;
    if (ref.count < 1 || ref.count > measure.counts) {
        return invalidMusicParam(
            `${paramPrefix}.count`,
            `a count from 1 to ${measure.counts} in measure ${measure.number}`,
        );
    }
    return { beat: measure.start + ref.count - 1, measure };
}

/** Page ids whose counts overlap `[from, to)` */
export function pagesOver(tempo: Tempo, from: number, to: number): number[] {
    return tempo.flags
        .filter((f) => f.range && f.range.start < to && from < f.range.end)
        .map((f) => f.page.id);
}

/** Refresh beat, measure and page queries after a music edit (ADR 0022 §4.6) */
export async function invalidateTempoQueries(): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: beatKeys.all() });
    await queryClient.invalidateQueries({ queryKey: measureKeys.all() });
    await invalidatePageQueries(queryClient);
}

// ---------------------------------------------------------------------------------------------
// T3 & T5: edit_measure

const editMeasureParams = z
    .object({
        measure: z
            .number()
            .int()
            .describe(
                "The measure to edit, by its number as get_music returns it.",
            ),
        rehearsal_mark: z
            .string()
            .trim()
            .min(1)
            .max(40)
            .nullable()
            .optional()
            .describe(
                'Set or rename this measure\'s rehearsal mark (such as "A", "B" or "Closer"), or null to clear it. Omit to leave unchanged.',
            ),
        move_mark_to: z
            .number()
            .int()
            .optional()
            .describe(
                "Move this measure's rehearsal mark to another measure (by its number as get_music returns it), clearing it here. Cannot be combined with rehearsal_mark.",
            ),
        number: z
            .number()
            .int()
            .min(-9999)
            .max(99999)
            .nullable()
            .optional()
            .describe(
                "Renumber measures starting here (for example after a cut), or null to clear a manual number override and count on from the measure before. Omit to leave unchanged.",
            ),
    })
    .strict()
    .refine(
        (p) =>
            p.rehearsal_mark !== undefined ||
            p.move_mark_to !== undefined ||
            p.number !== undefined,
        {
            message: "give rehearsal_mark, move_mark_to or number",
            path: ["rehearsal_mark"],
        },
    )
    .refine(
        (p) =>
            !(p.rehearsal_mark !== undefined && p.move_mark_to !== undefined),
        {
            message: "give rehearsal_mark or move_mark_to, not both",
            path: ["move_mark_to"],
        },
    );

export type EditMeasureParams = z.infer<typeof editMeasureParams>;

interface MeasureEditPlan {
    readonly measure: TempoMeasure;
    readonly targetMeasure?: TempoMeasure;
    readonly markChanged: boolean;
    readonly moveChanged: boolean;
    readonly numberChanged: boolean;
    readonly duplicateMarkOn?: number;
}

function planEditMeasure(
    p: EditMeasureParams,
    tempo: Tempo,
): MeasureEditPlan | { refusal: CommandRefusal } {
    const found = resolveMeasure(p.measure, tempo.data, "measure");
    if ("refusal" in found) return found;
    const { measure } = found;

    let targetMeasure: TempoMeasure | undefined;
    let moveChanged = false;
    if (p.move_mark_to !== undefined) {
        if (!measure.mark || measure.id === null) {
            return {
                refusal: refuse(
                    "edit_refused",
                    tolgee.t("commands.editMeasure.noMarkToMove", {
                        measure: String(p.measure),
                    }),
                    { param: "measure" },
                ),
            };
        }
        const dest = resolveMeasure(p.move_mark_to, tempo.data, "move_mark_to");
        if ("refusal" in dest) return dest;
        targetMeasure = dest.measure;
        moveChanged = targetMeasure.start !== measure.start;
    }

    const markChanged =
        p.rehearsal_mark !== undefined &&
        (p.rehearsal_mark ?? null) !== (measure.mark ?? null);

    const numberChanged =
        p.number !== undefined &&
        (p.number === null
            ? measure.overridden
            : !measure.overridden || measure.number !== p.number);

    const duplicate =
        markChanged && p.rehearsal_mark
            ? tempo.data.measures.find(
                  (o) =>
                      o.mark === p.rehearsal_mark &&
                      o.id !== null &&
                      o.start !== measure.start,
              )
            : undefined;

    return {
        measure,
        targetMeasure,
        markChanged,
        moveChanged,
        numberChanged,
        duplicateMarkOn: duplicate?.number,
    };
}

function measureEditTarget(plan: MeasureEditPlan) {
    const start = plan.targetMeasure
        ? Math.min(plan.measure.start, plan.targetMeasure.start)
        : plan.measure.start;
    const end = plan.targetMeasure
        ? Math.max(
              plan.measure.start + plan.measure.counts,
              plan.targetMeasure.start + plan.targetMeasure.counts,
          )
        : plan.measure.start + plan.measure.counts;
    return { start_beat: start, end_beat: end };
}

function editMeasureSummary(
    p: EditMeasureParams,
    plan: MeasureEditPlan,
    dryRun: boolean,
): string {
    const parts: string[] = [];
    const m = String(p.measure);
    if (p.move_mark_to !== undefined) {
        parts.push(
            tolgee.t(
                dryRun
                    ? "commands.editMeasure.moveDryRun"
                    : "commands.editMeasure.moveDone",
                { from: m, to: String(p.move_mark_to) },
            ),
        );
    } else if (p.rehearsal_mark !== undefined) {
        parts.push(
            tolgee.t(
                p.rehearsal_mark === null
                    ? dryRun
                        ? "commands.editMeasure.clearMarkDryRun"
                        : "commands.editMeasure.clearMarkDone"
                    : dryRun
                      ? "commands.editMeasure.setMarkDryRun"
                      : "commands.editMeasure.setMarkDone",
                { measure: m },
            ),
        );
    }
    if (p.number !== undefined) {
        parts.push(
            tolgee.t(
                p.number === null
                    ? dryRun
                        ? "commands.editMeasure.clearNumberDryRun"
                        : "commands.editMeasure.clearNumberDone"
                    : dryRun
                      ? "commands.editMeasure.setNumberDryRun"
                      : "commands.editMeasure.setNumberDone",
                { measure: m, number: String(p.number ?? plan.measure.number) },
            ),
        );
    }
    return parts.join(" ");
}

function duplicateMarkWarnings(plan: MeasureEditPlan): CommandWarning[] {
    return plan.duplicateMarkOn === undefined
        ? []
        : [
              {
                  code: "duplicate_rehearsal_mark",
                  message: tolgee.t(
                      "commands.editMeasure.warningDuplicateMark",
                      { measure: String(plan.duplicateMarkOn) },
                  ),
              },
          ];
}

export const editMeasureCommand: CommandDefinition<EditMeasureParams> = {
    id: "editMeasure",
    params: editMeasureParams,
    writes: true,
    forAgents: {
        name: "edit_measure",
        titleKey: "commands.editMeasure.title",
        descriptionKey: "commands.editMeasure.description",
        destructive: false,
        idempotent: true,
    },
    stepLabel: () => tolgee.t("commands.editMeasure.step"),
    run: async (p, ctx): Promise<CommandResult> => {
        const tempo = await readTempo(ctx.db);
        const planned = planEditMeasure(p, tempo);
        if ("refusal" in planned) return planned.refusal;
        const target = measureEditTarget(planned);
        const pages = pagesOver(tempo, target.start_beat, target.end_beat);
        const warnings = duplicateMarkWarnings(planned);
        if (ctx.dryRun) {
            return succeed(editMeasureSummary(p, planned, true), {
                target,
                changed: { pages },
                ...(warnings.length ? { warnings } : {}),
                dryRun: true,
            });
        }
        const written = await writeStep(ctx, "editMeasure", async (tx) => {
            const now = await readTempo(tx);
            const again = planEditMeasure(p, now);
            if ("refusal" in again) throw new RefusedInWrite(again.refusal);
            if (
                !again.markChanged &&
                !again.moveChanged &&
                !again.numberChanged
            )
                throw new NothingChanged(null);
            if (again.moveChanged && again.targetMeasure) {
                await moveRehearsalMarkInTransaction(tx, {
                    fromId: again.measure.id!,
                    to: again.targetMeasure,
                    mark: again.measure.mark!,
                });
            }
            if (again.markChanged) {
                await setRehearsalMarkInTransaction(tx, {
                    measure: again.measure,
                    mark: p.rehearsal_mark!,
                });
            }
            if (again.numberChanged) {
                await setMeasureNumberInTransaction(tx, {
                    measure: again.measure,
                    number: p.number!,
                });
            }
            const t = measureEditTarget(again);
            return {
                plan: again,
                target: t,
                pages: pagesOver(now, t.start_beat, t.end_beat),
            };
        });
        if ("refusal" in written) return written.refusal;
        if (!written.committed || !written.result) {
            return succeed(tolgee.t("commands.results.unchanged"), {
                target,
                changed: { pages: [] },
            });
        }
        await invalidateTempoQueries();
        const { plan, target: doneTarget, pages: donePages } = written.result;
        const doneWarnings = duplicateMarkWarnings(plan);
        return succeed(editMeasureSummary(p, plan, false), {
            target: doneTarget,
            changed: { pages: donePages },
            ...(doneWarnings.length ? { warnings: doneWarnings } : {}),
        });
    },
};

// ---------------------------------------------------------------------------------------------
// T4: set_held_counts

const setHeldCountsParams = z
    .object({
        counts: z
            .array(musicCountSchema)
            .min(1)
            .max(100)
            .refine(
                (list) =>
                    new Set(list.map((c) => `${c.measure}:${c.count}`)).size ===
                    list.length,
                { message: "each count once" },
            )
            .describe(
                "Counts to mark or unmark as fermatas (held counts), each as { measure, count } matching get_music.",
            ),
        held: z
            .boolean()
            .describe(
                "True to make these counts held (fermatas) or set their seconds; false to make them ordinary counts again.",
            ),
        seconds: z
            .number()
            .min(MIN_COUNT_SECONDS)
            .max(HOLD_MAX_SECONDS)
            .optional()
            .describe(
                "Optional length in seconds for each held count (0.15 to 600). Only allowed when held is true; omit to keep each count's current length.",
            ),
    })
    .strict()
    .refine((p) => p.held || p.seconds === undefined, {
        message: "seconds can only be set when held is true",
        path: ["seconds"],
    });

export type SetHeldCountsParams = z.infer<typeof setHeldCountsParams>;

function resolveHeldBeats(
    counts: readonly MusicCountRef[],
    tempo: Tempo,
): { beats: number[] } | { refusal: CommandRefusal } {
    const beats: number[] = [];
    for (let i = 0; i < counts.length; i++) {
        const resolved = resolveMusicCount(
            counts[i]!,
            tempo.data,
            `counts.${i}`,
        );
        if ("refusal" in resolved) return resolved;
        beats.push(resolved.beat);
    }
    return { beats };
}

function heldPages(tempo: Tempo, beats: readonly number[]): number[] {
    const ids = new Set<number>();
    for (const b of beats) {
        for (const id of pagesOver(tempo, b, b + 1)) ids.add(id);
    }
    return [...ids];
}

function heldSummary(p: SetHeldCountsParams, dryRun: boolean): string {
    const count = p.counts.length;
    if (!p.held) {
        return tolgee.t(
            dryRun
                ? "commands.setHeldCounts.clearDryRun"
                : "commands.setHeldCounts.clearDone",
            { count },
        );
    }
    if (p.seconds !== undefined) {
        return tolgee.t(
            dryRun
                ? "commands.setHeldCounts.setWithSecondsDryRun"
                : "commands.setHeldCounts.setWithSecondsDone",
            { count, seconds: Number(p.seconds.toFixed(3)) + 0 },
        );
    }
    return tolgee.t(
        dryRun
            ? "commands.setHeldCounts.setDryRun"
            : "commands.setHeldCounts.setDone",
        { count },
    );
}

export const setHeldCountsCommand: CommandDefinition<SetHeldCountsParams> = {
    id: "setHeldCounts",
    params: setHeldCountsParams,
    writes: true,
    forAgents: {
        name: "set_held_counts",
        titleKey: "commands.setHeldCounts.title",
        descriptionKey: "commands.setHeldCounts.description",
        destructive: false,
        idempotent: true,
    },
    stepLabel: () => tolgee.t("commands.setHeldCounts.step"),
    run: async (p, ctx): Promise<CommandResult> => {
        const tempo = await readTempo(ctx.db);
        const resolved = resolveHeldBeats(p.counts, tempo);
        if ("refusal" in resolved) return resolved.refusal;
        const { beats } = resolved;
        const target = {
            start_beat: Math.min(...beats),
            end_beat: Math.max(...beats) + 1,
        };
        const pages = heldPages(tempo, beats);
        if (ctx.dryRun) {
            return succeed(heldSummary(p, true), {
                target,
                changed: { pages },
                dryRun: true,
            });
        }
        const written = await writeStep(ctx, "setHeldCounts", async (tx) => {
            const now = await readTempo(tx);
            const again = resolveHeldBeats(p.counts, now);
            if ("refusal" in again) throw new RefusedInWrite(again.refusal);
            const edit = planSetHeldCounts(
                now.data,
                again.beats,
                p.held,
                p.seconds,
            );
            if (!(await durationEditChangesAnything(edit, tx)))
                throw new NothingChanged(null);
            await writeDurationsInTransaction(tx, edit);
            return {
                target: {
                    start_beat: Math.min(...again.beats),
                    end_beat: Math.max(...again.beats) + 1,
                },
                pages: heldPages(now, again.beats),
            };
        });
        if ("refusal" in written) return written.refusal;
        if (!written.committed || !written.result) {
            return succeed(tolgee.t("commands.results.unchanged"), {
                target,
                changed: { pages: [] },
            });
        }
        await invalidateTempoQueries();
        return succeed(heldSummary(p, false), {
            target: written.result.target,
            changed: { pages: written.result.pages },
        });
    },
};

// ---------------------------------------------------------------------------------------------
// T7: set_audio_offset

const setAudioOffsetParams = z
    .object({
        seconds: z
            .number()
            .finite()
            .min(-3600)
            .max(3600)
            .describe(
                "Seconds after count 1 that the music starts (-3600 to 3600). Positive delays the music; negative skips into the music.",
            ),
    })
    .strict();

export type SetAudioOffsetParams = z.infer<typeof setAudioOffsetParams>;

export const setAudioOffsetCommand: CommandDefinition<SetAudioOffsetParams> = {
    id: "setAudioOffset",
    params: setAudioOffsetParams,
    writes: true,
    forAgents: {
        name: "set_audio_offset",
        titleKey: "commands.setAudioOffset.title",
        descriptionKey: "commands.setAudioOffset.description",
        destructive: false,
        idempotent: true,
    },
    stepLabel: () => tolgee.t("commands.setAudioOffset.step"),
    run: async (p, ctx): Promise<CommandResult> => {
        const seconds = p.seconds + 0;
        const formatted = Number(seconds.toFixed(3)) + 0;
        if (ctx.dryRun) {
            return succeed(
                tolgee.t("commands.setAudioOffset.summaryDryRun", {
                    seconds: formatted,
                }),
                { dryRun: true },
            );
        }
        const written = await writeStep(ctx, "setAudioOffset", async (tx) => {
            const { data } = await readTempo(tx);
            if (Math.abs(data.audioOffset - seconds) < 1e-9)
                throw new NothingChanged(null);
            await setAudioOffsetInTransaction(tx, seconds);
            return null;
        });
        if ("refusal" in written) return written.refusal;
        if (!written.committed) {
            return succeed(tolgee.t("commands.results.unchanged"));
        }
        await queryClient.invalidateQueries({ queryKey: tempoSettingsKey });
        return succeed(
            tolgee.t("commands.setAudioOffset.summary", {
                seconds: formatted,
            }),
        );
    },
};
