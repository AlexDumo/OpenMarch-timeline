/**
 * Ripple into the next form, pathways step 9 (spec Appendix L.10, RP-1 to RP-6, AP-T12): a line
 * standing in one form follows its leader along a straight connector (or drawn corners) into the
 * form its end spots make, and along it, in one follow move (register E-4, J-7).
 *
 * - `planRipple` (`timelineTrailRipplePlan`, pure): the deal and the trail as the resolver builds
 *   it; the Follow tool's drawing and this write both use it.
 * - `rippleFormAt`: the next form, the members' end spots in their remembered or guessed order.
 * - `rippleTrailInTransaction`: the write (AP-T12): step 4's Follow (AP-T1) onto the dealt spots,
 *   then the move's shape recipes re-dealt so they agree.
 *
 * **Onto a shape** (bean council P10, #1208 K15 to K18, K22): when the line's end spots are exactly
 * one placed shape's members on their spots where the move ends, and the shape has a line to walk
 * (a loop: circle, box in Outline, closed line or curve; or an open line, arc or curve), the line
 * walks the shape's **own line** onto it, not chords from spot to spot: entered at the spot the
 * drawing finishes on (any spot of a loop, either end of an open line), dealt round it in trail
 * order. The trail's members end along the way (R-13″) and its route is linked to the shape's mark
 * (`shapeOntoUpkeep.ts`), so editing the shape there carries the trail with it.
 */
import { and, eq, inArray } from "drizzle-orm";
import { createResolver, type XY } from "@openmarch/core";
import { schema } from "@/global/database/db";
import { readTimelineTables } from "@/timeline/timelineRows";
import type { DbConnection, DbTransaction } from "./types";
import { transactionWithHistory } from "./history";
import { refuse } from "./timelineErrors";
import { marcherName, type RoutePointInput } from "./timelineRoutes";
import {
    readShapeMarks,
    recipesAtBeat,
    shapeRecipesOnly,
} from "./shapeRecipes";
import { onSpot, ownMarkAt } from "./shapeWalkUpkeep";
import { ontoLinkData, shapeFormOf } from "./shapeOntoUpkeep";
import { loopSpot } from "@/shapes/geometry/loopWalk";
import { noteShapeMarksEdited } from "./shapeMarksEdited";
import { readTimeline } from "./timelineMemberRows";
import {
    endSpotsInMove,
    followTrailInTransaction,
    trailRefusal,
    type FollowTrailResult,
} from "./timelineTrails";
import {
    planRipple,
    rippleFormProblem,
    rippleRefusal,
    rippleRoutePoints,
    type RippleForm,
    type RippleOnto,
    type RippleShape,
} from "./timelineTrailRipplePlan";
import {
    followOrderAt,
    trailDragRefusal,
    trailOrderFrom,
    windowMoveOf,
    type TrailWindow,
} from "./timelineTrailDrag";

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * RP-2: the next form, `spots` (each of `ids`'s end spot at `beat`, the move's end) in the order
 * the show remembers for them there, or else the one their spots suggest. Null when neither has
 * one: the spots don't stand in a line, curve or arc.
 */
export async function rippleFormAt(
    db: DbConnection | DbTransaction,
    ids: readonly number[],
    beat: number,
    spots: ReadonlyMap<number, XY>,
): Promise<RippleForm | null> {
    const placed = await placedFormAt(db, ids, beat, spots);
    if (placed) return placed;
    const sorted = [...new Set(ids)].sort((a, b) => a - b);
    const at = sorted.map((m) => spots.get(m)!);
    const found = await followOrderAt(db, sorted, beat, at);
    if (!found) return null;
    return {
        ids: found.order.map((i) => sorted[i]!),
        spots: found.order.map((i) => at[i]!),
    };
}

/**
 * Onto a shape (bean council P10): the next form as a placed shape, when `ids` are exactly the
 * members of one shape's mark at `beat` (not an ungroup mark), each with its end spot in `spots` on
 * its listed slot's spot, and the shape has a line to walk (`shapeFormOf`). The form is then the
 * members in slot order, with the shape (`RippleForm.shape`). Null otherwise: the spots are read as
 * spots (R-13′).
 */
