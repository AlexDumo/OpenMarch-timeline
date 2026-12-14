import { eq, inArray, sql } from "drizzle-orm";
import { refuseTrailsInMoves } from "./timelineTrails";
import {
    createResolver,
    validateDestination,
    type PathStyle,
} from "@openmarch/core";
import { schema } from "@/global/database/db";
import { readTimelineTables } from "@/timeline/timelineRows";
import {
    autoMoveNumber,
    normalizeMoveName,
} from "@/timeline/timelineViewModel";
import { DEFAULT_BULGE } from "@/timeline/timelinePathDefaults";
import { DbConnection, DbTransaction } from "./types";
import {
    createRangeTimelineInTransaction,
    nextMoveNameInTransaction,
} from "./timelineMoveNames";
import { transactionWithHistory } from "./history";
import { changedPagesAround, type NamedPage } from "./pageDelete";
import { mapDbErrors, refuse } from "./timelineErrors";
import {
    deleteTimelinesInTransaction,
    findTimelineByRange,
    updateTimelinesInTransaction,
    type DatabaseTimeline,
} from "./timelines";
import { createTimelineTransitionsInTransaction } from "./timelineTransitions";
import {
    refuseMoveRoutesForPath,
    ridersAsPathsInTransaction,
} from "./timelineRoutes";
import { ensureCountsInTransaction } from "./endlessCounts";
import { marcherLabels, readMoveWords } from "./timelineMoveNames";
import { text } from "@/timeline/timelineText";
import { SHOW_START_BEAT } from "@/timeline/timeMap";
import { beatWhere } from "@/timeline/timelineRangeWords";
import { createTimelineAssignmentsInTransaction } from "./timelineAssignments";
import {
    deriveLayersInTransaction,
    liftToTemporaryLayersInTransaction,
    placeholderLayer,
} from "./timelineLayers";
import {
    updateTimelineTransitionsInTransaction,
    type ModifiedTimelineTransitionArgs,
} from "./timelineTransitionsInTransaction";

/**
 * The timeline's commands (docs/timeline/phases/08-authoring-ui.md P8.9, ui.md's mapping table):
 * moving a clip moves its whole spec timeline, and Create Track makes a timeline with one
 * transition and its assignments. Both are one undoable edit, decided before the first write, so
 * a refusal writes nothing. A move (a clip's timeline) can be deleted and renamed (ui.md UI-14).
 */

/** The largest beat a row may hold (spec I-N2). */
const MAX_BEAT = 2147483647;

const isBeat = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_BEAT;

// ---------------------------------------------------------------------------
// Moving a whole timeline
// ---------------------------------------------------------------------------

export interface ShiftTimelineResult {
    timelineId: number;
    delta: number;
    /** The timeline's range after the shift */
    startBeat: number;
    endBeat: number;
}

/**
 * Moves a spec timeline and every transition and assignment in it by `delta` beats (ui.md: a clip
 * move moves its whole timeline). Shapes, destinations and homes don't move, so every position
 * moves in time only: the resolver at `b + delta` answers what it answered at `b`.
 *
 * Refused before anything is written:
 *
 * - `E-ARGS`: a missing timeline, a delta that isn't a whole number, or one that would take the
 *   timeline before beat 0 or past the largest beat.
 *
 * The moved rows go to temporary layers first, and every moved marcher's layers are worked out from
 * the rule at the end (spec §6.2 L-6), so a move may land over another one of the same marcher;
 * `E-ARGS` then refuses a row landing on the exact counts of one of the same kind (L-4).
 *
 * The statements are ordered so that every intermediate state passes the row triggers (U-3), so
 * undo, which replays them in reverse, lands only on valid states too. For a shift right
 * (`delta > 0`):
 *
 * 1. the timeline grows to the union of its old and new ranges, `[s, e + delta)`;
 * 2. every transition grows the same way, `[ts, te + delta)` (inside the grown timeline, and still
 *    containing its assignments);
 * 3. each assignment moves by `delta`, latest start first, so a marcher's row never lands on one
 *    of its own rows that hasn't moved yet (I-A3); each new range is inside its grown transition;
 * 4. every transition shrinks to `[ts + delta, te + delta)`, which now contains its assignments;
 * 5. the timeline shrinks to `[s + delta, e + delta)`.
 *
 * A shift left mirrors it: the start edges grow first, assignments move earliest start first, then
 * the end edges shrink. `delta` 0 writes nothing; don't make it the only write of an edit
 * (`shiftTimeline` skips it).
 */
