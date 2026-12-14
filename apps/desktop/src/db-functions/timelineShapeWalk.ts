/**
 * **Walk round a shape**, the writer (bean council D3, #1208): each member of a placed loop shape
 * goes the same number of spots round it over a move, as an end spot, an exact path and a link
 * (the rows are described in `shapeWalkUpkeep.ts`, which keeps them true after every edit). The
 * palette's "Walk round shape" runs it until the slide gesture (P7) does.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { createResolver, type ExactPath } from "@openmarch/core";
import * as schema from "@om-electron/database/migrations/schema";
import { readTimelineTables } from "@/timeline/timelineRows";
import { isUngrouped } from "@/shapes/placed/placedBox";
import {
    isWalkCount,
    loopSpot,
    loopSpots,
    MAX_WALK_LAPS,
    walkEndSlot,
} from "@/shapes/geometry/loopWalk";
import type { DbConnection, DbTransaction } from "./types";
import { sameBeat } from "./shapeRecipes";
import {
    claimedBy,
    deriveSites,
    dropWalkLanesInTransaction,
    linkData,
    loopOf,
    markInForce,
    marksOf,
    SHAPE_WALK_ROLE,
    startSlot,
    type PositionAt,
    type ShapeWalkLink,
    type WalkEndReason,
    type WalkSite,
    walkLinkOf,
} from "./shapeWalkUpkeep";
import { setExactPathsInTransaction } from "./timelineExactPaths";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
    type TimelineMoveResult,
} from "./timelineMoves";
import { refuse } from "./timelineErrors";
import { clearOwnPageMoves } from "./timelineMoveHelpers";
import {
    removeMarchersFromMoveForRangeInTransaction,
    takeMarchersIntoOwnMoveInTransaction,
} from "./timelineMoveCuts";
import { splitRefusal } from "./timelineSplitMoves";
import { firstLanedRow } from "./timelineLanes";
import { refuseLockedOnPageInTransaction } from "./timelinePointMoves";
import { hasHeldMarksTable, readHeldMarks } from "./timelineHeldArrival";
import { text } from "@/timeline/timelineText";

/** What writing a walk did */
export interface ShapeWalkWritten {
    /** The members now walking round the shape, with their routes */
    readonly walking: readonly { marcherId: number; routeId: number }[];
    /** The members that walk straight to their spot instead, and why */
    readonly straight: readonly {
        marcherId: number;
        reason: WalkEndReason | "notWholeMove" | "refused";
    }[];
}

/**
 * Writes the walks round shape `shapeKey` of `marcherIds` over `[startBeat, endBeat]`, `spots`
 * spots round its loop each, with their links: one exact path per member on its own lane
 * (`setExactPathsInTransaction`, one resolver for them all) and a `recipe` link on its route. The
 * members' end spots are the caller's to write first, dealt from where they stand at `startBeat`
 * (`walkShapeRound`). A member whose walk can't be made walks straight to its spot, as before: no
 * move of its own over the whole window that it starts (one row over exactly `[startBeat,
 * endBeat]`, where its end spot was dealt from, with no other row of its playing over it), its
 * move not starting at or after the shape's mark, not in the shape there, or one the path writer
 * would refuse on the row picked here (a shared spot, follow-the-leader), which the path is
 * written on, never another of its rows in the move.
 */
