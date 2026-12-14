/**
 * Exact paths, ADR 0018 step 3 (spec Appendix M): one marcher's walk during one move, stored as
 * fixed shapes plus timing keys in ticks (480 a beat), in field units with y down like every other
 * resolver coordinate. It is a route with an `exact_path` (migration 0029), walked through the
 * marcher's own lane; the route's `geometry` holds only its ends, so a reader that doesn't know
 * exact paths sees a plain own path. The resolver walks it (EP-R) with its ends on the move's start
 * and end spots (EP-F), so the stored keys never change when a spot moves.
 *
 * What keeps the file sound around it, elsewhere:
 * - a point edit, Corner/Smooth, Re-fit or any other rewrite of the drawn geometry is refused
 *   (`writeRouteGeometryInTransaction`); drawing the marcher's path again replaces it with a drawn
 *   one (`drawRouteInTransaction`, `redrawPathInTransaction`);
 * - Remove path and a deleted move take it with its lane, as any route;
 * - Split at the playhead cuts it in two by EP-T (`planRouteCut`);
 * - a range edit retimes its keys to the move's new length (`retimeExactPathsInTransaction`).
 *
 * There is no editing UI yet (#1166 bakes and edits, #1165 imports); this is the one writer, for one
 * marcher or a batch (the walk round a shape, `timelineShapeWalk.ts`).
 */
import { and, asc, eq, sql } from "drizzle-orm";
import {
    checkExactPath,
    createResolver,
    TICKS_PER_BEAT,
    validateRouteGeometry,
    type ExactPath,
    type Resolver,
    type RouteFrame,
    type RouteGeometry,
} from "@openmarch/core";
import { schema } from "@/global/database/db";
import { readTimelineTables } from "@/timeline/timelineRows";
import type { DbConnection, DbTransaction } from "./types";
import { transactionWithHistory } from "./history";
import {
    assertValid,
    mapDbErrors,
    refuse,
    TimelineWriteError,
} from "./timelineErrors";
import {
    deleteRecipeLinksInTransaction,
    laneOn,
    markExactPathModelInTransaction,
    markLaneModelInTransaction,
    sweepOrphanRoutesInTransaction,
} from "./timelineLanes";
import { marcherName, refuseSharedSpot, routeRefusal } from "./timelineRoutes";
import { arrivalRowSql } from "./timelineHeldArrival";
import {
    exactRouteGeometry,
    writeExactPathInTransaction,
} from "./timelineRouteGeometry";

/** What `setExactPathInTransaction` wrote. */
export interface SetExactPathResult {
    routeId: number;
    transitionId: number;
    slot: number;
}

/**
 * Refuses (`E-ARGS`) a path that breaks a rule of spec M.2 (EP-1 to EP-6), naming the rule, or
 * whose last key isn't `ticks` (EP-5: the move's length in ticks).
 */
export function refuseBadExactPath(path: ExactPath, ticks: number): void {
    const problems = checkExactPath(path);
    if (problems.length > 0)
        refuse(
            `exact path breaks ${problems[0]!.rule}: ${problems[0]!.message}`,
        );
    const last = path.keys[path.keys.length - 1]!.tick;
    if (last !== ticks)
        refuse(
            `exact path is ${last} ticks long but its move is ${ticks} (EP-5)`,
        );
}

/** One marcher's exact path for `setExactPathsInTransaction`: its walk in move `timelineId`. */
export interface ExactPathWrite {
    timelineId: number;
    marcherId: number;
    path: ExactPath;
    /**
     * The marcher's row in the move to write it on (its `timeline_assignments` id), when the
     * caller has picked it; by default its first row in the move
     */
    assignmentId?: number;
    /**
     * R-21: the frame the path is walked in (a walk round a shape carried onto the designer's
     * mark where it ends, P8); absent for none
     */
    frame?: RouteFrame;
}

/** What `setExactPathsInTransaction` did with each path, in the order given. */
export type ExactPathWritten =
    | ({ written: true } & SetExactPathResult)
    /** Only with `skipRefused`: the reason the path wasn't written */
    | { written: false; refusal: TimelineWriteError };