// eslint-disable-next-line max-lines-per-function
export const shiftTimelineInTransaction = async ({
    tx,
    timelineId,
    delta,
}: {
    tx: DbTransaction;
    timelineId: number;
    delta: number;
}): Promise<ShiftTimelineResult> => {
    if (!Number.isInteger(delta))
        refuse(`a timeline moves by whole beats, not ${delta}`);
    const timelines = schema.timelines;
    const transitions = schema.timeline_transitions;
    const assignments = schema.timeline_assignments;

    const timeline = await tx
        .select()
        .from(timelines)
        .where(eq(timelines.id, timelineId))
        .get();
    if (!timeline) refuse(`timeline ${timelineId} does not exist`);
    const s = timeline.start_beat;
    const e = timeline.end_beat;
    const result = {
        timelineId,
        delta,
        startBeat: s + delta,
        endBeat: e + delta,
    };
    if (delta === 0) return { ...result, startBeat: s, endBeat: e };
    if (s + delta < 0)
        refuse(
            text.t("timeline.refusals.moveTimeline.tooEarly", {
                start: s,
                count: -delta,
            }),
        );
    // Beat 1 is show time 0, as beat 0 is: a move ending there has no counts (fork #1764)
    if (e + delta <= SHOW_START_BEAT)
        refuse(
            text.t("timeline.refusals.moveTimeline.tooEarly", {
                start: s,
                count: -delta,
            }),
        );
    if (e + delta > MAX_BEAT)
        refuse(
            text.t("timeline.refusals.moveTimeline.tooLate", {
                max: MAX_BEAT,
            }),
        );
    // Past the show's end, the counts it lands on are stored first (endless counts)
    await ensureCountsInTransaction({ tx, through: e + delta });

    // The rows that move
    const transitionIds = (
        await tx
            .select({ id: transitions.id })
            .from(transitions)
            .where(eq(transitions.timeline_id, timelineId))
            .all()
    ).map((t) => t.id);
    const moved =
        transitionIds.length === 0
            ? []
            : await tx
                  .select()
                  .from(assignments)
                  .where(inArray(assignments.transition_id, transitionIds))
                  .all();

    // Spec §6.2 L-6: the moved rows go to temporary layers first, so they can pass over any other
    // row of their marchers; their real layers are worked out right after (a clip move no longer
    // fails with E-A3, ADR 0012 amendment 2026-10-16)
    await liftToTemporaryLayersInTransaction(
        tx,
        moved.map((a) => a.id),
    );

    const setTimelineRange = (start: number, end: number) =>
        tx
            .update(timelines)
            .set({ start_beat: start, end_beat: end })
            .where(eq(timelines.id, timelineId));
    const right = delta > 0;

    await mapDbErrors(async () => {
        // 1, 2. Grow the timeline, then its transitions, to the union
        if (right) {
            await setTimelineRange(s, e + delta);
            await tx
                .update(transitions)
                .set({ end_beat: sql`${transitions.end_beat} + ${delta}` })
                .where(eq(transitions.timeline_id, timelineId));
        } else {
            await setTimelineRange(s + delta, e);
            await tx
                .update(transitions)
                .set({ start_beat: sql`${transitions.start_beat} + ${delta}` })
                .where(eq(transitions.timeline_id, timelineId));
        }

        // 3. Move each assignment, the ones furthest in the direction of travel first
        const ordered = [...moved].sort((a, b) =>
            right
                ? b.start_beat - a.start_beat || b.id - a.id
                : a.start_beat - b.start_beat || a.id - b.id,
        );
        for (const a of ordered)
            await tx
                .update(assignments)
                .set({
                    start_beat: a.start_beat + delta,
                    end_beat: a.end_beat + delta,
                    // Dragged whole, a part of a cut move ranks over its own counts again (ADR
                    // 0012 §8.2)
                    rank_start_beat: null,
                    rank_end_beat: null,
                })
                .where(eq(assignments.id, a.id));

        // 4, 5. Shrink the transitions, then the timeline, to the target
        if (right)
            await tx
                .update(transitions)
                .set({ start_beat: sql`${transitions.start_beat} + ${delta}` })
                .where(eq(transitions.timeline_id, timelineId));
        else
            await tx
                .update(transitions)
                .set({ end_beat: sql`${transitions.end_beat} + ${delta}` })
                .where(eq(transitions.timeline_id, timelineId));
        await setTimelineRange(s + delta, e + delta);
    });
    await deriveLayersInTransaction(tx, [
        ...new Set(moved.map((a) => a.marcher_id)),
    ]);
    return result;
};

