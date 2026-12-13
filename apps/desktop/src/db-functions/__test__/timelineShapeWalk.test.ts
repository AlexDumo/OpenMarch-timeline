import { expect } from "vitest";
import { asc, eq, sql } from "drizzle-orm";
import {
    createResolver,
    exactPieces,
    type ExactPath,
    type Resolver,
    type XY,
} from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { readTimelineTables } from "@/timeline/timelineRows";
import {
    circleSpots,
    outlineCircle,
    radiusOf,
} from "@/shapes/circle/circleGeometry";
import {
    performRedo,
    performUndo,
    resetTimelineChangeLog,
    transactionWithHistory,
} from "../history";
import {
    deleteShapeRecipeInTransaction,
    saveShapeRecipeInTransaction,
} from "../shapeRecipes";
import { moveMarchersInTarget } from "../timelineMoves";
import { drawRoute } from "../timelineRoutes";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import { walksAreTrue, SHAPE_WALK_ROLE } from "../shapeWalkUpkeep";
import { walkShapeRound } from "../timelineShapeWalk";

/**
 * Walking round a shape, the data (bean council D3, P5; #1208): twelve marchers placed in a
 * circle at the end of one move walk round it over the next (`walkShapeRound`), each landing the
 * same number of spots on, along the circle's own arcs (an exact path), linked to the shape. The
 * links come back with undo and redo; an edit of the shape's mark, or of a member's rows, works the
 * walks out again in the same edit (`keepLinkedWalksTrueInTransaction`); `walksAreTrue` finds a
 * stale path; a path drawn over a walk, a cut and the shape's mark going end the link and keep
 * the route.
 */

const N = 12;
const CENTER = { x: 400, y: 300 };
const circle = outlineCircle(CENTER, 24, 0);
const spots = circleSpots(circle, N);

const resolverOf = async (db: DbConnection): Promise<Resolver> =>
    createResolver((await readTimelineTables(db)).snapshot);

const near = (a: XY, b: { x: number; y: number }, tol = 1e-9) =>
    Math.hypot(a[0] - b.x, a[1] - b.y) <= tol;

/** The show's moves in order: the circle is placed at the end of the first, walked in the second */
async function moves(db: DbConnection) {
    const rows = await db
        .select()
        .from(schema.timelines)
        .orderBy(asc(schema.timelines.start_beat))
        .all();
    const [a, b, c] = rows.filter((t) => t.start_beat > 0);
    return { a: a!, b: b!, c: c! };
}

