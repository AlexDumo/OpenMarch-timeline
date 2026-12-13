/**
 * TEST ONLY. Stand-ins for the stored destination shapes that went in #505 (ADR 0012 §8.8):
 * a move now stores each slot's end spot, so tests that drew a move into a line give it the spots
 * that line gave its slots, and a follow-the-leader move walks a trail route instead of the shape.
 */
import { eq, inArray, sql } from "drizzle-orm";
import type { XY } from "@openmarch/core";
import { sampleStoredShape } from "@om-electron/database/storedShapesToSpots";
import { schema } from "@/global/database/db";
import type { DbTransaction } from "../types";
import {
    createTimelineTransitionsInTransaction,
    type DatabaseTimelineTransition,
    type NewTimelineTransitionArgs,
} from "../timelineTransitionsInTransaction";

/** The spots a line through `points` gave `n` slots (R-13: evenly along it, ends included). */
export const lineSpots = (points: readonly XY[], n: number): XY[] =>
    sampleStoredShape(
        { kind: "line", geometry: { points: points.map((p) => [...p]) } },
        n,
    );

/**
 * Makes transition `transitionId` follow the leader along a trail route from `from` to `to`,
 * written straight to the tables, as a show saved with one reads (I-T5′: a follow-the-leader move
 * needs its trail). Its slots keep their end spots. In a page-era file a test keeps unconverted
 * (`keepFixturesInPageMode`), the old table still needs a stored shape under follow the leader
 * (`timeline_transitions_ftl_shape_check`), so a stand-in line is linked there; the app doesn't
 * read it.
 */
export async function followTrailRouteInTransaction(
    tx: DbTransaction,
    transitionId: number,
    from: XY,
    to: XY,
    orderMode: "slot" | "inherit" = "slot",
): Promise<number> {
    const route = await tx
        .insert(schema.timeline_routes)
        .values({ geometry: JSON.stringify({ v: 1, from, to, points: [] }) })
        .returning({ id: schema.timeline_routes.id })
        .get();
    const shapeColumn = await tx.all(
        sql`SELECT 1 FROM pragma_table_info('timeline_transitions') WHERE name = 'dest_shape_id'`,
    );
    if (shapeColumn.length > 0) {
        await tx.run(
            sql`INSERT INTO timeline_shapes (kind, geometry) VALUES ('line', ${JSON.stringify({ points: [from, to] })})`,
        );
        await tx.run(
            sql`UPDATE timeline_transitions SET dest_shape_id = (SELECT max(id) FROM timeline_shapes) WHERE id = ${transitionId}`,
        );
    }
    await tx
        .update(schema.timeline_transitions)
        .set({
            path_style: "follow_the_leader",
            path_params: JSON.stringify({ waypoints: [] }),
            route_id: route.id,
            order_mode: orderMode,
        })
        .where(eq(schema.timeline_transitions.id, transitionId));
    return route.id;
}

/**
 * `createTimelineTransitionsInTransaction`, where a follow-the-leader transition is made direct and
 * then follows a trail from its first slot's spot to its last (`followTrailRouteInTransaction`),
 * keeping its `pathParams`: what a test that drew one into a stored line now sets up.
 */
export async function createTransitionsFollowingTrailsInTransaction({
    tx,
    newTransitions,
}: {
    tx: DbTransaction;
    newTransitions: NewTimelineTransitionArgs[];
}): Promise<DatabaseTimelineTransition[]> {
    const made = await createTimelineTransitionsInTransaction({
        tx,
        newTransitions: newTransitions.map((t) =>
            t.pathStyle === "follow_the_leader"
                ? { ...t, pathStyle: "direct", pathParams: null }
                : t,
        ),
    });
    for (const [i, t] of newTransitions.entries()) {
        if (t.pathStyle !== "follow_the_leader") continue;
        const spots = t.destination.points;
        await followTrailRouteInTransaction(
            tx,
            made[i]!.id,
            spots[0]!,
            spots[spots.length - 1]!,
        );
        if (t.pathParams)
            await tx
                .update(schema.timeline_transitions)
                .set({ path_params: JSON.stringify(t.pathParams) })
                .where(eq(schema.timeline_transitions.id, made[i]!.id));
        if (t.orderMode)
            await tx
                .update(schema.timeline_transitions)
                .set({ order_mode: t.orderMode })
                .where(eq(schema.timeline_transitions.id, made[i]!.id));
    }
    const rows = await tx
        .select()
        .from(schema.timeline_transitions)
        .where(
            inArray(
                schema.timeline_transitions.id,
                made.map((t) => t.id),
            ),
        )
        .all();
    return made.map((t) => rows.find((r) => r.id === t.id)!);
}
