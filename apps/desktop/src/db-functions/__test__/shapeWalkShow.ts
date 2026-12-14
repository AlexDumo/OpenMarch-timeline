import { expect } from "vitest";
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
    radiusOf,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { boxMembershipEdit } from "@/shapes/placed/boxMembership";
import { onShapeWalkReport, type WalkUpkeep } from "../shapeWalkUpkeep";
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

/** Whether `a` is within `tol` of `b` */
export const near = (a: XY, b: { x: number; y: number }, tol = 1e-6) =>
    Math.hypot(a[0] - b.x, a[1] - b.y) <= tol;

/**
 * Every member goes round the circle over `span`, never across it, from its listed spot at the
 * start to the one `k` on at the end
 */
export function expectRoundTheCircle(
    r: Awaited<ReturnType<typeof resolverOf>>,
    members: readonly number[],
    span: { start: number; end: number },
    k: number,
) {
    const radius = radiusOf(circle, N);
    members.forEach((m, i) => {
        expect(near(r.positionAt(m, span.start), spots[i]!, 1e-6)).toBe(true);
        expect(
            near(
                r.positionAt(m, span.end),
                spots[(((i + k) % N) + N) % N]!,
                1e-6,
            ),
        ).toBe(true);
        for (let j = 1; j < 32; j++) {
            const p = r.positionAt(
                m,
                span.start + ((span.end - span.start) * j) / 32,
            );
            expect(
                Math.abs(Math.hypot(p[0] - CENTER.x, p[1] - CENTER.y) - radius),
            ).toBeLessThan(1e-6);
        }
    });
}

/** What the walk upkeep reported over `edit`, as its listeners hear it once the edit commits */
export async function reported(
    edit: () => Promise<unknown>,
): Promise<WalkUpkeep> {
    const out = {
        rewritten: [] as number[],
        endsMoved: [] as number[],
        joined: [] as WalkUpkeep["joined"][number][],
        straight: [] as WalkUpkeep["straight"][number][],
        ended: [] as WalkUpkeep["ended"][number][],
        marks: [] as number[],
    };
    const stop = onShapeWalkReport((did) => {
        out.rewritten.push(...did.rewritten);
        out.endsMoved.push(...did.endsMoved);
        out.joined.push(...did.joined);
        out.straight.push(...did.straight);
        out.ended.push(...did.ended);
        out.marks.push(...did.marks);
    });
    try {
        await edit();
        return out;
    } finally {
        stop();
    }
}

/** Each member lands `count` spots on round `params`, along it all the way */
export async function expectWalkRound(
    db: DbConnection,
    members: readonly number[],
    params: CircleParams,
    count: number,
) {
    const { b } = await moves(db);
    const r = await resolverOf(db);
    const at = circleSpots(params, members.length);
    const radius = radiusOf(params, members.length);
    members.forEach((m, i) => {
        expect(near(r.positionAt(m, b.start_beat), at[i]!)).toBe(true);
        expect(
            near(
                r.positionAt(m, b.end_beat),
                at[(i + count) % members.length]!,
            ),
        ).toBe(true);
        for (let k = 1; k < 16; k++) {
            const p = r.positionAt(
                m,
                b.start_beat + ((b.end_beat - b.start_beat) * k) / 16,
            );
            expect(
                Math.abs(
                    Math.hypot(p[0] - params.center.x, p[1] - params.center.y) -
                        radius,
                ),
            ).toBeLessThan(1e-6);
        }
    });
}

/** `marcherId` walks the move straight, from where it starts to where it ends */
export async function expectStraight(db: DbConnection, marcherId: number) {
    const { b } = await moves(db);
    const r = await resolverOf(db);
    const A = r.positionAt(marcherId, b.start_beat);
    const B = r.positionAt(marcherId, b.end_beat);
    for (let k = 1; k < 8; k++) {
        const f = k / 8;
        const p = r.positionAt(
            marcherId,
            b.start_beat + (b.end_beat - b.start_beat) * f,
        );
        expect(
            near(p, {
                x: A[0] + (B[0] - A[0]) * f,
                y: A[1] + (B[1] - A[1]) * f,
            }),
        ).toBe(true);
    }
}

/**
 * A drag of `moves` at count `beat` as the canvas writes it: the moves through `target` with the
 * placed shapes kept true (`boxMembershipEdit`, which saves a mark of a shape a member leaves).
 * The members who left a shape.
 */
export async function dragAsCanvas(
    db: DbConnection,
    target: TimelineEditTarget,
    beat: number,
    moves: { marcherId: number; x: number; y: number }[],
) {
    const r = await resolverOf(db);
    const membership = boxMembershipEdit({
        moves,
        beat,
        positionOf: (id, at) => {
            const [x, y] = r.positionAt(id, at ?? beat);
            return { x, y };
        },
        // As the app's drag reads them: how long each dragged marcher stands where it lands
        spansOf: (id) => r.spanInfos(id),
    });
    await moveMarchersInTarget({
        db,
        target,
        moves,
        afterWrite: membership.afterWrite,
    });
    return membership.leaves.flatMap((l) => l.left);
}
