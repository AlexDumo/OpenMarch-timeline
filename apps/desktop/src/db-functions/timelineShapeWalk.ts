/**
 * **Walk round a shape**, the writer (bean council D3, #1208): each member of a placed loop shape
 * goes the same number of spots round it over a move, as an end spot, an exact path and a link
 * (the rows are described in `shapeWalkUpkeep.ts`, which keeps them true after every edit). The
 * Follow tool's slide (P7, `slideShapeRound`) writes through it.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
    createResolver,
    type ExactPath,
    type Resolver,
    type RouteFrame,
} from "@openmarch/core";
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
    walkChangeAt,
    claimedBy,
    countedAs,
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
    type MarksByShape,
    type SlidAs,
    type WalkEndReason,
    type EndedWalkLink,
    type WalkSite,
    unlinkShapeWalksInTransaction,
    walkLinkOf,
} from "./shapeWalkUpkeep";
import { setExactPathsInTransaction } from "./timelineExactPaths";
import {
    moveMarchersInRangeInTransaction,
    moveMarchersInTarget,
    type TimelineEditTarget,
    type TimelineMoveResult,
} from "./timelineMoves";
import { NothingToDo, refuse } from "./timelineErrors";
import {
    restoreHoldsNotWalkedInTransaction,
    trimHeldMarksUnderRowsInTransaction,
    walkOutOfHoldsInTransaction,
} from "./timelineHeldMarks";
import { transactionWithHistory } from "./history";
import { clearOwnPageMoves } from "./timelineMoveHelpers";
import {
    removeMarchersFromMoveForRangeInTransaction,
    takeMarchersIntoOwnMoveInTransaction,
} from "./timelineMoveCuts";
import { splitRefusal } from "./timelineSplitMoves";
import { firstLanedRow } from "./timelineLanes";
import { refuseLockedOnPageInTransaction } from "./timelinePointMoves";
import { hasHeldMarksTable, readHeldMarks } from "./timelineHeldArrival";
import { removeRouteInTransaction } from "./timelineRoutes";
import { unlinkOntoTrailsInTransaction } from "./shapeOntoUpkeep";
import type { KindLoop } from "@/shapes/geometry/loop";
import type { XY } from "@/shapes/types";
import { text } from "@/timeline/timelineText";

/** What writing a walk did */
export interface ShapeWalkWritten {
    /** The members now walking round the shape, with their routes */
    readonly walking: readonly { marcherId: number; routeId: number }[];
    /**
     * The members that walk straight to their spot instead, and why; or, `inLine`, that aren't
     * walked at all: a follow-the-leader line with others takes them on past the window's end
     */
    readonly straight: readonly {
        marcherId: number;
        reason: WalkEndReason | "notWholeMove" | "refused" | "inLine";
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
    slid = null,
    marcherIds,
    before = null,
}: {
    tx: DbTransaction;
    shapeKey: number;
    startBeat: number;
    endBeat: number;
    spots: number;
    /**
     * How the walk was slid when these members join one (`slidAs`); a new walk is slid as `spots`
     * of the loop as it is
     */
    slid?: SlidAs | null;
    marcherIds: readonly number[];
    /**
     * The shapes' marks before the edit this write is part of (the walk upkeep's, for joiners):
     * the walk's own mark where it ends hasn't followed the edit yet, so it's read against them
     * (`ownsEndSpots`), as the walks the edit kept are
     */
    before?: MarksByShape | null;
}): Promise<ShapeWalkWritten> {
    const A = schema.timeline_assignments;
    const T = schema.timeline_transitions;
    const link: ShapeWalkLink = {
        v: 1,
        shapeKey,
        role: SHAPE_WALK_ROLE,
        spots,
        ...(slid ? { spots0: slid.spots, n0: slid.n } : {}),
    };
    const straight: {
        marcherId: number;
        reason: WalkEndReason | "notWholeMove" | "refused" | "inLine";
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
    const derived = await deriveSites(tx, sites, sites, before);
    const toWrite: {
        site: (typeof sites)[number];
        path: ExactPath;
        frame: RouteFrame | null;
        n: number;
    }[] = [];
    sites.forEach((site, i) => {
        const d = derived[i]!;
        if ("ended" in d)
            straight.push({ marcherId: site.marcherId!, reason: d.ended });
        else
            toWrite.push({
                site,
                path: d.path,
                frame: d.frame ?? null,
                n: d.n,
            });
    });
    const written = await setExactPathsInTransaction({
        tx,
        // On the row picked here, so the path and its link are on the same lane; in the frame
        // the walk rides onto the designer's mark where it ends, when it has one (P8)
        paths: toWrite.map(({ site, path, frame }) => ({
            timelineId: site.timelineId,
            marcherId: site.marcherId!,
            assignmentId: site.assignmentId,
            path,
            ...(frame ? { frame } : {}),
        })),
        skipRefused: true,
    });
    const walking: { marcherId: number; routeId: number }[] = [];
    const S = schema.timeline_route_sources;
    for (let i = 0; i < toWrite.length; i++) {
        const { site, n } = toWrite[i]!;
        const w = written[i]!;
        if (!w.written || w.transitionId !== site.lane!.transitionId) {
            straight.push({ marcherId: site.marcherId!, reason: "refused" });
            continue;
        }
        await tx.insert(S).values({
            route_id: w.routeId,
            kind: "recipe",
            source_route_id: null,
            // Counted on the loop as it is, so a re-deal keeps the walk's fraction of it
            data: linkData({ shapeKey, ...countedAs(spots, n, slid) }),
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
 * then its walk and link (`writeShapeWalksInTransaction`). A member that doesn't stand on its spot
 * where the window starts (dragged off it, or a window starting mid-move) isn't moved and isn't
 * linked: it walks as it did (`straight`, `offSpot`; D6). Nor is one standing on a spot another
 * member walks from (`sharedSpot`: one walker to a spot), nor one another shape lists inside the
 * window (`taken`): it's that shape's there, and nothing of that shape's is touched. Nor is one
 * that a follow-the-leader line with others takes on past the window's end: it can't reach a spot
 * there, so it goes on with the line (`straight`, `inLine`).
 *
 * Walking again replaces what the members do inside the window: their rows and holds there go
 * first (`clearWalkWindowInTransaction`: an earlier walk's parts, a cut, a count set inside), so
 * each plays one fresh walk over the whole window, dealt from its start.
 *
 * Refused (`E-ARGS`, nothing written): a target that isn't a window, a page or a count; no mark of
 * the shape at or before the window's start; a mark of it inside the window (the shape changes
 * there: a walk goes round a shape as it stands), but for the walk's own mark at its end
 * (`changesInsideWalk`); a shape with no loop; `spots` 0 or past
 * `MAX_WALK_LAPS` laps; or no member standing on its spot where the window starts.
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
    const { start, end, loop, n, members, offSpot, shared, taken, inLine } =
        await shapeWalkStart({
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
    // Each member on its spot where the window starts goes `spots` on; one that doesn't stand on
    // its spot there isn't moved: it walks as it did (D6)
    if (members.length === 0 && inLine.length === 0)
        refuse(text.t("timeline.refusals.walk.noneOnSpot"));
    // Nor is one a follow-the-leader line with others takes on past the window's end (`inLine`)
    const moves = members.map(({ marcherId, slot }) => {
        const at = loopSpot(loop, walkEndSlot(n, slot, spots))!;
        return { marcherId, x: at.x, y: at.y };
    });
    let written: ShapeWalkWritten = {
        walking: [],
        straight: [
            ...offSpot.map((marcherId) => ({
                marcherId,
                reason: "offSpot" as const,
            })),
            ...shared.map((marcherId) => ({
                marcherId,
                reason: "sharedSpot" as const,
            })),
            ...taken.map((marcherId) => ({
                marcherId,
                reason: "taken" as const,
            })),
            ...inLine.map((marcherId) => ({
                marcherId,
                reason: "inLine" as const,
            })),
        ],
    };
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
    /** Members that don't stand on their spot there (dragged off it, a window starting mid-move) */
    readonly offSpot: readonly number[];
    /**
     * Members standing on a spot another member walks from (on a count the shape is only carried
     * to, as a walk before can leave them): one walker to a spot (`startSlot`, `sharedSpot`)
     */
    readonly shared: readonly number[];
    /**
     * Members another shape lists inside the window (after its start, up to its end): that
     * shape's there, so they're left out of the walk and do as they did (`taken`)
     */
    readonly taken: readonly number[];
    /**
     * Members on their spot there that a follow-the-leader line with others takes on past the
     * window's end: no walk can land them on a spot there, so they aren't in `members` either,
     * and go on with the line
     */
    readonly inLine: readonly number[];
}

/**
 * Where a walk of shape `shapeKey` over the edit window `target` starts: the shape as it stands
 * where the window starts (its mark in force there), its loop, and each member's start spot, as
 * the upkeep works them out, apart from those off their spot (D6), on a spot another member walks
 * from (`shared`), listed by another shape inside the window (`taken`), and those a
 * follow-the-leader line with others takes on past the window's end (`inLine`): the walk, the
 * slide and its preview all leave them out. `positionAt` reads where a member stands; without it one resolver is built
 * from the rows. Refused (`E-ARGS`)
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
    const change = walkChangeAt(marks, start, end);
    if (change === "end") refuse(text.t("timeline.refusals.walk.changesAtEnd"));
    if (change) refuse(text.t("timeline.refusals.walk.changesInside"));
    const loop = loopOf(mark);
    if (!loop) refuse(text.t("timeline.refusals.walk.noLoop"));
    const n = loopSpots(loop);
    // Each member's start spot, as the upkeep works it out (one resolver for them all)
    const carried = !sameBeat(mark.beat, start);
    const snapshot = positionAt
        ? null
        : (await readTimelineTables(db)).snapshot;
    let resolver: Pick<Resolver, "positionAt"> | null = null;
    const at: PositionAt =
        positionAt ??
        ((m, beat) => {
            resolver ??= createResolver(snapshot!);
            return resolver.positionAt(m, beat) as [number, number];
        });
    const claimed = claimedBy(db)(shapeKey);
    const members: { marcherId: number; slot: number; at: XY }[] = [];
    const offSpot: number[] = [];
    const shared: number[] = [];
    const taken: number[] = [];
    for (const member of mark.members) {
        if (carried && (await claimed(member.marcherId, mark.beat, start)))
            continue;
        // Another shape's inside the window: left out, so nothing of that shape's is touched
        if (await claimed(member.marcherId, start, end)) {
            taken.push(member.marcherId);
            continue;
        }
        const slot = startSlot(mark, loop, member.marcherId, start, at);
        if (slot === "sharedSpot") {
            shared.push(member.marcherId);
            continue;
        }
        if (slot === undefined || slot === "offSpot") {
            offSpot.push(member.marcherId);
            continue;
        }
        const spot = loopSpot(loop, slot)!;
        members.push({
            marcherId: member.marcherId,
            slot,
            at: { x: spot.x, y: spot.y },
        });
    }
    const inLine = await inLinePastEnd(db, members, start, end);
    return {
        start,
        end,
        loop,
        n,
        members: members.filter((m) => !inLine.has(m.marcherId)),
        offSpot,
        shared,
        taken,
        inLine: [...inLine],
    };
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
 * back on their own spots: what they do inside the window and the walk there go, and each walks to
 * the spot it started on (one undo step; nothing when there was no walk).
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
    const { start, end, members } = await shapeWalkStart({
        db,
        target,
        shapeKey,
    });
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
        // As a slide does, what they do inside the window goes first (`walkShapeRound`), Basic's
        // lock checked before it
        beforeWrite: (tx, moving) =>
            clearWalkWindowInTransaction(tx, {
                start,
                end,
                marcherIds: moving.map((m) => m.marcherId),
                basicBox: target.kind === "point" ? target.box : null,
            }),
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

/**
 * Members added to the shape where a walk starts **join** the walk (D6; the walk upkeep,
 * `keepLinkedWalksTrueInTransaction`, finds who), all of one walk's at once: each one's end spot at
 * the walk's end is the spot `spots` on round the loop from its own, `at`, written as a canvas edit
 * over the walk's move `range` (`moveMarchersInRangeInTransaction`, which adds them to the move).
 * A hold of theirs over the move is cut around the walk, as an edit over a hold walks it (#1460):
 * the part before the move stays, and the part after goes on from the end spot. Then their paths
 * and links (`writeShapeWalksInTransaction`). Returns the routes of those whose walks were
 * written, and why the others' weren't (the caller rolls the joins back when some weren't).
 */
export async function joinWalkInTransaction({
    tx,
    shapeKey,
    range,
    spots,
    slid = null,
    joiners,
    before = null,
}: {
    tx: DbTransaction;
    shapeKey: number;
    range: { start: number; end: number };
    spots: number;
    /** How the walk they join was slid (`slidAs`), so their links scale as the others' do */
    slid?: SlidAs | null;
    joiners: readonly {
        marcherId: number;
        at: readonly [number, number];
    }[];
    /** The shapes' marks before the edit the walk upkeep keeps up with */
    before?: MarksByShape | null;
}): Promise<ShapeWalkWritten> {
    if (joiners.length === 0) return { walking: [], straight: [] };
    const ids = joiners.map((j) => j.marcherId);
    const holds = await walkOutOfHoldsInTransaction(
        tx,
        range.end,
        range.start,
        ids,
    );
    await moveMarchersInRangeInTransaction({
        tx,
        range,
        moves: joiners.map(({ marcherId, at }) => ({
            marcherId,
            x: at[0],
            y: at[1],
        })),
        keepUnchanged: true,
    });
    await trimHeldMarksUnderRowsInTransaction(tx, ids);
    await restoreHoldsNotWalkedInTransaction(tx, holds);
    const written = await writeShapeWalksInTransaction({
        tx,
        shapeKey,
        startBeat: range.start,
        endBeat: range.end,
        spots,
        slid,
        marcherIds: ids,
        before,
    });
    return written;
}

/**
 * **Unlink from shape** (D6): the walks round a shape that `routeIds` hold stop following it, as
 * one undo step, every part of a walk cut in two with them, and so do the trails among them rippled
 * onto a shape (P10). Only the link rows go, so everyone plays as before; the paths are the
 * marchers' own from now on. Returns the links that ended.
 */
export async function unlinkShapeWalks({
    db,
    routeIds,
}: {
    db: DbConnection;
    routeIds: readonly number[];
}): Promise<EndedWalkLink[]> {
    if (routeIds.length === 0) return [];
    try {
        return await transactionWithHistory(
            db,
            "unlinkShapeWalks",
            async (tx) => {
                const ended = [
                    ...(await unlinkShapeWalksInTransaction(tx, routeIds)),
                    // A line rippled onto a shape (P10): its trail plays on as it is
                    ...(await unlinkOntoTrailsInTransaction(tx, routeIds)),
                ];
                // Already unlinked: no undo step
                if (ended.length === 0) throw new NothingToDo(ended);
                return ended;
            },
        );
    } catch (error) {
        if (error instanceof NothingToDo) return [];
        throw error;
    }
}

/**
 * Clears what a walk over `[start, end]` replaces for `marcherIds` (`walkShapeRound`), so the
 * window's move is theirs to write whole, and they start from where they stood:
 *
 * - **Basic's lock first** (`basicBox`, a Basic walk's page): a walker that isn't simple on the
 *   page refuses the walk, as any Basic edit does and as the canvas locks it, before anything
 *   goes. An earlier walk inside the page is simple, so walking again replaces it; one running
 *   past the page's edges (an Expert walk over two pages), or with a move set inside it, locks.
 * - Each of their rows lying inside the window but not over all of it goes, with any walk on it
 *   (an earlier walk's parts, a move cut in two, a count set inside the page).
 * - A row starting at the window's start or inside it and running past its end, and an earlier
 *   walk's row running over either edge, loses its part inside: cut at the window's edges with
 *   the holds' remove (`removeMarchersFromMoveForRangeInTransaction`), after taking the walkers
 *   into a move of their own when others share it, so nobody else's move is cut. A part before
 *   keeps its walk as a linked part (or walks straight, when others shared its move: taking the
 *   walkers out can't carry a path). Every later part of a walk whose part before is gone walks
 *   straight from where the new walk leaves it, keeping its end spot
 *   (`dropPartsAfterGoneInTransaction`). A row with a drawn path of another kind, in a move others
 *   share, is left as it is, and its walker walks straight (`notWholeMove`).
 * - **A follow-the-leader line with others in it is never broken**: the walker keeps its place,
 *   follows the line over its counts, and walks straight to its spot around it (the writer finds
 *   the line's row playing over the window, `notWholeMove`). One whose line runs on past the
 *   window's end isn't walked at all (`shapeWalkStart` leaves it out, `inLine`).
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
    if (basicBox) await refuseLockedOnPageInTransaction(tx, basicBox, ids);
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
    await dropPartsAfterGoneInTransaction(tx, ids, { start, end });
    await clearHoldsInWindow(tx, { start, end, ids });
}

const slotKey = (transitionId: number, slot: number) =>
    `${transitionId}:${slot}`;

/**
 * Which of `members` a follow-the-leader line with others takes on past `end`: a walk over
 * `[start, end]` can't land them on a spot there, so it leaves them out (`inLine`), and they go on
 * with the line
 */
async function inLinePastEnd(
    db: DbConnection | DbTransaction,
    members: readonly { marcherId: number }[],
    start: number,
    end: number,
): Promise<Set<number>> {
    const ids = members.map((m) => m.marcherId);
    if (ids.length === 0) return new Set();
    return new Set(
        (await windowRows(db, ids, start, end))
            .filter((r) => r.inLineWithOthers && r.row.end_beat > end + 1e-9)
            .map((r) => r.row.marcher_id),
    );
}

/** A walker's row the window clear reads */
interface WindowRow {
    readonly row: typeof schema.timeline_assignments.$inferSelect;
    readonly timelineId: number;
    /** In a follow-the-leader transition with marchers other than the walkers */
    readonly inLineWithOthers: boolean;
}

/** `ids`' rows over some of `(start, end)` */
async function windowRows(
    tx: DbConnection | DbTransaction,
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
            marcherId: A.marcher_id,
            start: A.start_beat,
            end: A.end_beat,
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
        marcherId: r.marcherId,
        start: r.start,
        end: r.end,
        link: walkLinkOf(r.data),
    }));
}

/**
 * The later parts of `ids`' walks cut in two whose part before is gone, each after the one before
 * it: they walk straight from where the edit leaves them, keeping their end spots, rather than keep
 * a stretch of the old walk with no link (a stale arc). A part before is gone when an edit took it
 * or replaced its walk (a Record take over it), or, with `replacing` (the window clear, before the
 * new walk is written), when its row lies inside that window: the new walk replaces it there.
 */
export async function dropPartsAfterGoneInTransaction(
    tx: DbTransaction,
    ids: readonly number[],
    replacing: { readonly start: number; readonly end: number } | null = null,
): Promise<void> {
    const lanes = await walkLanesOf(tx, ids);
    const linked = new Set(
        lanes.filter(
            (w) =>
                !replacing ||
                !(
                    w.start >= replacing.start - 1e-9 &&
                    w.end <= replacing.end + 1e-9
                ),
        ),
    );
    const before = (w: (typeof lanes)[number]) =>
        lanes.find(
            (o) =>
                o !== w &&
                linked.has(o) &&
                o.marcherId === w.marcherId &&
                o.link?.shapeKey === w.link?.shapeKey &&
                o.link?.spots === w.link?.spots &&
                o.link?.part?.of === w.link?.part?.of &&
                o.link?.part?.to === w.link?.part?.from &&
                sameBeat(o.end, w.start),
        );
    const gone: typeof lanes = [];
    // In count order, so a part whose part before goes goes too
    for (const w of [...lanes].sort((a, b) => a.start - b.start)) {
        if ((w.link?.part?.from ?? 0) === 0 || before(w)) continue;
        linked.delete(w);
        gone.push(w);
    }
    await dropWalkLanesInTransaction(
        tx,
        gone.map((w) => ({ transitionId: w.transitionId, slotIndex: w.slot })),
    );
}

/**
 * `ids`' rows that start at `start` or inside `[start, end]` and run past its end (left whole, one
 * from the window's start can play over the new walk), and their walk rows over either edge, leave
 * their moves over the part inside, one move at a time (a cut renames the parts). Where others
 * share the move, the walkers are taken into a move of their own first, so only theirs is cut;
 * one that can't be taken apart, has to stay (a follow-the-leader line) or walks a drawn path that
 * isn't a walk's is left as it is, and the writer walks them straight (`notWholeMove`).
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
                (row.start_beat > start - 1e-9 ||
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