export async function writeShapeWalksInTransaction({
    tx,
    shapeKey,
    startBeat,
    endBeat,
    spots,
    marcherIds,
}: {
    tx: DbTransaction;
    shapeKey: number;
    startBeat: number;
    endBeat: number;
    spots: number;
    marcherIds: readonly number[];
}): Promise<ShapeWalkWritten> {
    const A = schema.timeline_assignments;
    const T = schema.timeline_transitions;
    const link: ShapeWalkLink = {
        v: 1,
        shapeKey,
        role: SHAPE_WALK_ROLE,
        spots,
    };
    const straight: {
        marcherId: number;
        reason: WalkEndReason | "notWholeMove" | "refused";
    }[] = [];
    const ids = [...new Set(marcherIds)];
    if (ids.length === 0) return { walking: [], straight };
    // Their rows over some of the window: the one it's written on, and any playing over it
    const rows = await tx
        .select({ row: A, transition: T })
        .from(A)
        .innerJoin(T, eq(T.id, A.transition_id))
        .where(
            and(
                inArray(A.marcher_id, ids),
                sql`${A.start_beat} < ${endBeat - 1e-9}`,
                sql`${A.end_beat} > ${startBeat + 1e-9}`,
            ),
        )
        .all();
    const sites: (Pick<WalkSite, "link" | "lane" | "marcherId"> & {
        timelineId: number;
        assignmentId: number;
    })[] = [];
    for (const marcherId of ids) {
        const theirs = rows.filter((r) => r.row.marcher_id === marcherId);
        // A walk is a whole move over the window: the member starts it, from the move's start,
        // where its end spot was dealt from, and ends it at the window's end
        const over = theirs.filter(
            (r) =>
                sameBeat(r.row.start_beat, startBeat) &&
                sameBeat(r.row.end_beat, endBeat) &&
                r.row.start_beat === r.transition.start_beat,
        );
        const mine = over.length === 1 ? over[0] : undefined;
        // and it plays all through it: no row of theirs plays over it (a later start wins, and
        // on the same start the shorter, L-2 and L-3), such as a follow-the-leader line kept
        if (
            !mine ||
            theirs.some(
                (r) =>
                    r !== mine &&
                    (r.row.start_beat > startBeat + 1e-9 ||
                        (sameBeat(r.row.start_beat, startBeat) &&
                            r.row.end_beat <= endBeat + 1e-9)),
            )
        ) {
            straight.push({ marcherId, reason: "notWholeMove" });
            continue;
        }
        sites.push({
            link,
            marcherId,
            timelineId: mine.transition.timeline_id,
            assignmentId: mine.row.id,
            lane: {
                transitionId: mine.transition.id,
                slot: mine.row.slot_index,
                start: mine.transition.start_beat,
                end: mine.transition.end_beat,
                ftl: mine.transition.path_style === "follow_the_leader",
            },
        });
    }
    const derived = await deriveSites(tx, sites);
    const toWrite: { site: (typeof sites)[number]; path: ExactPath }[] = [];
    sites.forEach((site, i) => {
        const d = derived[i]!;
        if ("ended" in d)
            straight.push({ marcherId: site.marcherId!, reason: d.ended });
        else toWrite.push({ site, path: d.path });
    });
    const written = await setExactPathsInTransaction({
        tx,
        // On the row picked here, so the path and its link are on the same lane
        paths: toWrite.map(({ site, path }) => ({
            timelineId: site.timelineId,
            marcherId: site.marcherId!,
            assignmentId: site.assignmentId,
            path,
        })),
        skipRefused: true,
    });
    const walking: { marcherId: number; routeId: number }[] = [];
    const S = schema.timeline_route_sources;
    for (let i = 0; i < toWrite.length; i++) {
        const { site } = toWrite[i]!;
        const w = written[i]!;
        if (!w.written || w.transitionId !== site.lane!.transitionId) {
            straight.push({ marcherId: site.marcherId!, reason: "refused" });
            continue;
        }
        await tx.insert(S).values({
            route_id: w.routeId,
            kind: "recipe",
            source_route_id: null,
            data: linkData(shapeKey, spots),
        });
        walking.push({ marcherId: site.marcherId!, routeId: w.routeId });
    }
    return { walking, straight };
}

/** Where a walk written through `target` starts: the start of its window or page */
export function walkStartOf(target: TimelineEditTarget): number | null {
    switch (target.kind) {
        case "range":
            return target.start;
        case "point":
            return target.box.start;
        case "count":
            return target.window.start;
        default:
            return null;
    }
}

/** What `walkShapeRound` did */
export interface ShapeWalkResult extends ShapeWalkWritten {
    readonly moves: TimelineMoveResult;
}