/**
 * `shiftTimelineInTransaction` as one undoable edit. A zero delta (a clip dropped where it
 * started) opens no edit and returns `null`.
 */
export const shiftTimeline = async ({
    db,
    timelineId,
    delta,
}: {
    db: DbConnection;
    timelineId: number;
    delta: number;
}): Promise<ShiftTimelineResult | null> => {
    if (delta === 0) return null;
    return await transactionWithHistory(db, "shiftTimeline", (tx) =>
        shiftTimelineInTransaction({ tx, timelineId, delta }),
    );
};

// ---------------------------------------------------------------------------
// Create Track
// ---------------------------------------------------------------------------

/** What a new track moves: one marcher. */
export type CreateTrackTarget = { kind: "marcher"; marcherId: number };

export interface CreateTrackResult {
    timelineId: number;
    transitionId: number;
    assignmentIds: number[];
    /** The layer the assignments got, worked out from the rule (spec §6.2) */
    layer: number;
}

const requireMarchers = async (
    tx: DbTransaction,
    marcherIds: readonly number[],
) => {
    const found = await tx
        .select({ id: schema.marchers.id })
        .from(schema.marchers)
        .where(inArray(schema.marchers.id, [...marcherIds]))
        .all();
    const ids = new Set(found.map((m) => m.id));
    const missing = marcherIds.find((id) => !ids.has(id));
    if (missing !== undefined) refuse(`marcher ${missing} does not exist`);
};

/**
 * Create Track (ui.md's mapping table): one edit that creates a timeline over `[startBeat,
 * endBeat)` with one `direct` transition over the same range, and its assignment. When a stored
 * timeline already has that range, the transition goes into it instead (C-12; a page's own move
 * first, `findTimelineByRange`).
 *
 * The transition has one slot, whose destination is the marcher's position at `startBeat` (read
 * from a resolver over the rows this edit sees), so the marcher doesn't jump at the range start: it
 * holds still there until the destination is edited. That still changes the show when the track
 * wins over a move in progress: the marcher stops for the range, and since progress is measured
 * against that move's own end (D-7), it resumes afterwards with a catch-up, a visible change of
 * speed.
 *
 * **The layer** is worked out from the rule (spec §6.2, ADR 0012 §8.2): the assignment is written
 * on a free layer above the marcher's rows over the range, and the edit's end sets the real one.
 *
 * Refused before anything is written: a range that isn't whole beats inside `[0, 2³¹ − 1]` with
 * positive length, or a missing marcher (`E-ARGS`).
 */
