import { appendFileSync } from "node:fs";
import { expect } from "vitest";
import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { circleSpots, outlineCircle } from "@/shapes/circle/circleGeometry";
import { createMarchers } from "../marcher";
import { performUndo } from "../history";
import { saveShapeRecipeInTransaction } from "../shapeRecipes";
import {
    keepLinkedWalksTrueInTransaction,
    walksAreTrue,
} from "../shapeWalkUpkeep";
import { moveMarchersInTarget } from "../timelineMoves";
import { walkShapeRound } from "../timelineShapeWalk";
import { resolverOf } from "./shapeWalkShow";

/**
 * **What walks cost** (P5, #1208), a benchmark, not a test: 200 members walk a lap of a 200-spot
 * circle on each of 4 pages. It reports the stored path per member and in all, an unrelated drag
 * before and after the walks, a reshape of the circle (and the undo it stores), and the walk
 * upkeep on an edit no walk reads. Opt-in: `SHAPE_WALK_BENCH=1`; the numbers go to
 * `SHAPE_WALK_BENCH_OUT` (a file) or stdout.
 */

const ON = process.env.SHAPE_WALK_BENCH === "1";
const OUT = process.env.SHAPE_WALK_BENCH_OUT;
const M = 200;
const PAGES = 4;
const CENTER = { x: 400, y: 300 };

const say = (line: string) =>
    OUT ? appendFileSync(OUT, `${line}\n`) : process.stdout.write(`${line}\n`);

async function timed<T>(f: () => Promise<T>): Promise<[T, number]> {
    const t = performance.now();
    const out = await f();
    return [out, performance.now() - t];
}

const movesOf = async (db: DbConnection) =>
    (
        await db
            .select()
            .from(schema.timelines)
            .orderBy(asc(schema.timelines.start_beat))
            .all()
    ).filter((t) => t.start_beat > 0);

/** Bytes of undo the latest edit stored */
async function lastUndoBytes(db: DbConnection): Promise<number> {
    const U = schema.history_undo;
    const last = await db
        .select({ group: U.history_group })
        .from(U)
        .orderBy(desc(U.history_group))
        .limit(1)
        .get();
    if (!last) return 0;
    const row = await db
        .select({ n: sql<number>`SUM(LENGTH(${U.sql}))` })
        .from(U)
        .where(eq(U.history_group, last.group))
        .get();
    return row?.n ?? 0;
}