/**
 * **Walk round shape** (the palette's test hook until the slide gesture, P7): shape `shapeKey`'s
 * members each go `spots` spots round its loop over the edit window `target`, as one undo step.
 * The shape is taken as it stands where the window starts (its mark in force there); each member
 * starts from its spot there and lands on the spot `spots` on, written as a canvas edit to the
 * window's end (`moveMarchersInTarget`, every member set, the ones landing where they stood too),
 * then its walk and link (`writeShapeWalksInTransaction`).
 *
 * Walking again replaces what the members do inside the window: their rows and holds there go
 * first (`clearWalkWindowInTransaction`: an earlier walk's parts, a cut, a count set inside), so
 * each plays one fresh walk over the whole window, dealt from its start.
 *
 * Refused (`E-ARGS`, nothing written): a target that isn't a window, a page or a count; no mark of
 * the shape at or before the window's start; a mark of it inside the window (the shape changes
 * there: a walk goes round a shape as it stands); a shape with no loop; or `spots` 0 or past
 * `MAX_WALK_LAPS` laps.
 */
export async function walkShapeRound({
    db,
    target,
    shapeKey,
    spots,
}: {
    db: DbConnection;
    target: TimelineEditTarget;
    shapeKey: number;
    spots: number;
}): Promise<ShapeWalkResult> {
    const start = walkStartOf(target);
    if (start === null) refuse(text.t("timeline.refusals.walk.noMove"));
    const end =
        target.kind === "range"
            ? target.end
            : target.kind === "point" || target.kind === "count"
              ? target.beat
              : start;
    const marks = (await marksOf(db, [shapeKey])).get(shapeKey) ?? [];
    const mark = markInForce(marks, start);
    if (!mark || isUngrouped(mark))
        refuse(text.t("timeline.refusals.walk.notPlaced"));
    if (marks.some((m) => m.beat > start + 1e-9 && m.beat <= end + 1e-9))
        refuse(text.t("timeline.refusals.walk.changesInside"));
    const loop = loopOf(mark);
    if (!loop) refuse(text.t("timeline.refusals.walk.noLoop"));
    const n = loopSpots(loop);
    if (!isWalkCount(n, spots))
        refuse(
            text.t("timeline.refusals.walk.spots", {
                most: n * MAX_WALK_LAPS,
            }),
        );
    // Each member's start spot, as the upkeep works it out (one resolver, only when carried)
    const carried = !sameBeat(mark.beat, start);
    const resolver = carried
        ? createResolver((await readTimelineTables(db)).snapshot)
        : null;
    const positionAt: PositionAt = (m, beat) =>
        resolver!.positionAt(m, beat) as [number, number];
    const taken = claimedBy(db)(shapeKey);
    const moves: { marcherId: number; x: number; y: number }[] = [];
    for (const member of mark.members) {
        if (carried && (await taken(member.marcherId, mark.beat, start)))
            continue;
        const slot = startSlot(
            mark,
            loop,
            member.marcherId,
            start,
            positionAt,
        )!;
        const at = loopSpot(loop, walkEndSlot(n, slot, spots))!;
        moves.push({ marcherId: member.marcherId, x: at.x, y: at.y });
    }
    let written: ShapeWalkWritten = { walking: [], straight: [] };
    const memberIds = new Set(moves.map((m) => m.marcherId));
    const result = await moveMarchersInTarget({
        db,
        target,
        moves,
        keepUnchanged: true,
        beforeWrite: (tx, moving) =>
            clearWalkWindowInTransaction(tx, {
                start,
                end,
                marcherIds: moving.map((m) => m.marcherId),
                basicBox: target.kind === "point" ? target.box : null,
            }),
        afterWrite: async (tx, beat, ids) => {
            const these = await writeShapeWalksInTransaction({
                tx,
                shapeKey,
                startBeat: start,
                endBeat: beat,
                spots,
                marcherIds: ids.filter((id) => memberIds.has(id)),
            });
            written = {
                walking: [...written.walking, ...these.walking],
                straight: [...written.straight, ...these.straight],
            };
            return these.walking.length > 0;
        },
    });
    return { ...written, moves: result };
}

