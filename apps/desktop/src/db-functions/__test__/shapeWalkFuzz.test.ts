import { expect } from "vitest";
import * as fc from "fast-check";
import { and, asc, eq, sql } from "drizzle-orm";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { circleSpots, outlineCircle } from "@/shapes/circle/circleGeometry";
import { performRedo, performUndo, transactionWithHistory } from "../history";
import {
    deleteShapeRecipeInTransaction,
    saveShapeRecipeInTransaction,
} from "../shapeRecipes";
import { walksAreTrue } from "../shapeWalkUpkeep";
import { moveMarchersInTarget } from "../timelineMoves";
import { resizeTimeline } from "../timelineResize";
import { drawRoute } from "../timelineRoutes";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import { unlinkShapeWalks, walkShapeRound } from "../timelineShapeWalk";
import {
    CENTER,
    editCircle,
    links,
    moves,
    N,
    placeCircle,
    resolverOf,
    tables,
    walk,
} from "./shapeWalkShow";

/**
 * **Walks are true** (bean council D3, the staleness guard; P5, #1208), as a property: random
 * sequences of edits on a show whose circle is walked round, each through the app's real write
 * wrapper, mixed with undo and redo. After every step each walk's link still says the path
 * stored on its route (`walksAreTrue`): the upkeep worked it out again, or the link ended. The
 * whole sequence then undoes back to the show it started from and redoes back to where it ended.
 *
 * The edits are the ones a walk reads: a member dragged at the shape's mark, the mark's circle
 * made wider or narrower (with and without its members moving onto it), a member added to it or
 * taken out (P6), a member's end spot dragged where the walk ends, the walk's move or the next
 * made longer or shorter, a path drawn over a member's walk, cuts in the walk (and in its parts),
 * Unlink from shape, the mark deleted, and the walk done again from the mark or from the next
 * page's carried shape.
 *
 * Runs `SHAPE_WALK_FUZZ_RUNS` sequences (default 8, a few seconds) from the seed
 * `SHAPE_WALK_FUZZ_SEED` (default a fixed one; `random` for a new one each run). A failure prints
 * the seed and the sequence.
 */

const RUNS = Number(process.env.SHAPE_WALK_FUZZ_RUNS ?? 8);
const SEED =
    process.env.SHAPE_WALK_FUZZ_SEED === "random"
        ? undefined
        : Number(process.env.SHAPE_WALK_FUZZ_SEED ?? 20261213);

type Step =
    | { kind: "drag"; member: number; dx: number; dy: number }
    | { kind: "reshape"; interval: number; move: boolean }
    | { kind: "members"; more: boolean; interval: number }
    | { kind: "dragEnd"; member: number; dx: number }
    | { kind: "unlink"; link: number }
    | { kind: "retime"; by: number; next: boolean }
    | { kind: "draw"; member: number; next: boolean }
    | { kind: "cut"; at: number; next: boolean }
    | { kind: "deleteMark" }
    | { kind: "walk"; spots: number; next: boolean }
    | { kind: "undo" }
    | { kind: "redo" };

const member = fc.integer({ min: 0, max: N - 1 });
const step: fc.Arbitrary<Step> = fc.oneof(
    {
        weight: 3,
        arbitrary: fc.record({
            kind: fc.constant("drag" as const),
            member,
            dx: fc.constantFrom(0, 0.004, 0.5, 4),
            dy: fc.constantFrom(0, 2, -6),
        }),
    },
    {
        weight: 3,
        arbitrary: fc.record({
            kind: fc.constant("reshape" as const),
            interval: fc.constantFrom(12, 16, 32, 48),
            move: fc.boolean(),
        }),
    },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("members" as const),
            more: fc.boolean(),
            interval: fc.constantFrom(16, 24, 40),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("dragEnd" as const),
            member,
            dx: fc.constantFrom(0, 0.004, 3),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("unlink" as const),
            link: fc.integer({ min: 0, max: 2 * N }),
        }),
    },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("retime" as const),
            by: fc.constantFrom(-3, -1, 1, 2),
            next: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("draw" as const),
            member,
            next: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("cut" as const),
            at: fc.integer({ min: 1, max: 3 }),
            next: fc.boolean(),
        }),
    },
    { weight: 1, arbitrary: fc.constant({ kind: "deleteMark" as const }) },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("walk" as const),
            spots: fc.constantFrom(-5, -1, 2, 7, N, 2 * N + 1),
            next: fc.boolean(),
        }),
    },
    { weight: 2, arbitrary: fc.constant({ kind: "undo" as const }) },
    { weight: 1, arbitrary: fc.constant({ kind: "redo" as const }) },
);