export async function placedFormAt(
    db: DbConnection | DbTransaction,
    ids: readonly number[],
    beat: number,
    spots: ReadonlyMap<number, XY>,
): Promise<RippleForm | null> {
    const line = new Set(ids);
    if (line.size < 2) return null;
    const R = schema.timeline_shape_recipes;
    const M = schema.timeline_shape_recipe_marchers;
    const keys = await db
        .selectDistinct({ key: R.shape_key })
        .from(M)
        .innerJoin(R, eq(R.id, M.recipe_id))
        .where(
            and(
                recipesAtBeat(beat),
                inArray(M.marcher_id, [...line]),
                shapeRecipesOnly(),
            ),
        )
        .all();
    if (keys.length !== 1) return null;
    const mark = ownMarkAt(await readShapeMarks(db, [keys[0]!.key]), beat);
    if (!mark || mark.members.length !== line.size) return null;
    if (!mark.members.every((m) => line.has(m.marcherId))) return null;
    const shape = shapeFormOf(mark);
    if (!shape) return null;
    const members = [...mark.members].sort((a, b) => a.slot - b.slot);
    for (const m of members) {
        const at = spots.get(m.marcherId);
        if (!at || !onSpot([at[0], at[1]], loopSpot(shape.line, m.slot)))
            return null;
    }
    return {
        ids: members.map((m) => m.marcherId),
        spots: members.map((m) => spots.get(m.marcherId)!),
        shape: {
            shapeKey: mark.shapeKey,
            kind: shape.kind,
            n: shape.n,
            closed: shape.closed,
            line: shape.line,
            slots: members.map((m) => m.slot),
        },
    };
}

// ---------------------------------------------------------------------------
// AP-T12
// ---------------------------------------------------------------------------

export interface RippleInput {
    /** The edit window `[start flag, end flag)`: the line's starts are at its start */
    window: TrailWindow;
    /** The selected marchers (two or more) */
    marcherIds: readonly number[];
    /** The end of the line pressed: the leader (DL-1) */
    leaderId: number;
    /** The connector's corners, in walking order from the leader; none for a straight one */
    points: readonly RoutePointInput[];
    /**
     * The move the line ripples in (step 4's target: the one every member is in at the playhead);
     * the one over exactly the window when absent
     */
    keepMove?: number | null;
    /** The marcher whose spot is the entrance, when the finish was on it (RP-4) */
    enter?: number | null;
}

export interface RippleResult extends FollowTrailResult {
    /** Whose spot each member of the line took, tail first */
    takes: number[];
    /** The shape recipe rows re-dealt */
    recipeRows: number;
}

/**
 * RP-3, AP-T12: every shape recipe at the count move `timelineId` ends at (not order marks)
 * re-deals its rows of
 * the members: the row of a spot names whoever stands on it now (`holder`: who stood there →
 * who stands there), keeping its id, slot and point. Rows are deleted and written again with
 * their ids, since the unique (recipe, marcher) pair forbids swapping two in place.
 */
async function dealRecipesAgainInTransaction(
    tx: DbTransaction,
    timelineId: number,
    holder: ReadonlyMap<number, number>,
): Promise<number> {
    const R = schema.timeline_shape_recipes;
    const M = schema.timeline_shape_recipe_marchers;
    const end = (
        await tx
            .select({ end: schema.timelines.end_beat })
            .from(schema.timelines)
            .where(eq(schema.timelines.id, timelineId))
            .get()
    )?.end;
    if (end === undefined) return 0;
    // Shapes only: an ungrouped mark or an order mark holds no spots to deal
    const rows = (
        await tx
            .select({ row: M })
            .from(M)
            .innerJoin(R, eq(R.id, M.recipe_id))
            .where(
                and(
                    recipesAtBeat(end),
                    inArray(M.marcher_id, [...holder.keys()]),
                    shapeRecipesOnly(),
                ),
            )
            .all()
    )
        .map((r) => r.row)
        .filter((r) => holder.get(r.marcher_id) !== r.marcher_id);
    if (rows.length === 0) return 0;
    // The turn upkeep lays these shapes' turning moves again (`shapeMarksEdited.ts`)
    const keys = await tx
        .selectDistinct({ key: R.shape_key })
        .from(R)
        .where(
            inArray(
                R.id,
                rows.map((r) => r.recipe_id),
            ),
        )
        .all();
    noteShapeMarksEdited(
        tx,
        keys.map((k) => k.key),
    );
    await tx.delete(M).where(
        inArray(
            M.id,
            rows.map((r) => r.id),
        ),
    );
    await tx
        .insert(M)
        .values(
            rows.map((r) => ({ ...r, marcher_id: holder.get(r.marcher_id)! })),
        );
    return rows.length;
}

/**
 * Links the trail route `routeId` of a line rippled onto `shape` to the shape's mark (bean council
 * P10, `shapeOntoUpkeep.ts`): what part of the route is the shape's (`onto`) and the form it was
 * written onto, so editing the shape there carries the trail with it
 */