/**
 * Stores `path` as marcher `marcherId`'s walk in move `timelineId` (ADR 0018 step 3), on its own
 * lane. The path's keys count ticks from the move's start and its last key is the move's length
 * (EP-5); its ends needn't be on the marcher's spots, which it follows when it plays (EP-F).
 *
 * - No lane on the slot: a new route with the path, and an own lane to it.
 * - An own lane: its route takes the path, keeping its id (a drawn path is replaced).
 * - A group path's lane: a new route with the path, and the lane re-pointed at it with no offset
 *   and no Adjust; the group path stays with the others ("an exact path belongs to one marcher").
 *
 * A path written this way is the marcher's own: it ends any walk round a shape (`recipe` link,
 * `timelineShapeWalk.ts`) that the route held, as drawing a path does.
 *
 * The file is written as version 19 (and 11, the lane model, if it wasn't). Refused (`E-ARGS`,
 * nothing written), as drawing a path is: a marcher not in the move, one following the leader,
 * one taken over at the move's start, one whose spot another marcher also walks; and a path that
 * breaks a rule.
 */
export async function setExactPathInTransaction({
    tx,
    timelineId,
    marcherId,
    path,
}: {
    tx: DbTransaction;
    timelineId: number;
    marcherId: number;
    path: ExactPath;
}): Promise<SetExactPathResult> {
    const [done] = await setExactPathsInTransaction({
        tx,
        paths: [{ timelineId, marcherId, path }],
    });
    if (!done?.written)
        throw new Error("setExactPathsInTransaction lost a path");
    return {
        routeId: done.routeId,
        transitionId: done.transitionId,
        slot: done.slot,
    };
}

/**
 * `setExactPathInTransaction` for many marchers at once (the walk round a shape writes one per
 * member): the show is read and its resolver built once for the batch, not once per path. Each
 * path is checked and written as the single writer does, in order.
 *
 * With `skipRefused`, a marcher the single writer would refuse (not in the move, following the
 * leader, taken over at the start, sharing its spot) is skipped with the reason instead, and the
 * rest are written; a path that breaks a rule is still refused.
 */