export const createTrackInTransaction = async ({
    tx,
    target,
    startBeat,
    endBeat,
}: {
    tx: DbTransaction;
    target: CreateTrackTarget;
    startBeat: number;
    endBeat: number;
}): Promise<CreateTrackResult> => {
    if (!isBeat(startBeat) || !isBeat(endBeat) || endBeat <= startBeat)
        refuse(
            `a track needs a range of whole beats with its end after its start, not [${startBeat}, ${endBeat})`,
        );

    const marcherIds = [target.marcherId];
    await requireMarchers(tx, marcherIds);
    // Past the show's end, the counts it lands on are stored first (endless counts)
    await ensureCountsInTransaction({ tx, through: endBeat });

    const slotOf: ReadonlyMap<number, number> = new Map([
        [target.marcherId, 0],
    ]);
    const { snapshot } = await readTimelineTables(tx);
    const [x, y] = createResolver(snapshot).positionAt(
        target.marcherId,
        startBeat,
    );
    if (!validateDestination([x, y]).ok) {
        const { boxes } = await readMoveWords(tx);
        const at = beatWhere(startBeat, boxes);
        const marcher = (await marcherLabels(tx, [target.marcherId])).get(
            target.marcherId,
        )!;
        refuse(
            at
                ? text.t("timeline.refusals.members.offField", {
                      marcher,
                      at,
                  })
                : text.t("timeline.refusals.members.offFieldNoWhere", {
                      marcher,
                  }),
        );
    }
    const destination = {
        kind: "individual" as const,
        points: [[x, y]] as [number, number][],
    };
    const layer = await placeholderLayer(tx, marcherIds, startBeat, endBeat);

    // One timeline per range (C-12): a stored timeline over the range (a converted page's, say)
    // takes the new transition alongside its others (C-11)
    const timeline =
        (await findTimelineByRange(tx, { start: startBeat, end: endBeat })) ??
        (await createRangeTimelineInTransaction(tx, { startBeat, endBeat }));
    const [transition] = await createTimelineTransitionsInTransaction({
        tx,
        newTransitions: [
            {
                timelineId: timeline!.id,
                startBeat,
                endBeat,
                slotCount: marcherIds.length,
                destination,
            },
        ],
    });
    const created = await createTimelineAssignmentsInTransaction({
        tx,
        newAssignments: marcherIds.map((marcherId) => ({
            marcherId,
            transitionId: transition!.id,
            slotIndex: slotOf.get(marcherId)!,
            startBeat,
            endBeat,
            layer,
        })),
    });
    await deriveLayersInTransaction(tx, marcherIds);
    const [assignment] = await tx
        .select({ layer: schema.timeline_assignments.layer })
        .from(schema.timeline_assignments)
        .where(eq(schema.timeline_assignments.id, created[0]!.id))
        .all();
    return {
        timelineId: timeline!.id,
        transitionId: transition!.id,
        assignmentIds: created.map((a) => a.id),
        layer: assignment!.layer,
    };
};

/** `createTrackInTransaction` as one undoable edit. */
export const createTrack = async ({
    db,
    target,
    startBeat,
    endBeat,
}: {
    db: DbConnection;
    target: CreateTrackTarget;
    startBeat: number;
    endBeat: number;
}): Promise<CreateTrackResult> =>
    await transactionWithHistory(db, "createTrack", (tx) =>
        createTrackInTransaction({ tx, target, startBeat, endBeat }),
    );

// ---------------------------------------------------------------------------
// Deleting and renaming a move (ui.md UI-14)
// ---------------------------------------------------------------------------

/** Thrown inside an edit that finds nothing to write, to leave without an (empty, refused) edit */
class NoEdit extends Error {}

/**
 * `transactionWithHistory` for an edit that decides from the stored state whether it writes
 * anything: `func` reads under the write lock, so it sees every committed edit and none can come
 * between its read and its write, and returns `NO_EDIT` to write nothing. That rolls the edit back
 * before it is recorded (an edit that writes nothing is refused) and returns `null`; no history
 * step, no change notice.
 */
