import { asc, eq, inArray, sql } from "drizzle-orm";
import { schema } from "@/global/database/db";
import type { BasicRow } from "@/timeline/basicSimple";
import type { DbConnection, DbTransaction } from "./types";
import {
    isLapRouteSql,
    isLaterWalkPartRouteSql,
    isWalkRouteSql,
} from "./shapeWalkUpkeep";
import { isRiderRouteSql, isTurnOnlyRouteSql } from "./timelineLanes";

/**
 * Every stored assignment with what Basic mode's simple predicate needs from its transition
 * (`BasicRow`, `basicSimple.ts`), by marcher, then start. With `marcherIds`, only theirs.
 */
export async function readBasicRows(
    db: DbConnection | DbTransaction,
    { marcherIds }: { marcherIds?: readonly number[] } = {},
): Promise<BasicRow[]> {
    const a = schema.timeline_assignments;
    const t = schema.timeline_transitions;
    const query = db
        .select({
            assignmentId: a.id,
            marcherId: a.marcher_id,
            transitionId: a.transition_id,
            slotIndex: a.slot_index,
            timelineId: t.timeline_id,
            start: a.start_beat,
            end: a.end_beat,
            layer: a.layer,
            slotCount: t.slot_count,
            pathStyle: t.path_style,
            // v0.10: the row's slot walks a drawn path (a lane), whatever the style. A turning
            // shape's rider lane is the shape's, not a path, so Basic edits it as usual (#355, D1),
            // and so is a turn left by Ungroup: an edit there rebuilds the row, walking straight.
            // A walk round a shape is the shape's too: Basic edits the row, ending the walk (#1208)
            laned: sql<boolean>`EXISTS (SELECT 1 FROM timeline_lanes l WHERE l.transition_id = ${a.transition_id} AND l.slot_index = ${a.slot_index} AND NOT ${isRiderRouteSql(sql`l.route_id`)} AND NOT ${isTurnOnlyRouteSql(sql`l.route_id`)} AND NOT ${isWalkRouteSql(sql`l.route_id`)})`.mapWith(
                Boolean,
            ),
            // The row walks whole times round a shape (#1208), so it ends where it starts: Basic
            // sets its end spot there as Expert does, and it stays a walk (P8)
            laps: sql<boolean>`EXISTS (SELECT 1 FROM timeline_lanes l WHERE l.transition_id = ${a.transition_id} AND l.slot_index = ${a.slot_index} AND ${isLapRouteSql(sql`l.route_id`)})`.mapWith(
                Boolean,
            ),
            // The row walks a later part of a walk round a shape cut in two: it starts where the
            // part before leaves it, which the same edit can move, so Basic sets an end spot set
            // back there, and it stays a walk (P8: Make shape match previous page on a cut bean)
            walkPart:
                sql<boolean>`EXISTS (SELECT 1 FROM timeline_lanes l WHERE l.transition_id = ${a.transition_id} AND l.slot_index = ${a.slot_index} AND ${isLaterWalkPartRouteSql(sql`l.route_id`)})`.mapWith(
                    Boolean,
                ),
        })
        .from(a)
        .innerJoin(t, eq(a.transition_id, t.id));
    const filtered =
        marcherIds === undefined
            ? query
            : query.where(inArray(a.marcher_id, [...marcherIds]));
    return await filtered
        .orderBy(
            asc(a.marcher_id),
            asc(a.start_beat),
            asc(a.end_beat),
            asc(a.id),
        )
        .all();
}