// One procedure, read then written in order, as drawRouteInTransaction
// eslint-disable-next-line max-lines-per-function
export async function setExactPathsInTransaction({
    tx,
    paths,
    skipRefused = false,
}: {
    tx: DbTransaction;
    paths: readonly ExactPathWrite[];
    skipRefused?: boolean;
}): Promise<ExactPathWritten[]> {
    const T = schema.timeline_transitions;
    const A = schema.timeline_assignments;
    const R = schema.timeline_routes;
    const L = schema.timeline_lanes;
    let resolver: Resolver | undefined;
    let marked = false;
    const out: ExactPathWritten[] = [];
    for (const { timelineId, marcherId, path, assignmentId, frame } of paths) {
        let found: {
            row: typeof A.$inferSelect;
            transition: typeof T.$inferSelect;
        };
        try {
            const first = await tx
                .select({ row: A, transition: T })
                .from(A)
                .innerJoin(T, eq(A.transition_id, T.id))
                .where(
                    and(
                        eq(T.timeline_id, timelineId),
                        eq(A.marcher_id, marcherId),
                        ...(assignmentId === undefined
                            ? []
                            : [eq(A.id, assignmentId)]),
                    ),
                )
                .orderBy(asc(A.start_beat), asc(A.id))
                .get();
            if (!first)
                refuse(
                    routeRefusal.notInMove(await marcherName(tx, marcherId)),
                );
            found = first;
            const { row, transition } = found;
            if (transition.path_style === "follow_the_leader")
                refuse(
                    routeRefusal.followsTheLeader(
                        await marcherName(tx, marcherId),
                    ),
                );
            await refuseSharedSpot(tx, transition, row.slot_index, marcherId);
            resolver ??= createResolver(
                (await readTimelineTables(tx)).snapshot,
            );
            const founding = resolver
                .spanInfos(marcherId)
                .some(
                    (s) =>
                        s.assignmentId === row.id &&
                        s.start === transition.start_beat &&
                        s.kind === "founding",
                );
            if (!founding)
                refuse(
                    routeRefusal.takenOverAtStart(
                        await marcherName(tx, marcherId),
                    ),
                );
        } catch (e) {
            if (skipRefused && e instanceof TimelineWriteError) {
                out.push({ written: false, refusal: e });
                continue;
            }
            throw e;
        }
        const { row, transition } = found;
        refuseBadExactPath(
            path,
            (transition.end_beat - transition.start_beat) * TICKS_PER_BEAT,
        );
        const geometry: RouteGeometry = frame
            ? { ...exactRouteGeometry(path), frame }
            : exactRouteGeometry(path);
        assertValid(validateRouteGeometry(geometry), "route");
        const stored = {
            geometry: JSON.stringify(geometry),
            exact_path: JSON.stringify(path),
        };

        const lane = await laneOn(tx, transition.id, row.slot_index);
        const result = (routeId: number): ExactPathWritten => ({
            written: true,
            routeId,
            transitionId: transition.id,
            slot: row.slot_index,
        });
        out.push(
            await mapDbErrors(async () => {
                if (!marked) {
                    await markLaneModelInTransaction(tx);
                    await markExactPathModelInTransaction(tx);
                    marked = true;
                }
                if (lane && lane.offset_x === null) {
                    // The marcher's own path now: no shape's walk any more
                    await deleteRecipeLinksInTransaction(tx, [lane.route_id]);
                    await writeExactPathInTransaction(tx, lane.route_id, path, {
                        frame: frame ?? null,
                    });
                    return result(lane.route_id);
                }
                const route = (await tx
                    .insert(R)
                    .values(stored)
                    .returning()
                    .get())!;
                if (lane) {
                    // Off the group path, as drawing an own path does (AP-R1)
                    await tx
                        .update(L)
                        .set({
                            route_id: route.id,
                            offset_x: null,
                            offset_y: null,
                            adjust: null,
                        })
                        .where(eq(L.id, lane.id));
                    // AP-H3: a group path left by its last marcher goes
                    await sweepOrphanRoutesInTransaction(tx);
                } else
                    await tx.insert(L).values({
                        transition_id: transition.id,
                        slot_index: row.slot_index,
                        route_id: route.id,
                        offset_x: null,
                        offset_y: null,
                    });
                return result(route.id);
            }),
        );
    }
    return out;
}

/**
 * {@link setExactPathInTransaction} in the move marcher `marcherId` arrives in at count `beat`
 * (`arrivalRowSql`), for a writer that knows the count a coordinate edit wrote at rather than its
 * move (an `AfterWrite`, which gets the count). Refused as a marcher not in the move when nothing
 * of the marcher's arrives there, or when what arrives doesn't start at `start`, the window the
 * path was made for: an edit that kept the marcher's end spot writes it no move there, and the
 * move it still arrives in is another length.
 */
export async function setExactPathAtCountInTransaction({
    tx,
    start,
    beat,
    marcherId,
    path,
}: {
    tx: DbTransaction;
    start: number;
    beat: number;
    marcherId: number;
    path: ExactPath;
}): Promise<SetExactPathResult> {
    const T = schema.timeline_transitions;
    const A = schema.timeline_assignments;
    const found = await tx
        .select({ timelineId: T.timeline_id, start: T.start_beat })
        .from(A)
        .innerJoin(T, eq(A.transition_id, T.id))
        .where(eq(A.id, sql`${arrivalRowSql(sql`${marcherId}`, sql`${beat}`)}`))
        .get();
    if (!found || Math.abs(found.start - start) > 1e-9)
        refuse(routeRefusal.notInMove(await marcherName(tx, marcherId)));
    return await setExactPathInTransaction({
        tx,
        timelineId: found.timelineId,
        marcherId,
        path,
    });
}

/** `setExactPathInTransaction` as one undoable edit. */
export async function setExactPath(args: {
    db: DbConnection;
    timelineId: number;
    marcherId: number;
    path: ExactPath;
}): Promise<SetExactPathResult> {
    const { db, ...rest } = args;
    return await transactionWithHistory(db, "setExactPath", (tx) =>
        setExactPathInTransaction({ tx, ...rest }),
    );
}