const NO_EDIT = Symbol("no edit");
const transactionWithHistoryUnlessUnchanged = async <T>(
    db: DbConnection,
    funcName: string,
    func: (tx: DbTransaction) => Promise<T | typeof NO_EDIT>,
): Promise<T | null> => {
    try {
        return await transactionWithHistory(db, funcName, async (tx) => {
            const result = await func(tx);
            if (result === NO_EDIT) throw new NoEdit(funcName);
            return result;
        });
    } catch (error: unknown) {
        if (error instanceof NoEdit) return null;
        throw error;
    }
};

/**
 * Deletes a move (UI-14): the timeline, its transitions and their assignments, as one undoable
 * edit (`deleteTimelinesInTransaction`, child first). Moves it passed through are stored
 * underneath it (UI-10) and come back. Refused (E-ARGS) for a timeline that doesn't exist.
 */
export const deleteTimeline = async ({
    db,
    timelineId,
}: {
    db: DbConnection;
    timelineId: number;
}): Promise<DatabaseTimeline> =>
    await transactionWithHistory(db, "deleteTimeline", async (tx) => {
        const [deleted] = await deleteTimelinesInTransaction({
            tx,
            timelineIds: new Set([timelineId]),
        });
        if (!deleted) refuse(`timeline ${timelineId} does not exist`);
        return deleted;
    });

/**
 * `deleteTimeline`, also saying which pages now look different (UI-14 with defined coordinates):
 * marchers that held after the move fall back to where they were before it, so later pages can
 * change too. Each page's own flag is compared before and after (`changedPagesAround`).
 */
export const deleteTimelineAndCompare = async ({
    db,
    timelineId,
}: {
    db: DbConnection;
    timelineId: number;
}): Promise<{ deleted: DatabaseTimeline; changedPages: NamedPage[] }> =>
    await transactionWithHistory(db, "deleteTimeline", async (tx) => {
        const { value: deleted, changedPages } = await changedPagesAround(
            tx,
            async () =>
                (
                    await deleteTimelinesInTransaction({
                        tx,
                        timelineIds: new Set([timelineId]),
                    })
                )[0],
        );
        if (!deleted) refuse(`timeline ${timelineId} does not exist`);
        return { deleted, changedPages };
    });

/**
 * Renames a move (UI-14) as one undoable edit; `normalizeMoveName` decides what is stored. A move
 * always has a name since the round-2 review, so its label never shifts: clearing an automatic
 * "Move N" keeps it, and clearing a typed name gives the move the next number
 * (`nextMoveNameInTransaction`), as a new move would get. The stored name is read inside the edit,
 * under the write lock; when it already equals the new one, the edit is rolled back before it is
 * recorded (`transactionWithHistoryUnlessUnchanged`) and it returns `null`: no history step, no
 * change notice, and so a rename sent twice is one edit. Clearing an automatic "Move N" is the
 * same. A timeline that no longer exists (a name field left open while its move was deleted) has
 * nothing to rename: `null` too, not an error.
 */
export const renameTimeline = async ({
    db,
    timelineId,
    name,
}: {
    db: DbConnection;
    timelineId: number;
    name: string | null;
}): Promise<DatabaseTimeline | null> => {
    const next = normalizeMoveName(name);
    return await transactionWithHistoryUnlessUnchanged(
        db,
        "renameTimeline",
        async (tx) => {
            // Read in the edit, so a rename sent twice (or after an undo) compares with what is
            // stored now
            const stored = await tx
                .select({ name: schema.timelines.name })
                .from(schema.timelines)
                .where(eq(schema.timelines.id, timelineId))
                .get();
            if (!stored || stored.name === next) return NO_EDIT;
            if (next === null && autoMoveNumber(stored.name) !== null)
                return NO_EDIT;
            const [renamed] = await updateTimelinesInTransaction({
                tx,
                modifiedTimelines: [
                    {
                        id: timelineId,
                        name: next ?? (await nextMoveNameInTransaction(tx)),
                    },
                ],
            });
            return renamed!;
        },
    );
};

/** The path styles a whole move can take (UI-14): follow the leader needs a shape, which a move's
 * one-slot transitions don't have. */
export type MovePathStyle = Extract<PathStyle, "direct" | "arc">;