async function linkOntoShapeInTransaction(
    tx: DbTransaction,
    routeId: number,
    shape: RippleShape,
    onto: RippleOnto,
): Promise<void> {
    const { shapeKey, kind, n, closed } = shape;
    const { from, to, way, drawn } = onto;
    await tx.insert(schema.timeline_route_sources).values({
        route_id: routeId,
        kind: "recipe",
        data: ontoLinkData(shapeKey, { from, to, way, drawn, kind, n, closed }),
    });
}

/**
 * AP-T12 (spec L.10), inside one write-wrapper transaction: the line of `marcherIds` (its order
 * at the start of move `keepMove`, the grabbed end leading, as AP-T8 reads it) ripples into the form its
 * end spots make in move `keepMove`: the form's spots dealt in trail order from the entrance
 * (RP-3, RP-4), then AP-T1 in that move with the dealt spots as the slots' destinations and the
 * connector's corners as the trail, then the move's shape recipes re-dealt to match.
 *
 * Refused (`E-ARGS`, nothing written): AP-T1's and AP-T8's refusals; no move with end spots for
 * every member; end spots that don't stand in an open line, curve or arc, or that lie on the
 * line itself (RP-2, `rippleFormProblem`); the line already a trail's line there.
 */
export async function rippleTrailInTransaction(
    tx: DbTransaction,
    input: RippleInput,
): Promise<RippleResult> {
    const { window, leaderId, points } = input;
    const ids = [...new Set(input.marcherIds)].sort((a, b) => a - b);
    if (ids.length < 2) refuse(trailRefusal.tooFew());
    if (!(window.end > window.start) || window.start < 0)
        refuse(trailDragRefusal.noWindow());
    // The move the line ripples in: it starts where that move starts, not at the start flag
    const move = input.keepMove ?? (await windowMoveOf(tx, window, ids));
    if (move === null) refuse(trailDragRefusal.noSpots());
    const timeline = await readTimeline(tx, move);
    if (!timeline) refuse(trailDragRefusal.noSpots());
    const resolver = createResolver((await readTimelineTables(tx)).snapshot);
    // The line's order where it stands at the move's start, the grabbed end leading (AP-T8)
    const starts = ids.map((m): XY => {
        const [x, y] = resolver.positionAt(m, timeline.start_beat);
        return [x, y];
    });
    const along = await followOrderAt(
        tx,
        ids,
        timeline.start_beat,
        starts,
        timeline.end_beat,
    );
    if (!along) refuse(trailDragRefusal.notFitted());
    const order = trailOrderFrom(along.order, ids.indexOf(leaderId));
    if (!order) refuse(trailDragRefusal.notAnEnd());
    const line = order.map((i) => ids[i]!);
    // Each member's end spot there, its slot's stored destination (as AP-T1 reads it)
    const spots = await endSpotsInMove(tx, move, ids);
    if (!spots) refuse(trailDragRefusal.noSpots());
    const form = await rippleFormAt(tx, ids, timeline.end_beat, spots);
    if (!form) refuse(rippleRefusal.notAForm());
    // The line as it stands, in its own order (not by id), as the tool checks it
    const problem = rippleFormProblem(
        form.spots,
        order.map((i) => starts[i]!),
        { placed: !!form.shape },
    );
    if (problem) refuse(problem);
    const plan = planRipple(
        order.map((i) => starts[i]!),
        form,
        points,
        input.enter,
    );
    // Onto a placed shape, a loop can't be walked from spot to spot: its own line or nothing
    if (!plan.onto && form.shape?.closed) refuse(rippleRefusal.formLoop());
    const followed = await followTrailInTransaction({
        tx,
        timelineId: move,
        marcherIds: line,
        points: rippleRoutePoints(plan, points),
        line,
        along: !!plan.onto,
        destinations: new Map(line.map((m, q) => [m, plan.spots[q]!])),
    });
    // A line that already follows a trail there is drawn again by Follow, never re-dealt
    if (followed.redrawn)
        refuse(trailRefusal.alreadyFollows(await marcherName(tx, leaderId)));
    // Onto a shape: the trail is linked to the shape's mark, so it follows the shape's edits
    if (plan.onto && form.shape)
        await linkOntoShapeInTransaction(
            tx,
            followed.routeId,
            form.shape,
            plan.onto,
        );
    const recipeRows = await dealRecipesAgainInTransaction(
        tx,
        move,
        new Map(plan.takes.map((was, q) => [was, line[q]!])),
    );
    return { ...followed, takes: plan.takes, recipeRows };
}

/** AP-T12 as one undoable edit. */
export async function rippleTrail(
    args: { db: DbConnection } & RippleInput,
): Promise<RippleResult> {
    const { db, ...input } = args;
    return await transactionWithHistory(db, "rippleTrail", (tx) =>
        rippleTrailInTransaction(tx, input),
    );
}