/**
 * Clears what a walk over `[start, end]` replaces for `marcherIds` (`walkShapeRound`), so the
 * window's move is theirs to write whole, and they start from where they stood:
 *
 * - **Basic's lock first** (`basicBox`, a Basic walk's page): a walker that isn't simple on the
 *   page refuses the walk, as any Basic edit does, before anything goes. Only an earlier walk's
 *   own rows (a walk lane) are the walk's to replace, so they don't lock it.
 * - Each of their rows lying inside the window but not over all of it goes, with any walk on it
 *   (an earlier walk's parts, a move cut in two, a count set inside the page).
 * - A row starting inside the window and running past its end, and an earlier walk's row
 *   running over either edge, loses its part inside: cut at the window's edges with the holds'
 *   remove (`removeMarchersFromMoveForRangeInTransaction`), after taking the walkers into a move
 *   of their own when others share it, so nobody else's move is cut. A part before keeps its walk
 *   as a linked part (or walks straight, when others shared its move: taking the walkers out
 *   can't carry a path); a walk's part after the window walks straight from the new walk's end
 *   (its part before is gone), keeping its end spot. A row with a drawn path of another kind, in
 *   a move others share, is left as it is, and its walker walks straight (`notWholeMove`).
 * - **A follow-the-leader line with others in it is never broken**: the walker keeps its place,
 *   and walks straight (the writer finds its line's row playing over the window, `notWholeMove`).
 * - Their holds starting inside the window go, one running past its end keeping its part after;
 *   and a hold from the window's start or before that ends inside it ends at the start (gone when
 *   that leaves it no counts), as Expert's window trims it.
 *
 * A row over exactly the window stays: the edit sets it in place. Rows before the window, and the
 * moves of everyone else, are left as they are.
 */
export async function clearWalkWindowInTransaction(
    tx: DbTransaction,
    {
        start,
        end,
        marcherIds,
        basicBox = null,
    }: {
        start: number;
        end: number;
        marcherIds: readonly number[];
        basicBox?: { readonly start: number; readonly end: number } | null;
    },
): Promise<void> {
    const ids = [...new Set(marcherIds)];
    if (ids.length === 0 || !(end > start)) return;
    const walkSlots = new Set(
        (await walkLanesOf(tx, ids)).map((w) =>
            slotKey(w.transitionId, w.slot),
        ),
    );
    const isWalkRow = (transitionId: number, slot: number) =>
        walkSlots.has(slotKey(transitionId, slot));
    if (basicBox)
        await refuseLockedOnPageInTransaction(tx, basicBox, ids, (row) =>
            isWalkRow(row.transitionId, row.slotIndex),
        );
    const rows = await windowRows(tx, ids, start, end);
    const inside = rows
        .filter(
            (r) =>
                !r.inLineWithOthers &&
                r.row.start_beat >= start - 1e-9 &&
                r.row.end_beat <= end + 1e-9 &&
                !(
                    sameBeat(r.row.start_beat, start) &&
                    sameBeat(r.row.end_beat, end)
                ),
        )
        .map((r) => r.row);
    if (inside.length > 0) {
        await dropWalkLanesInTransaction(
            tx,
            inside.map((row) => ({
                transitionId: row.transition_id,
                slotIndex: row.slot_index,
            })),
        );
        await clearOwnPageMoves(tx, inside, {
            tidyShared: true,
            dropLeavers: [...new Set(inside.map((row) => row.marcher_id))],
        });
    }
    await cutOutOfWindow(tx, { start, end, ids });
    // A walk's part after the window: its part before is gone, so it walks straight from here
    const after = (await walkLanesOf(tx, ids)).filter(
        (w) => sameBeat(w.start, end) && (w.part?.from ?? 0) > 0,
    );
    await dropWalkLanesInTransaction(
        tx,
        after.map((w) => ({ transitionId: w.transitionId, slotIndex: w.slot })),
    );
    await clearHoldsInWindow(tx, { start, end, ids });
}

const slotKey = (transitionId: number, slot: number) =>
    `${transitionId}:${slot}`;