/** Twelve marchers placed in the circle at the end of the first move; the shape's key */
async function placeCircle(db: DbConnection, radiusInterval = 24) {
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

/** Walks the circle `count` spots round over the move after it */
async function walk(db: DbConnection, shapeKey: number, count: number) {
    const { b } = await moves(db);
    return await walkShapeRound({
        db,
        target: { kind: "range", start: b.start_beat, end: b.end_beat },
        shapeKey,
        spots: count,
    });
}

const links = async (db: DbConnection) =>
    db
        .select()
        .from(schema.timeline_route_sources)
        .orderBy(asc(schema.timeline_route_sources.id))
        .all();

const routeOf = async (db: DbConnection, routeId: number) =>
    (await db
        .select()
        .from(schema.timeline_routes)
        .where(eq(schema.timeline_routes.id, routeId))
        .get())!;

const pathOf = async (db: DbConnection, routeId: number) => {
    const raw = (await routeOf(db, routeId)).exact_path;
    return raw === null ? null : (JSON.parse(raw) as ExactPath);
};

const tables = async (db: DbConnection) => ({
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
async function playback(db: DbConnection, members: readonly number[]) {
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

describeDbTests("Walk round a shape: the data", (it) => {
    it("each member lands 3 spots on, along the circle's own arcs, with a link to the shape", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        expect(done.straight).toEqual([]);
        expect(done.walking.map((w) => w.marcherId).sort()).toEqual(
            [...members].sort(),
        );
        const { b } = await moves(db);
        const r = await resolverOf(db);
        const radius = radiusOf(circle, N);
        members.forEach((m, i) => {
            expect(near(r.positionAt(m, b.start_beat), spots[i]!)).toBe(true);
            expect(
                near(r.positionAt(m, b.end_beat), spots[(i + 3) % N]!, 1e-6),
            ).toBe(true);
            // Round the circle all the way, never across it
            for (let k = 1; k < 32; k++) {
                const p = r.positionAt(
                    m,
                    b.start_beat + ((b.end_beat - b.start_beat) * k) / 32,
                );
                expect(
                    Math.abs(
                        Math.hypot(p[0] - CENTER.x, p[1] - CENTER.y) - radius,
                    ),
                ).toBeLessThan(1e-6);
            }
        });
        for (const { routeId } of done.walking) {
            const path = (await pathOf(db, routeId))!;
            // Three arcs, two keys: the circle's own, at an even pace
            expect(path.shapes.map((s) => s.kind)).toEqual([
                "arc",
                "arc",
                "arc",
            ]);
            expect(path.keys).toHaveLength(2);
        }
        const rows = await links(db);
        expect(rows).toHaveLength(N);
        for (const row of rows) {
            expect(row.kind).toBe("recipe");
            expect(JSON.parse(row.data!)).toEqual({
                v: 1,
                shapeKey,
                role: SHAPE_WALK_ROLE,
                spots: 3,
            });
        }
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("a lap lands everyone where they stood, having gone all the way round; a negative count goes the other way", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const lap = await walk(db, shapeKey, N);
        const { b } = await moves(db);
        let r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(near(r.positionAt(m, b.end_beat), spots[i]!, 1e-6)).toBe(
                true,
            ),
        );
        // Halfway, each is across the circle from where it started
        members.forEach((m, i) =>
            expect(
                near(
                    r.positionAt(m, (b.start_beat + b.end_beat) / 2),
                    spots[(i + N / 2) % N]!,
                    1e-6,
                ),
            ).toBe(true),
        );
        const path = (await pathOf(db, lap.walking[0]!.routeId))!;
        expect(exactPieces(path)).toHaveLength(N);

        await performUndo(db);
        await walk(db, shapeKey, -2);
        r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(
                near(
                    r.positionAt(m, b.end_beat),
                    spots[(i - 2 + N) % N]!,
                    1e-6,
                ),
            ).toBe(true),
        );
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("link rows survive undo and redo, with the same ids", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        const before = await tables(db);
        await walk(db, shapeKey, 5);
        const after = await tables(db);
        expect(after.links).toHaveLength(N);

        await performUndo(db);
        expect(await tables(db)).toEqual(before);
        await performRedo(db);
        expect(await tables(db)).toEqual(after);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("editing the start mark works the walks out again in the same edit", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const walked = await tables(db);
        const mark = (await db
            .select()
            .from(schema.timeline_shape_recipes)
            .where(eq(schema.timeline_shape_recipes.id, shapeKey))
            .get())!;
        // The circle on the walk's first count twice as wide, only as a shape (nobody moves)
        const bigger = outlineCircle(CENTER, 48, 0);
        const at = circleSpots(bigger, N);
        await transactionWithHistory(db, "editShape", (tx) =>
            saveShapeRecipeInTransaction({
                tx,
                beat: mark.beat,
                recipe: {
                    kind: "circle",
                    kindVersion: 2,
                    params: { ...bigger, spots: N },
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
            }),
        );
        expect(await walksAreTrue(db)).toEqual([]);
        const path = (await pathOf(db, done.walking[0]!.routeId))!;
        // Its middle arcs run round the bigger circle now
        const middle = exactPieces(path)![1]!;
        expect(middle.circle!.radius).toBeCloseTo(radiusOf(bigger, N), 9);
        // One undo step takes the mark and the walks back together
        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("a member's row changed works its walk out again; the others are left alone", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const [one, two] = done.walking;
        // Both paths stale (straight across), written around the upkeep
        const ticks = await moveTicks(db);
        const straight = (from: XY, to: XY): ExactPath => ({
            v: 1,
            from,
            shapes: [{ kind: "points", points: [to] }],
            keys: [
                { tick: 0, u: 0 },
                { tick: ticks, u: 1 },
            ],
        });
        for (const w of [one!, two!]) {
            const path = (await pathOf(db, w.routeId))!;
            const last = path.shapes.at(-1)!;
            const end = last.kind === "points" ? last.points.at(-1)! : last.to;
            await db
                .update(schema.timeline_routes)
                .set({
                    exact_path: JSON.stringify(straight(path.from, end)),
                })
                .where(eq(schema.timeline_routes.id, w.routeId))
                .run();
        }
        // Writes around the wrapper are forgotten, as when a file opens
        await resetTimelineChangeLog(db);
        expect(
            (await walksAreTrue(db)).map((u) => [u.marcherId, u.problem]),
        ).toEqual([
            [one!.marcherId, "stale"],
            [two!.marcherId, "stale"],
        ]);
        // An edit touching only the first's row
        const row = (await db
            .select()
            .from(schema.timeline_assignments)
            .where(eq(schema.timeline_assignments.marcher_id, one!.marcherId))
            .orderBy(asc(schema.timeline_assignments.end_beat))
            .all())!.at(-1)!;
        await transactionWithHistory(db, "touchRow", (tx) =>
            tx
                .update(schema.timeline_assignments)
                .set({ layer: sql`${schema.timeline_assignments.layer}` })
                .where(eq(schema.timeline_assignments.id, row.id))
                .run(),
        );
        expect(
            (await walksAreTrue(db)).map((u) => [u.marcherId, u.problem]),
        ).toEqual([[two!.marcherId, "stale"]]);
        expect(members).toContain(one!.marcherId);
    });

    it("walksAreTrue finds a deliberately stale path", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const routeId = done.walking[4]!.routeId;
        const path = (await pathOf(db, routeId))!;
        const bent: ExactPath = {
            ...path,
            shapes: path.shapes.map((s) =>
                s.kind === "arc" ? { ...s, bend: s.bend * 0.9 } : s,
            ),
        };
        await db
            .update(schema.timeline_routes)
            .set({ exact_path: JSON.stringify(bent) })
            .where(eq(schema.timeline_routes.id, routeId))
            .run();
        expect(await walksAreTrue(db)).toEqual([
            {
                routeId,
                marcherId: done.walking[4]!.marcherId,
                problem: "stale",
            },
        ]);
    });

    it("a second walk starts from where the first left each member, on a count the shape only carries", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { c } = await moves(db);
        const second = await walkShapeRound({
            db,
            target: { kind: "range", start: c.start_beat, end: c.end_beat },
            shapeKey,
            spots: 2,
        });
        expect(second.straight).toEqual([]);
        const r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(
                near(r.positionAt(m, c.end_beat), spots[(i + 5) % N]!, 1e-6),
            ).toBe(true),
        );
        expect(await links(db)).toHaveLength(2 * N);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("a path drawn over a walk, a cut, and the shape's mark going end the links and keep the routes as they play", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const { b } = await moves(db);

        // A path drawn over one member's walk: its link goes, the drawn path stays
        await drawRoute({
            db,
            timelineId: b.id,
            marcherId: done.walking[0]!.marcherId,
            points: [{ at: [CENTER.x, CENTER.y] }],
        });
        expect(await links(db)).toHaveLength(N - 1);
        expect(await pathOf(db, done.walking[0]!.routeId)).toBeNull();
        expect(await walksAreTrue(db)).toEqual([]);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);

        // The shape's mark deleted: every link ends, playback stays the same
        const played = await playback(db, members);
        await transactionWithHistory(db, "deleteShape", (tx) =>
            deleteShapeRecipeInTransaction(tx, shapeKey),
        );
        expect(await links(db)).toEqual([]);
        expect(await playback(db, members)).toEqual(played);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db)).toEqual([]);

        // Split at a count inside the walk: both halves play as before, unlinked
        await splitTimelineAtBeat({
            db,
            timelineId: b.id,
            beat: b.start_beat + 2,
        });
        expect(await links(db)).toEqual([]);
        expect(await walksAreTrue(db)).toEqual([]);
    });
});

/** The walk's move's length in ticks */
async function moveTicks(db: DbConnection): Promise<number> {
    const { b } = await moves(db);
    return (b.end_beat - b.start_beat) * 480;
}