const undoGroups = async (db: DbConnection): Promise<number> =>
    (
        await db
            .select({
                n: sql<number>`COUNT(DISTINCT ${schema.history_undo.history_group})`,
            })
            .from(schema.history_undo)
            .get()
    )?.n ?? 0;

/** The shape's mark now: the circle's own, or null when it's gone */
async function markOf(db: DbConnection, shapeKey: number) {
    const R = schema.timeline_shape_recipes;
    return (
        (await db
            .select({ id: R.id, beat: R.beat })
            .from(R)
            .where(and(eq(R.shape_key, shapeKey), eq(R.kind, "circle")))
            .orderBy(asc(R.beat))
            .get()) ?? null
    );
}

/**
 * Runs one step; a refused edit (it throws) writes nothing. Says what it did, for the failure
 * message.
 */
async function run(
    db: DbConnection,
    s: Step,
    shapeKey: number,
    members: readonly number[],
    extra: number,
    floor: number,
): Promise<string> {
    const { a, b, c } = await moves(db);
    const said = JSON.stringify(s);
    try {
        switch (s.kind) {
            case "drag": {
                const m = members[s.member]!;
                const [x, y] = (await resolverOf(db)).positionAt(m, a.end_beat);
                await moveMarchersInTarget({
                    db,
                    target: {
                        kind: "range",
                        start: a.start_beat,
                        end: a.end_beat,
                    },
                    moves: [{ marcherId: m, x: x + s.dx, y: y + s.dy }],
                    keepUnchanged: true,
                });
                return said;
            }
            case "reshape": {
                const mark = await markOf(db, shapeKey);
                if (!mark) return `${said} (no mark)`;
                const params = outlineCircle(CENTER, s.interval, 0);
                const at = circleSpots(params, N);
                const save = (
                    tx: Parameters<typeof deleteShapeRecipeInTransaction>[0],
                ) =>
                    saveShapeRecipeInTransaction({
                        tx,
                        beat: mark.beat,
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
                        replaces: shapeKey,
                    });
                if (s.move)
                    await moveMarchersInTarget({
                        db,
                        target: {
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
                        afterWrite: async (tx) => {
                            await save(tx);
                        },
                    });
                else
                    await transactionWithHistory(db, "editShape", (tx) =>
                        save(tx),
                    );
                return said;
            }
            case "members": {
                // The circle edited where it's placed with one more member, or one fewer
                if (!(await markOf(db, shapeKey))) return `${said} (no mark)`;
                await editCircle(
                    db,
                    shapeKey,
                    s.more ? [...members, extra] : members.slice(1),
                    outlineCircle(CENTER, s.interval, 0),
                );
                return said;
            }
            case "dragEnd": {
                const m = members[s.member]!;
                const [x, y] = (await resolverOf(db)).positionAt(m, b.end_beat);
                await moveMarchersInTarget({
                    db,
                    target: {
                        kind: "range",
                        start: b.start_beat,
                        end: b.end_beat,
                    },
                    moves: [{ marcherId: m, x: x + s.dx, y: y + 1 }],
                    keepUnchanged: true,
                });
                return said;
            }
            case "unlink": {
                const rows = await links(db);
                if (rows.length === 0) return `${said} (no links)`;
                const routeId = rows[s.link % rows.length]!.route_id;
                await unlinkShapeWalks({ db, routeIds: [routeId] });
                return said;
            }
            case "retime": {
                const move = s.next ? c : b;
                await resizeTimeline({
                    db,
                    timelineId: move.id,
                    start: move.start_beat,
                    end: move.end_beat + s.by,
                });
                return said;
            }
            case "draw":
                await drawRoute({
                    db,
                    timelineId: (s.next ? c : b).id,
                    marcherId: members[s.member]!,
                    points: [{ at: [CENTER.x + 5, CENTER.y - 5] }],
                });
                return said;
            case "cut": {
                // the walk's move, or the next: its second part once the walk is cut
                const move = s.next ? c : b;
                if (move.end_beat - move.start_beat <= s.at)
                    return `${said} (too short)`;
                await splitTimelineAtBeat({
                    db,
                    timelineId: move.id,
                    beat: move.start_beat + s.at,
                });
                return said;
            }
            case "deleteMark":
                if (!(await markOf(db, shapeKey))) return `${said} (no mark)`;
                await transactionWithHistory(db, "deleteShape", (tx) =>
                    deleteShapeRecipeInTransaction(tx, shapeKey),
                );
                return said;
            case "walk": {
                const move = s.next ? c : b;
                const done = await walkShapeRound({
                    db,
                    target: {
                        kind: "range",
                        start: move.start_beat,
                        end: move.end_beat,
                    },
                    shapeKey,
                    spots: s.spots,
                });
                return `${said} (${done.walking.length} walking)`;
            }
            case "undo":
                // never past the show the run started from
                if ((await undoGroups(db)) <= floor) return `${said} (none)`;
                await performUndo(db);
                return said;
            case "redo":
                await performRedo(db);
                return said;
        }
    } catch (error) {
        return `${said} (refused: ${(error as Error).message.slice(0, 80)})`;
    }
}

describeDbTests("Walks are true (property)", (it) => {
    it(
        "after every edit, undo and redo, each walk's link says the path on its route",
        { timeout: Math.max(60_000, RUNS * 20_000) },
        async ({ db, marchersAndPages: _ }) => {
            const { shapeKey, members } = await placeCircle(db);
            const extra = (await resolverOf(db)).marcherIds()[N]!;
            const walked = await walk(db, shapeKey, 3);
            expect(walked.walking).toHaveLength(N);
            expect(await walksAreTrue(db)).toEqual([]);
            const start = await tables(db);
            const startGroups = await undoGroups(db);
            await fc.assert(
                fc.asyncProperty(
                    fc.array(step, { minLength: 1, maxLength: 8 }),
                    async (steps) => {
                        const done: string[] = [];
                        try {
                            for (const s of steps) {
                                done.push(
                                    await run(
                                        db,
                                        s,
                                        shapeKey,
                                        members,
                                        extra,
                                        startGroups,
                                    ),
                                );
                                expect(
                                    await walksAreTrue(db),
                                    `after ${done.join(", ")}`,
                                ).toEqual([]);
                            }
                            const end = await tables(db);
                            let undone = 0;
                            for (
                                ;
                                (await undoGroups(db)) > startGroups &&
                                undone < 2 * steps.length + 2;
                                undone++
                            )
                                await performUndo(db);
                            expect(
                                await tables(db),
                                `undo all of ${done.join(", ")}`,
                            ).toEqual(start);
                            for (let i = 0; i < undone; i++)
                                await performRedo(db);
                            expect(
                                await tables(db),
                                `redo all of ${done.join(", ")}`,
                            ).toEqual(end);
                            expect(
                                await walksAreTrue(db),
                                `redo all of ${done.join(", ")}`,
                            ).toEqual([]);
                        } finally {
                            // back to the show this run started from, for the next run
                            for (
                                let i = 0;
                                i < 2 * steps.length + 2 &&
                                (await undoGroups(db)) > startGroups;
                                i++
                            )
                                await performUndo(db).catch(() => undefined);
                        }
                    },
                ),
                { numRuns: RUNS, seed: SEED, endOnFailure: true },
            );
        },
    );
});