/** A move's path as its Move card shows it (UI-14). */
export interface MovePath {
    /** Every transition's style, `"mixed"` when they differ, `null` with no transitions */
    readonly style: PathStyle | "mixed" | null;
    /** The arcs' bulge when every transition is an arc with the same bulge, else `null` */
    readonly bulge: number | null;
    readonly transitions: number;
}

const bulgeOf = (params: string | null): number | null => {
    if (params === null) return null;
    const parsed = JSON.parse(params) as { bulge?: unknown } | null;
    return typeof parsed?.bulge === "number" ? parsed.bulge : null;
};

/** The transitions of a move, with their style and bulge. */
const moveTransitions = async (
    db: DbConnection | DbTransaction,
    timelineId: number,
) =>
    (
        await db
            .select({
                id: schema.timeline_transitions.id,
                style: schema.timeline_transitions.path_style,
                params: schema.timeline_transitions.path_params,
            })
            .from(schema.timeline_transitions)
            .where(eq(schema.timeline_transitions.timeline_id, timelineId))
            .all()
    ).map((t) => ({
        id: t.id,
        style: t.style as PathStyle,
        bulge: bulgeOf(t.params),
    }));

/** What a move's member transitions' paths are, for the Move card (UI-14). */
export const readMovePath = async (
    db: DbConnection | DbTransaction,
    timelineId: number,
): Promise<MovePath> => {
    const rows = await moveTransitions(db, timelineId);
    if (rows.length === 0) return { style: null, bulge: null, transitions: 0 };
    const style = rows.every((r) => r.style === rows[0]!.style)
        ? rows[0]!.style
        : "mixed";
    const bulge =
        style === "arc" && rows.every((r) => r.bulge === rows[0]!.bulge)
            ? rows[0]!.bulge
            : null;
    return { style, bulge, transitions: rows.length };
};

/**
 * Gives every transition of a move the same path (UI-14's Move card): `direct`, or `arc` with
 * `bulge`, as one undoable edit. A move is one one-slot transition per marcher (UI-9), so this is
 * how the move as a whole bends. The paths are read inside the edit, under the write lock.
 * Transitions that already have that path are left alone; when all of them do, the edit is rolled
 * back before it is recorded (`transactionWithHistoryUnlessUnchanged`) and it returns `null`: no
 * history step, no change notice. Otherwise it returns how many changed. The
 * bulge is validated by the write (|bulge| at most 0.5, spec §5.2).
 */
export const setMovePath = async ({
    db,
    timelineId,
    style,
    bulge = DEFAULT_BULGE,
}: {
    db: DbConnection;
    timelineId: number;
    style: MovePathStyle;
    bulge?: number;
}): Promise<number | null> => {
    return await transactionWithHistoryUnlessUnchanged(
        db,
        "setMovePath",
        async (tx) => {
            // AP-R2: a drawn path goes only by Remove path
            await refuseMoveRoutesForPath(tx, timelineId);
            // AP-T5: a trail goes only by Remove trail
            await refuseTrailsInMoves(tx, [timelineId], "removeTrailFirst");
            // A turning shape's riders walk the style chosen, as paths drawn in their place
            const riders = await ridersAsPathsInTransaction(
                tx,
                timelineId,
                style === "arc" ? bulge : null,
            );
            // Read in the edit: what changes is judged on the committed paths
            const rows = await moveTransitions(tx, timelineId);
            const changed: ModifiedTimelineTransitionArgs[] = rows
                .filter((r) =>
                    style === "arc"
                        ? r.style !== "arc" || r.bulge !== bulge
                        : r.style !== "direct",
                )
                .map((r) => ({
                    id: r.id,
                    pathStyle: style,
                    pathParams: style === "arc" ? { bulge } : null,
                }));
            if (changed.length === 0) return riders > 0 ? riders : NO_EDIT;
            await updateTimelineTransitionsInTransaction({
                tx,
                modifiedTransitions: changed,
            });
            return Math.max(changed.length, riders);
        },
    );
};
