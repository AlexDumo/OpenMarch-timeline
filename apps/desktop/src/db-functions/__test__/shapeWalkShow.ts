import { asc, eq } from "drizzle-orm";
import {
    createResolver,
    type ExactPath,
    type Resolver,
    type XY,
} from "@openmarch/core";
import { DbConnection, schema } from "@/test/base";
import { readTimelineTables } from "@/timeline/timelineRows";
import {
    circleSpots,
    outlineCircle,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { saveShapeRecipeInTransaction } from "../shapeRecipes";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import { walkShapeRound } from "../timelineShapeWalk";

/**
 * A show to walk round a shape in (P5, #1208), on the `marchersAndPages` fixture: twelve marchers
 * placed in a circle at the end of its first move (`placeCircle`), walked round it over the second
 * (`walk`). Shared by the unit tests (`timelineShapeWalk.test.ts`) and the fuzz
 * (`shapeWalkFuzz.test.ts`).
 */

export const N = 12;
export const CENTER = { x: 400, y: 300 };
export const circle = outlineCircle(CENTER, 24, 0);
export const spots = circleSpots(circle, N);

export const resolverOf = async (db: DbConnection): Promise<Resolver> =>
    createResolver((await readTimelineTables(db)).snapshot);

/** The show's moves in order: the circle is placed at the end of the first, walked in the second */
export async function moves(db: DbConnection) {
    const rows = await db
        .select()
        .from(schema.timelines)
        .orderBy(asc(schema.timelines.start_beat))
        .all();
    const [a, b, c] = rows.filter((t) => t.start_beat > 0);
    return { a: a!, b: b!, c: c! };
}

/** Twelve marchers placed in the circle at the end of the first move; the shape's key */
export async function placeCircle(db: DbConnection, radiusInterval = 24) {
    const { a } = await moves(db);
    const members = (await resolverOf(db)).marcherIds().slice(0, N);
    const params = outlineCircle(CENTER, radiusInterval, 0);
    const at = circleSpots(params, N);
    let shapeKey = -1;
    await moveMarchersInTarget({
        db,
        target: { kind: "range", start: a.start_beat, end: a.end_beat },
        moves: members.map((marcherId, i) => ({
            marcherId,
            x: at[i]!.x,
            y: at[i]!.y,
        })),
        keepUnchanged: true,
        afterWrite: async (tx, beat) => {
            shapeKey = await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: {
                    kind: "circle",
                    kindVersion: 2,
                    params: { ...params, spots: N },
                    orderMode: "keep",
                    reverse: false,
                },
                members: members.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: at[i]!.x,
                    y: at[i]!.y,
                })),
            });
        },
    });
    return { shapeKey, members };
}

/**
 * The circle's mark edited as the app edits a shape where it's placed: its members (`members`, in
 * slot order; more or fewer than before adds or takes out) moved onto the spots of `params` where
 * it's placed (`target`: the end of the first move unless said), and its recipe saved over the old
 * one, in one edit
 */
export async function editCircle(
    db: DbConnection,
    shapeKey: number,
    members: readonly number[],
    params: CircleParams,
    target?: TimelineEditTarget,
) {
    const { a } = await moves(db);
    const at = circleSpots(params, members.length);
    await moveMarchersInTarget({
        db,
        target: target ?? {
            kind: "range",
            start: a.start_beat,
            end: a.end_beat,
        },
        moves: members.map((marcherId, i) => ({
            marcherId,
            x: at[i]!.x,
            y: at[i]!.y,
        })),
        keepUnchanged: true,
        afterWrite: async (tx, beat) => {
            await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: {
                    kind: "circle",
                    kindVersion: 2,
                    params: { ...params, spots: members.length },
                    orderMode: "keep",
                    reverse: false,
                },
                members: members.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: at[i]!.x,
                    y: at[i]!.y,
                })),
                replaces: shapeKey,
            });
        },
    });
    return at;
}

/** Walks the circle `count` spots round over the move after it */
export async function walk(db: DbConnection, shapeKey: number, count: number) {
    const { b } = await moves(db);
    return await walkShapeRound({
        db,
        target: { kind: "range", start: b.start_beat, end: b.end_beat },
        shapeKey,
        spots: count,
    });
}

export const links = async (db: DbConnection) =>
    db
        .select()
        .from(schema.timeline_route_sources)
        .orderBy(asc(schema.timeline_route_sources.id))
        .all();

export const routeOf = async (db: DbConnection, routeId: number) =>
    (await db
        .select()
        .from(schema.timeline_routes)
        .where(eq(schema.timeline_routes.id, routeId))
        .get())!;

export const pathOf = async (db: DbConnection, routeId: number) => {
    const raw = (await routeOf(db, routeId)).exact_path;
    return raw === null ? null : (JSON.parse(raw) as ExactPath);
};

export const tables = async (db: DbConnection) => ({
    routes: await db.select().from(schema.timeline_routes).all(),
    lanes: await db.select().from(schema.timeline_lanes).all(),
    links: await links(db),
    assignments: await db.select().from(schema.timeline_assignments).all(),
    destinations: await db
        .select()
        .from(schema.timeline_slot_destinations)
        .all(),
    recipes: await db.select().from(schema.timeline_shape_recipes).all(),
});

/** Where each member is over the walk, sampled */
export async function playback(db: DbConnection, members: readonly number[]) {
    const { b } = await moves(db);
    const r = await resolverOf(db);
    const out: XY[] = [];
    for (const m of members)
        for (let k = 0; k <= 16; k++)
            out.push(
                r.positionAt(
                    m,
                    b.start_beat + ((b.end_beat - b.start_beat) * k) / 16,
                ),
            );
    return out;
}

/** The show's first move, from page 1 */
export async function firstMove(db: DbConnection) {
    return (await db
        .select()
        .from(schema.timelines)
        .orderBy(asc(schema.timelines.start_beat))
        .get())!;
}

/** Twelve marchers placed in the circle on page 1 (their starting spots); the shape's key */
export async function placeCircleAtHome(db: DbConnection) {
    const members = (await resolverOf(db)).marcherIds().slice(0, N);
    let shapeKey = -1;
    await moveMarchersInTarget({
        db,
        target: { kind: "home" },
        moves: members.map((marcherId, i) => ({
            marcherId,
            x: spots[i]!.x,
            y: spots[i]!.y,
        })),
        afterWrite: async (tx, beat) => {
            shapeKey = await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: {
                    kind: "circle",
                    kindVersion: 2,
                    params: { ...circle, spots: N },
                    orderMode: "keep",
                    reverse: false,
                },
                members: members.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: spots[i]!.x,
                    y: spots[i]!.y,
                })),
            });
        },
    });
    return { shapeKey, members };
}
