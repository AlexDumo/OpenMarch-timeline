/**
 * **Walk round a shape**, the writer (bean council D3, #1208): each member of a placed loop shape
 * goes the same number of spots round it over a move, as an end spot, an exact path and a link
 * (the rows are described in `shapeWalkUpkeep.ts`, which keeps them true after every edit). The
 * Follow tool's slide (P7, `slideShapeRound`) writes through it.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { createResolver, type ExactPath, type Resolver } from "@openmarch/core";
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
import { transactionWithHistory } from "./history";
import { removeRouteInTransaction } from "./timelineRoutes";
import type { KindLoop } from "@/shapes/geometry/loop";
import type { XY } from "@/shapes/types";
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
 * Writes the walks round shape `shapeKey` of `marcherIds` over the moves that bring them to count
 * `endBeat`, `spots` spots round its loop each, with their links: one exact path per member on its
 * own lane (`setExactPathsInTransaction`, one resolver for them all) and a `recipe` link on its
 * route. The members' end spots are the caller's to write first (`walkShapeRound`). A member whose
 * walk can't be made walks straight to its spot, as before: no move of its own ending there that
 * it starts, its move not starting at or after the shape's mark, not in the shape there, or one
 * the path writer would refuse on the row picked here (a shared spot, follow-the-leader, taken
 * over at its start), which the path is written on, never another of its rows in the move.
 */
