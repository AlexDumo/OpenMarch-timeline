import { afterEach, expect } from "vitest";
import { desc, eq, sql } from "drizzle-orm";
import { type DbConnection, describeDbTests, schema } from "@/test/base";
import { readShowTiming } from "@/timeline/showTiming";
import {
    resolverSpans,
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { createBeats } from "@/db-functions/beat";
import { createMarchers } from "@/db-functions/marcher";
import {
    performRedo,
    performUndo,
    transactionWithHistory,
} from "@/db-functions/history";
import { createLastPage, deletePages } from "@/db-functions/page";
import { moveMarchersInTarget } from "@/db-functions/timelineMoves";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import {
    readAllShapeRecipes,
    saveShapeRecipeInTransaction,
} from "@/db-functions/shapeRecipes";
import { circleSpots, outlineCircle } from "../circle/circleGeometry";
import { boxMembershipEdit } from "../placed/boxMembership";
import { standsUntil } from "../placed/dragJudge";

/**
 * **What the membership rule costs** (`membership-rule.md`, G1): 200 members in a circle with 20
 * marks of one shape (counts 9 to 161), everyone Held throughout, dragged whole at count 89 with
 * the start flag before the hold. The drag moves the whole hold, so every mark is reached and
 * moves with its marchers (rule 2): 20 marks moved in place, none added. Checks that, and that
 * one undo gives the marks back exactly. Set `MEMBERSHIP_COST_OUT=1` to print the times.
 */

afterEach(() => stopTimelineResolver());

const M = Number(process.env.MEMBERSHIP_COST_MEMBERS ?? 200);
const MARKS = 20;
const B = 9 + 8 * 10;
const D = { x: 30, y: 10 };
const CENTER = { x: 400, y: 300 };
const resolver = () => useTimelineResolverStore.getState().resolver!;

async function timed<T>(f: () => Promise<T>): Promise<[T, number]> {
    const t = performance.now();
    const out = await f();
    return [out, performance.now() - t];
}

/** Bytes and rows of undo the latest edit stored */
async function lastUndo(db: DbConnection) {
    const U = schema.history_undo;
    const last = await db
        .select({ group: U.history_group })
        .from(U)
        .orderBy(desc(U.history_group))
        .limit(1)
        .get();
    if (!last) return { bytes: 0, rows: 0 };
    const row = await db
        .select({
            bytes: sql<number>`SUM(LENGTH(${U.sql}))`,
            rows: sql<number>`COUNT(*)`,
        })
        .from(U)
        .where(eq(U.history_group, last.group))
        .get();
    return { bytes: row?.bytes ?? 0, rows: row?.rows ?? 0 };
}

describeDbTests("What the membership rule costs (G1)", (it) => {
    it(
        `${M} members × ${MARKS} marks, all Held, dragged whole from before the hold: every mark moves in place, none added`,
        { timeout: 600_000 },
        async ({ db, marchersAndPages: _ }) => {
            // Pages 1–22 of 8 counts
            const all = [...(await readShowTiming(db)).pages].sort(
                (a, b) => a.order - b.order,
            );
            await deletePages({
                db,
                pageIds: new Set(
                    all.filter((p) => p.order >= 2).map((p) => p.id),
                ),
            });
            await createBeats({
                db,
                newBeats: Array.from({ length: 8 * 22 }, () => ({
                    duration: 0.5,
                    include_in_measure: true,
                })),
            });
            for (let i = 0; i < 21; i++)
                await createLastPage({ db, newPageCounts: 8 });
            await startTimelineResolver(db);
            const have = resolver().marcherIds().length;
            if (have < M)
                await createMarchers({
                    db,
                    newMarchers: Array.from({ length: M - have }, (_, i) => ({
                        section: "Trumpet",
                        drill_prefix: "B",
                        drill_order: 100 + i,
                    })),
                });
            await timelineResolverSettled();
            const ids = resolver().marcherIds().slice(0, M);

            // The circle placed on page 1, and its 19 later marks
            const recipe = {
                kind: "circle",
                kindVersion: 2,
                params: { ...outlineCircle(CENTER, 4, 0), spots: M },
                orderMode: "keep",
                reverse: false,
            };
            const at = circleSpots(outlineCircle(CENTER, 4, 0), M);
            const members = ids.map((marcherId, i) => ({
                marcherId,
                slot: i,
                x: at[i]!.x,
                y: at[i]!.y,
            }));
            let shapeKey = -1;
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 1, end: 9 },
                moves: members.map(({ marcherId, x, y }) => ({
                    marcherId,
                    x,
                    y,
                })),
                afterWrite: async (tx, beat) => {
                    shapeKey = await saveShapeRecipeInTransaction({
                        tx,
                        beat,
                        recipe,
                        members,
                    });
                },
            });
            await transactionWithHistory(db, "marks", async (tx) => {
                for (let i = 1; i < MARKS; i++)
                    await saveShapeRecipeInTransaction({
                        tx,
                        beat: 9 + 8 * i,
                        recipe,
                        members,
                        shapeKey,
                    });
            });
            for (let s = 9; s < 9 + 8 * MARKS; s += 8)
                await holdFromPreviousPage({
                    db,
                    pageBox: { start: s, end: s + 8 },
                    marcherIds: ids,
                });
            await timelineResolverSettled();
            const before = await readAllShapeRecipes(db);
            expect(before).toHaveLength(MARKS);
            const moves = ids.map((marcherId) => {
                const [x, y] = resolver().positionAt(marcherId, B);
                return { marcherId, x: x + D.x, y: y + D.y };
            });
            const target = { kind: "range", start: 1, end: B } as const;

            // The same drag with no shape upkeep, then undone: what the write alone costs
            const [, bare] = await timed(() =>
                moveMarchersInTarget({ db, target, moves }),
            );
            const bareUndo = await lastUndo(db);
            expect((await performUndo(db)).success).toBe(true);
            await timelineResolverSettled();

            // The drag, its upkeep timed on its own
            let upkeep = 0;
            const membership = boxMembershipEdit({
                moves,
                beat: B,
                positionOf: (id, b = B) => {
                    const [x, y] = resolver().positionAt(id, b);
                    return { x, y };
                },
                standsUntil: (id) =>
                    standsUntil(resolverSpans(resolver(), id), B),
            });
            const [, drag] = await timed(() =>
                moveMarchersInTarget({
                    db,
                    target,
                    moves,
                    afterWrite: async (...args) => {
                        const [out, ms] = await timed(() =>
                            membership.afterWrite(...args),
                        );
                        upkeep += ms;
                        return out;
                    },
                }),
            );
            const undoSize = await lastUndo(db);
            await timelineResolverSettled();
            const after = await readAllShapeRecipes(db);
            // Every mark moved with its marchers, in place: same ids, no mark added
            expect(after.map((r) => [r.id, r.beat])).toEqual(
                before.map((r) => [r.id, r.beat]),
            );
            after.forEach((r, i) =>
                r.members.forEach((m, k) => {
                    const was = before[i]!.members[k]!;
                    expect(m.marcherId).toBe(was.marcherId);
                    expect(m.x).toBeCloseTo(was.x + D.x, 9);
                    expect(m.y).toBeCloseTo(was.y + D.y, 9);
                }),
            );

            const [undo, undoMs] = await timed(() => performUndo(db));
            expect(undo.success).toBe(true);
            expect(await readAllShapeRecipes(db)).toEqual(before);
            const [redo, redoMs] = await timed(() => performRedo(db));
            expect(redo.success).toBe(true);
            expect(await readAllShapeRecipes(db)).toEqual(after);

            if (process.env.MEMBERSHIP_COST_OUT)
                process.stdout.write(
                    [
                        `G1: ${M} members × ${MARKS} marks, all Held, dragged whole at ${B} from count 1`,
                        `  drag, no shape upkeep: ${bare.toFixed(0)} ms`,
                        `  drag with the membership rule: ${drag.toFixed(0)} ms (upkeep ${upkeep.toFixed(0)} ms)`,
                        `  undo stored by the drag: ${undoSize.rows} statements, ${(undoSize.bytes / 1024).toFixed(0)} KiB (without the upkeep ${bareUndo.rows}, ${(bareUndo.bytes / 1024).toFixed(0)} KiB)`,
                        `  undo ${undoMs.toFixed(0)} ms, redo ${redoMs.toFixed(0)} ms`,
                    ].join("\n") + "\n",
                );
        },
    );
});