/** A walker's row the window clear reads */
interface WindowRow {
    readonly row: typeof schema.timeline_assignments.$inferSelect;
    readonly timelineId: number;
    /** In a follow-the-leader transition with marchers other than the walkers */
    readonly inLineWithOthers: boolean;
}

/** `ids`' rows over some of `(start, end)` */
async function windowRows(
    tx: DbTransaction,
    ids: readonly number[],
    start: number,
    end: number,
): Promise<WindowRow[]> {
    const A = schema.timeline_assignments;
    const T = schema.timeline_transitions;
    const found = await tx
        .select({ row: A, timelineId: T.timeline_id, style: T.path_style })
        .from(A)
        .innerJoin(T, eq(T.id, A.transition_id))
        .where(
            and(
                inArray(A.marcher_id, [...ids]),
                sql`${A.start_beat} < ${end - 1e-9}`,
                sql`${A.end_beat} > ${start + 1e-9}`,
            ),
        )
        .orderBy(A.start_beat, A.id)
        .all();
    const lines = [
        ...new Set(
            found
                .filter((f) => f.style === "follow_the_leader")
                .map((f) => f.row.transition_id),
        ),
    ];
    const walkers = new Set(ids);
    const withOthers = new Set(
        lines.length === 0
            ? []
            : (
                  await tx
                      .select({
                          transitionId: A.transition_id,
                          marcherId: A.marcher_id,
                      })
                      .from(A)
                      .where(inArray(A.transition_id, lines))
                      .all()
              )
                  .filter((r) => !walkers.has(r.marcherId))
                  .map((r) => r.transitionId),
    );
    return found.map((f) => ({
        row: f.row,
        timelineId: f.timelineId,
        inLineWithOthers: withOthers.has(f.row.transition_id),
    }));
}

/** The own walk lanes on `ids`' rows, with the row's start and the link's part */
async function walkLanesOf(tx: DbTransaction, ids: readonly number[]) {
    const A = schema.timeline_assignments;
    const L = schema.timeline_lanes;
    const S = schema.timeline_route_sources;
    const rows = await tx
        .select({
            transitionId: L.transition_id,
            slot: L.slot_index,
            start: A.start_beat,
            data: S.data,
        })
        .from(L)
        .innerJoin(
            A,
            and(
                eq(A.transition_id, L.transition_id),
                eq(A.slot_index, L.slot_index),
            ),
        )
        .innerJoin(S, eq(S.route_id, L.route_id))
        .where(
            and(
                inArray(A.marcher_id, [...ids]),
                isNull(L.offset_x),
                eq(S.kind, "recipe"),
                sql`json_extract(${S.data}, '$.role') = ${SHAPE_WALK_ROLE}`,
            ),
        )
        .all();
    return rows.map((r) => ({
        transitionId: r.transitionId,
        slot: r.slot,
        start: r.start,
        part: walkLinkOf(r.data)?.part,
    }));
}

/**
 * `ids`' rows that start inside `[start, end]` and run past its end, and their walk rows over
 * either edge, leave their moves over the part inside, one move at a time (a cut renames the
 * parts). Where others share the move, the walkers are taken into a move of their own first, so
 * only theirs is cut; one that can't be taken apart, has to stay (a follow-the-leader line) or
 * walks a drawn path that isn't a walk's is left as it is, and the writer walks them straight
 * (`notWholeMove`).
 */