export async function writeShapeWalksInTransaction({
    tx,
    shapeKey,
    endBeat,
    spots,
    marcherIds,
}: {
    tx: DbTransaction;
    shapeKey: number;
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
    const rows = await tx
        .select({ row: A, transition: T })
        .from(A)
        .innerJoin(T, eq(T.id, A.transition_id))
        .where(
            and(
                inArray(A.marcher_id, ids),
                sql`abs(${A.end_beat} - ${endBeat}) < 1e-9`,
            ),
        )
        .all();
    const sites: (Pick<WalkSite, "link" | "lane" | "marcherId"> & {
        timelineId: number;
        assignmentId: number;
    })[] = [];
    for (const marcherId of ids) {
        // The row that plays at the count: the top layer's, then the latest to start
        const mine = rows
            .filter((r) => r.row.marcher_id === marcherId)
            .sort(
                (a, b) =>
                    b.row.layer - a.row.layer ||
                    b.row.start_beat - a.row.start_beat,
            )[0];
        // A walk is a whole move: the member starts it, from the move's start
        if (!mine || mine.row.start_beat !== mine.transition.start_beat) {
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
 * **Walk round shape**, what the Follow tool's slide writes (P7, `slideShapeRound`): shape
 * `shapeKey`'s members each go `spots` spots round its loop over the edit window `target`, as one
 * undo step.
 * The shape is taken as it stands where the window starts (its mark in force there); each member
 * starts from its spot there and lands on the spot `spots` on, written as a canvas edit to the
 * window's end (`moveMarchersInTarget`, every member set, the ones landing where they stood too),
 * then its walk and link (`writeShapeWalksInTransaction`).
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
    const { loop, n, members } = await shapeWalkStart({
        db,
        target,
        shapeKey,
    });
    if (!isWalkCount(n, spots))
        refuse(
            text.t("timeline.refusals.walk.spots", {
                most: n * MAX_WALK_LAPS,
            }),
        );
    const moves = members.map(({ marcherId, slot }) => {
        const at = loopSpot(loop, walkEndSlot(n, slot, spots))!;
        return { marcherId, x: at.x, y: at.y };
    });
    let written: ShapeWalkWritten = { walking: [], straight: [] };
    const memberIds = new Set(moves.map((m) => m.marcherId));
    const result = await moveMarchersInTarget({
        db,
        target,
        moves,
        keepUnchanged: true,
        afterWrite: async (tx, beat, ids) => {
            const these = await writeShapeWalksInTransaction({
                tx,
                shapeKey,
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

/** Where a walk round a shape over a window starts (`shapeWalkStart`) */
export interface ShapeWalkStart {
    /** The window's start and end */
    readonly start: number;
    readonly end: number;
    /** The shape's loop as it stands where the window starts, and its spots round */
    readonly loop: KindLoop;
    readonly n: number;
    /**
     * Each member walking from there, in the mark's listing: the slot it starts on (on a count the
     * shape only carries, the spot it stands on) and where that is
     */
    readonly members: readonly {
        readonly marcherId: number;
        readonly slot: number;
        readonly at: XY;
    }[];
}

/**
 * Where a walk of shape `shapeKey` over the edit window `target` starts: the shape as it stands
 * where the window starts (its mark in force there), its loop, and each member's start spot, as
 * the upkeep works them out. `positionAt` reads where a member stands on a count the shape only
 * carries; without it one resolver is built from the rows, only when needed. Refused (`E-ARGS`)
 * as `walkShapeRound` is: no window or page, the shape not placed there, a mark of it inside the
 * window, or no loop.
 */
export async function shapeWalkStart({
    db,
    target,
    shapeKey,
    positionAt,
}: {
    db: DbConnection;
    target: TimelineEditTarget;
    shapeKey: number;
    positionAt?: PositionAt;
}): Promise<ShapeWalkStart> {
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
    // Each member's start spot, as the upkeep works it out (one resolver, only when carried)
    const carried = !sameBeat(mark.beat, start);
    const snapshot =
        carried && !positionAt ? (await readTimelineTables(db)).snapshot : null;
    let resolver: Pick<Resolver, "positionAt"> | null = null;
    const at: PositionAt =
        positionAt ??
        ((m, beat) => {
            resolver ??= createResolver(snapshot!);
            return resolver.positionAt(m, beat) as [number, number];
        });
    const taken = claimedBy(db)(shapeKey);
    const members: { marcherId: number; slot: number; at: XY }[] = [];
    for (const member of mark.members) {
        if (carried && (await taken(member.marcherId, mark.beat, start)))
            continue;
        const slot = startSlot(mark, loop, member.marcherId, start, at)!;
        const spot = loopSpot(loop, slot)!;
        members.push({
            marcherId: member.marcherId,
            slot,
            at: { x: spot.x, y: spot.y },
        });
    }
    return { start, end, loop, n, members };
}

/** The walk round shape `shapeKey` ending at `end`: its routes, walkers and spots (`walkAt`) */
export interface ShapeWalkHere {
    readonly spots: number;
    readonly routeIds: readonly number[];
    readonly marcherIds: readonly number[];
}

/**
 * The walk round shape `shapeKey` over the moves ending at count `end`: its links' spots and
 * routes, and who walks them (the founders of their lanes), or null when there's none. Only
 * whole walks count: a part of one cut in two is left alone.
 */
export async function shapeWalkAt(
    db: DbConnection | DbTransaction,
    shapeKey: number,
    end: number,
): Promise<ShapeWalkHere | null> {
    const S = schema.timeline_route_sources;
    const L = schema.timeline_lanes;
    const T = schema.timeline_transitions;
    const A = schema.timeline_assignments;
    const rows = await db
        .select({ routeId: S.route_id, data: S.data, marcherId: A.marcher_id })
        .from(S)
        .innerJoin(L, eq(L.route_id, S.route_id))
        .innerJoin(T, eq(T.id, L.transition_id))
        .innerJoin(
            A,
            and(
                eq(A.transition_id, T.id),
                eq(A.slot_index, L.slot_index),
                eq(A.start_beat, T.start_beat),
            ),
        )
        .where(
            and(
                eq(S.kind, "recipe"),
                sql`json_extract(${S.data}, '$.role') = ${SHAPE_WALK_ROLE}`,
                sql`json_extract(${S.data}, '$.shapeKey') = ${shapeKey}`,
                sql`abs(${T.end_beat} - ${end}) < 1e-9`,
            ),
        )
        .orderBy(S.id)
        .all();
    const whole = rows.flatMap((r) => {
        const link = walkLinkOf(r.data);
        return link && !link.part ? [{ ...r, spots: link.spots }] : [];
    });
    if (whole.length === 0) return null;
    return {
        spots: whole[0]!.spots,
        routeIds: [...new Set(whole.map((r) => r.routeId))],
        marcherIds: [...new Set(whole.map((r) => r.marcherId))],
    };
}

/**
 * What the Follow tool's slide starts from (bean council D7, P7): where the walk starts
 * (`shapeWalkStart`) and the walk there now, in spots (0 for none)
 */
export interface ShapeSlideBase extends ShapeWalkStart {
    readonly shapeKey: number;
    readonly stored: number;
}

/** What a slide of shape `shapeKey` over `target` starts from (`ShapeSlideBase`); refused as `shapeWalkStart` */
export async function readShapeSlide(args: {
    db: DbConnection;
    target: TimelineEditTarget;
    shapeKey: number;
    positionAt?: PositionAt;
}): Promise<ShapeSlideBase> {
    const start = await shapeWalkStart(args);
    const here = await shapeWalkAt(args.db, args.shapeKey, start.end);
    return { ...start, shapeKey: args.shapeKey, stored: here?.spots ?? 0 };
}

/**
 * **The slide** (bean council D7, P7), written: shape `shapeKey`'s members each go `spots` spots
 * round it over the window `target`, as one undo step (`walkShapeRound`). A slide of 0 puts them
 * back on their own spots: the walk there goes, and each walks to the spot it started on (one undo
 * step; nothing when there was no walk).
 */
export async function slideShapeRound({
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
    if (spots !== 0)
        return await walkShapeRound({ db, target, shapeKey, spots });
    const { end, members } = await shapeWalkStart({ db, target, shapeKey });
    const here = await shapeWalkAt(db, shapeKey, end);
    if (!here)
        return {
            walking: [],
            straight: [],
            moves: await moveMarchersInTarget({ db, target, moves: [] }),
        };
    const moves = await moveMarchersInTarget({
        db,
        target,
        moves: members.map(({ marcherId, at }) => ({
            marcherId,
            x: at.x,
            y: at.y,
        })),
        keepUnchanged: true,
        // The walk there goes with it: each member walks straight back to its own spot
        afterWrite: async (tx, beat) => {
            const now = await shapeWalkAt(tx, shapeKey, beat);
            for (const routeId of now?.routeIds ?? [])
                await removeRouteInTransaction({ tx, routeId });
            return (now?.routeIds.length ?? 0) > 0;
        },
    });
    return { walking: [], straight: [], moves };
}

/**
 * **Remove trail** on a walk round a shape (bean council D7, P7): its routes go, so each member
 * walks straight to the same end spot, one undo step. `routeIds` are the walk's (`shapeWalkAt`,
 * `shownWalkOf`). Resolves to who walks straight now.
 */
export async function removeShapeWalk({
    db,
    routeIds,
}: {
    db: DbConnection;
    routeIds: readonly number[];
}): Promise<{ marcherIds: number[] }> {
    return await transactionWithHistory(db, "removeTrail", async (tx) => {
        const marcherIds = new Set<number>();
        for (const routeId of new Set(routeIds))
            for (const m of (await removeRouteInTransaction({ tx, routeId }))
                .marcherIds)
                marcherIds.add(m);
        return { marcherIds: [...marcherIds].sort((a, b) => a - b) };
    });
}

/** A walk round a shape shown for the selected marchers' own paths (`shownWalkOf`) */
export interface ShownWalk {
    readonly shapeKey: number;
    readonly spots: number;
    readonly routeIds: readonly number[];
}

/**
 * The walk round a shape that the routes `routeIds` are (the selected marchers' own paths, one or
 * more), or null when they aren't all linked to one shape's walk: then they're own paths like any
 * other. Its routes are the whole walk's, every member's, so Remove trail takes the shape's walk
 * (D7); a part of a walk cut in two keeps the routes given.
 */
export async function shownWalkOf(
    db: DbConnection | DbTransaction,
    routeIds: readonly number[],
): Promise<ShownWalk | null> {
    const ids = [...new Set(routeIds)];
    if (ids.length === 0) return null;
    const S = schema.timeline_route_sources;
    const rows = await db
        .select({ routeId: S.route_id, data: S.data })
        .from(S)
        .where(
            and(
                inArray(S.route_id, ids),
                eq(S.kind, "recipe"),
                sql`json_extract(${S.data}, '$.role') = ${SHAPE_WALK_ROLE}`,
            ),
        )
        .all();
    const links = new Map<number, { shapeKey: number; spots: number }>();
    for (const r of rows) {
        const link = walkLinkOf(r.data);
        if (link) links.set(r.routeId, link);
    }
    const first = links.get(ids[0]!);
    if (
        !first ||
        !ids.every((id) => links.get(id)?.shapeKey === first.shapeKey)
    )
        return null;
    // The whole shape's walk over that move, whoever of it is selected (D7): its every route
    const L = schema.timeline_lanes;
    const T = schema.timeline_transitions;
    const end = await db
        .select({ beat: T.end_beat })
        .from(L)
        .innerJoin(T, eq(T.id, L.transition_id))
        .where(eq(L.route_id, ids[0]!))
        .get();
    const whole = end ? await shapeWalkAt(db, first.shapeKey, end.beat) : null;
    const all =
        whole && ids.every((id) => whole.routeIds.includes(id))
            ? [...whole.routeIds]
            : ids;
    return { shapeKey: first.shapeKey, spots: first.spots, routeIds: all };
}