describeDbTests("What walks cost (benchmark)", (it) => {
    it.skipIf(!ON)(
        `${M} members walk a lap of a ${M}-spot circle on each of ${PAGES} pages`,
        { timeout: 600_000 },
        async ({ db, marchersAndPages: _ }) => {
            const have = (await resolverOf(db)).marcherIds().length;
            await createMarchers({
                db,
                newMarchers: Array.from({ length: M + 6 - have }, (_, i) => ({
                    section: "Trumpet",
                    drill_prefix: "B",
                    drill_order: 100 + i,
                })),
            });
            const everyone = (await resolverOf(db)).marcherIds();
            const members = everyone.slice(0, M);
            const outsider = everyone[M]!;
            const [a, b] = await movesOf(db);
            const drag = async () =>
                (
                    await timed(async () => {
                        const r = await resolverOf(db);
                        const [x, y] = r.positionAt(outsider, b!.end_beat);
                        await moveMarchersInTarget({
                            db,
                            target: {
                                kind: "range",
                                start: b!.start_beat,
                                end: b!.end_beat,
                            },
                            moves: [{ marcherId: outsider, x: x + 1, y }],
                            keepUnchanged: true,
                        });
                    })
                )[1];

            // The circle on a's end
            const params = outlineCircle(CENTER, 4, 0);
            const at = circleSpots(params, M);
            const recipe = (interval: number) => ({
                kind: "circle",
                kindVersion: 2,
                params: { ...outlineCircle(CENTER, interval, 0), spots: M },
                orderMode: "keep",
                reverse: false,
            });
            let shapeKey = -1;
            await moveMarchersInTarget({
                db,
                target: {
                    kind: "range",
                    start: a!.start_beat,
                    end: a!.end_beat,
                },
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
                        recipe: recipe(4),
                        members: members.map((marcherId, i) => ({
                            marcherId,
                            slot: i,
                            x: at[i]!.x,
                            y: at[i]!.y,
                        })),
                    });
                },
            });
            const dragBefore = [await drag(), await drag(), await drag()];

            // A lap on each of the next pages
            const walkTimes: number[] = [];
            for (let p = 1; p <= PAGES; p++) {
                const move = (await movesOf(db))[p]!;
                const [done, ms] = await timed(() =>
                    walkShapeRound({
                        db,
                        target: {
                            kind: "range",
                            start: move.start_beat,
                            end: move.end_beat,
                        },
                        shapeKey,
                        spots: M,
                    }),
                );
                expect(done.walking).toHaveLength(M);
                walkTimes.push(ms);
            }
            const links = await db
                .select({ routeId: schema.timeline_route_sources.route_id })
                .from(schema.timeline_route_sources)
                .all();
            expect(links).toHaveLength(M * PAGES);
            const sizes = (
                await db
                    .select({
                        n: sql<number>`LENGTH(${schema.timeline_routes.exact_path})`,
                    })
                    .from(schema.timeline_routes)
                    .where(
                        inArray(
                            schema.timeline_routes.id,
                            links.map((l) => l.routeId),
                        ),
                    )
                    .all()
            ).map((r) => r.n);
            const total = sizes.reduce((s, n) => s + n, 0);
            const dragAfter = [await drag(), await drag(), await drag()];

            // The walk upkeep on an edit no walk reads
            const idle: number[] = [];
            for (let i = 0; i < 5; i++)
                idle.push(
                    (
                        await timed(() =>
                            db.transaction((tx) =>
                                keepLinkedWalksTrueInTransaction(tx, -1),
                            ),
                        )
                    )[1],
                );

            // The circle made wider on its own page, its members moved onto the new spots as the
            // app moves them, in one edit: every walk worked out again, none ended
            const wider = circleSpots(outlineCircle(CENTER, 5, 0), M);
            const [, reshape] = await timed(() =>
                moveMarchersInTarget({
                    db,
                    target: {
                        kind: "range",
                        start: a!.start_beat,
                        end: a!.end_beat,
                    },
                    moves: members.map((marcherId, i) => ({
                        marcherId,
                        x: wider[i]!.x,
                        y: wider[i]!.y,
                    })),
                    keepUnchanged: true,
                    afterWrite: async (tx, beat) => {
                        await saveShapeRecipeInTransaction({
                            tx,
                            beat,
                            recipe: recipe(5),
                            members: members.map((marcherId, i) => ({
                                marcherId,
                                slot: i,
                                x: wider[i]!.x,
                                y: wider[i]!.y,
                            })),
                            replaces: shapeKey,
                        });
                    },
                }),
            );
            expect(
                await db
                    .select({ routeId: schema.timeline_route_sources.route_id })
                    .from(schema.timeline_route_sources)
                    .all(),
            ).toHaveLength(M * PAGES);
            const reshapeUndo = await lastUndoBytes(db);
            expect(await walksAreTrue(db)).toEqual([]);
            const [, undo] = await timed(() => performUndo(db));

            const median = (xs: number[]) =>
                [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!;
            const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
            say(
                [
                    `walks: ${M} members x ${PAGES} pages, one lap of ${M} spots each`,
                    `path per member: ${kb(median(sizes))} (max ${kb(Math.max(...sizes))})`,
                    `stored in all: ${kb(total)}`,
                    `walk writes: ${walkTimes.map((t) => t.toFixed(0)).join(", ")} ms`,
                    `unrelated drag: ${median(dragBefore).toFixed(0)} ms before the walks, ${median(dragAfter).toFixed(0)} ms after`,
                    `idle walk upkeep: ${median(idle).toFixed(1)} ms`,
                    `reshape: ${reshape.toFixed(0)} ms, undo stored ${kb(reshapeUndo)}; its undo ${undo.toFixed(0)} ms`,
                ].join("\n"),
            );
        },
    );
});