async function cutOutOfWindow(
    tx: DbTransaction,
    { start, end, ids }: { start: number; end: number; ids: readonly number[] },
): Promise<void> {
    const A = schema.timeline_assignments;
    const T = schema.timeline_transitions;
    const tried = new Set<string>();
    for (let i = 0; i <= 4 * ids.length; i++) {
        const walkSlots = new Set(
            (await walkLanesOf(tx, ids)).map((w) =>
                slotKey(w.transitionId, w.slot),
            ),
        );
        const across = (await windowRows(tx, ids, start, end)).filter(
            ({ row, inLineWithOthers }) =>
                !inLineWithOthers &&
                !(
                    row.start_beat >= start - 1e-9 && row.end_beat <= end + 1e-9
                ) &&
                (row.start_beat > start + 1e-9 ||
                    walkSlots.has(
                        slotKey(row.transition_id, row.slot_index),
                    )) &&
                !tried.has(`${row.marcher_id}:${row.start_beat}`),
        );
        const first = across[0];
        if (!first) return;
        const span = {
            start: Math.max(first.row.start_beat, start),
            end: Math.min(first.row.end_beat, end),
        };
        let group = across
            .filter(
                (r) =>
                    r.timelineId === first.timelineId &&
                    sameBeat(r.row.start_beat, first.row.start_beat) &&
                    sameBeat(r.row.end_beat, first.row.end_beat),
            )
            .map((r) => r.row.marcher_id);
        for (const r of across)
            if (
                group.includes(r.row.marcher_id) &&
                r.timelineId === first.timelineId
            )
                tried.add(`${r.row.marcher_id}:${r.row.start_beat}`);
        let timelineId = first.timelineId;
        const everyone = await tx
            .selectDistinct({ marcherId: A.marcher_id })
            .from(A)
            .innerJoin(T, eq(T.id, A.transition_id))
            .where(eq(T.timeline_id, timelineId))
            .all();
        if (everyone.some((r) => !group.includes(r.marcherId))) {
            if (await splitRefusal(tx, timelineId, group)) continue;
            // Taking them out can't carry a drawn path. An earlier walk's over the window's edge
            // goes (the rest of that walk walks straight); with any other they stay as they are
            const theirs = (
                await tx
                    .select({ row: A })
                    .from(A)
                    .innerJoin(T, eq(T.id, A.transition_id))
                    .where(
                        and(
                            eq(T.timeline_id, timelineId),
                            inArray(A.marcher_id, group),
                        ),
                    )
                    .all()
            ).map((r) => r.row);
            const crossing = (row: (typeof theirs)[number]) =>
                row.start_beat < end - 1e-9 &&
                row.end_beat > start + 1e-9 &&
                walkSlots.has(slotKey(row.transition_id, row.slot_index));
            if (
                await firstLanedRow(
                    tx,
                    theirs.filter((row) => !crossing(row)),
                )
            )
                continue;
            await dropWalkLanesInTransaction(
                tx,
                theirs.filter(crossing).map((row) => ({
                    transitionId: row.transition_id,
                    slotIndex: row.slot_index,
                })),
            );
            const taken = await takeMarchersIntoOwnMoveInTransaction({
                tx,
                timelineId,
                marcherIds: group,
            });
            if (taken.timelineId === null || taken.taken.length === 0) continue;
            timelineId = taken.timelineId;
            group = taken.taken;
        }
        await removeMarchersFromMoveForRangeInTransaction({
            tx,
            timelineId,
            marcherIds: group,
            range: span,
        });
    }
}

/**
 * `ids`' holds the window replaces: one starting inside it goes (one running past its end keeps
 * its part after), and one from its start or before that ends inside it ends at its start, as
 * Expert's window trims it (`trimHeldMarksUnderRowsInTransaction`)
 */
async function clearHoldsInWindow(
    tx: DbTransaction,
    { start, end, ids }: { start: number; end: number; ids: readonly number[] },
): Promise<void> {
    if (!(await hasHeldMarksTable(tx))) return;
    const H = schema.timeline_held_marks;
    for (const mark of await readHeldMarks(tx, ids)) {
        if (mark.start > start + 1e-9 && mark.start < end - 1e-9) {
            if (mark.end <= end + 1e-9 || !Number.isInteger(end))
                await tx.delete(H).where(eq(H.id, mark.id));
            else
                await tx
                    .update(H)
                    .set({ start_beat: end })
                    .where(eq(H.id, mark.id));
        } else if (
            mark.start <= start + 1e-9 &&
            mark.end > start + 1e-9 &&
            mark.end <= end + 1e-9
        ) {
            if (mark.start >= start - 1e-9 || !Number.isInteger(start))
                await tx.delete(H).where(eq(H.id, mark.id));
            else
                await tx
                    .update(H)
                    .set({ end_beat: start })
                    .where(eq(H.id, mark.id));
        }
    }
}
