import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { readShowTiming } from "@/timeline/showTiming";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import type { CanvasEditPlan } from "@/timeline/timelineCoordinateWrites";
import { useLabVariantStore } from "@/lab/labVariant";
import type { HeldEditRule } from "@/timeline/heldRules";
import { performUndo } from "@/db-functions/history";
import { createLastPage, deletePages } from "@/db-functions/page";
import { moveMarchersInTarget } from "@/db-functions/timelineMoves";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import { readHeldMarks } from "@/db-functions/timelineHeldMarks";
import { setHoldStyle } from "@/db-functions/timelineHoldStyle";
import {
    readAllShapeRecipes,
    saveShapeRecipeInTransaction,
    type ShapeRecipeMember,
    type ShapeRecipeRecord,
} from "@/db-functions/shapeRecipes";
import { writePlacement } from "../tool/shapePlacement";

/**
 * Fork #1460: a shape edited where some or all of its members are Held, under both hold rules the
 * lab build compares (`heldEditRule`). A: the edit moves each Held member's whole hold. B: it
 * never changes anything at or before its start (Basic: the page's start); Held members walk to
 * their new spots and the rest of the hold goes on from there. Never refused, one undo step, and
 * a lone drag does what the shape edit does to the same marcher. The council's scenarios
 * (/mnt/ssd/om-capture/shape-held-1460/council/).
 */

afterEach(() => {
    stopTimelineResolver();
    useLabVariantStore.setState({ variant: null });
});

const useRule = (rule: HeldEditRule) =>
    useLabVariantStore.setState({
        variant: rule === "walks" ? "walks" : "hold-moves",
    });

/** Page `n`'s box: page 2 is [9, 17], every page 8 counts */
const PAGE = (n: number) => ({ start: 8 * n - 7, end: 8 * n + 1 });
const P3 = PAGE(3).end; // 25
const P4 = PAGE(4).end; // 33
const P5 = PAGE(5).end; // 41
const P6 = PAGE(6).end; // 49

const BOX: ShapeRecipeRecord = {
    kind: "box",
    kindVersion: 1,
    params: { pivot: "nw", spots: 8 },
    orderMode: "nearest",
    reverse: false,
};

const resolver = () => useTimelineResolverStore.getState().resolver!;

/** Basic's edit at page `n`'s flag */
const basicTarget = (n: number) => ({
    kind: "point" as const,
    beat: PAGE(n).end,
    box: PAGE(n),
});
const basicPlan = (n: number): CanvasEditPlan => ({
    ok: true,
    target: basicTarget(n),
    beat: PAGE(n).end,
});

/** Expert's window from `start` to `end` */
const expertPlan = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "range", start, end },
    beat: end,
});

/** Eight marchers in a row, as the box's spots */
const rowSpots = (ids: readonly number[]): ShapeRecipeMember[] =>
    ids.map((marcherId, i) => ({ marcherId, slot: i, x: 100 + 20 * i, y: 50 }));

/**
 * Pages 1–6 of 8 counts; eight marchers walk into a box on page 4, its recipe saved there. With
 * `earlyFour`, the first four land on their spots on page 3 and are Held through page 4 (staggered arrivals).
 */
const show = async (db: DbConnection, earlyFour = false) => {
    const pages = [...(await readShowTiming(db)).pages].sort(
        (a, b) => a.order - b.order,
    );
    await deletePages({
        db,
        pageIds: new Set(pages.filter((p) => p.order >= 2).map((p) => p.id)),
    });
    for (let i = 0; i < 5; i++) await createLastPage({ db, newPageCounts: 8 });
    await startTimelineResolver(db);
    const ids = resolver().marcherIds().slice(0, 8);
    expect(ids).toHaveLength(8);
    const early = earlyFour ? ids.slice(0, 4) : [];
    const members = rowSpots(ids);
    const spotOf = (id: number) => members.find((m) => m.marcherId === id)!;
    if (early.length > 0) {
        await moveMarchersInTarget({
            db,
            target: { kind: "range", ...PAGE(3) },
            moves: early.map((id) => ({
                marcherId: id,
                x: spotOf(id).x,
                y: spotOf(id).y,
            })),
        });
        await timelineResolverSettled();
        await holdFromPreviousPage({
            db,
            pageBox: PAGE(4),
            marcherIds: [...early],
        });
        await timelineResolverSettled();
    }
    let saved: { recipeId: number; beat: number } | undefined;
    await moveMarchersInTarget({
        db,
        target: { kind: "range", ...PAGE(4) },
        moves: members
            .filter((m) => !early.includes(m.marcherId))
            .map(({ marcherId, x, y }) => ({ marcherId, x, y })),
        afterWrite: async (tx, beat) => {
            const recipeId = await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: BOX,
                members,
            });
            saved = { recipeId, beat };
        },
    });
    await timelineResolverSettled();
    expect(saved?.beat).toBe(P4);
    return { ids, members, ...saved! };
};

type Placed = Awaited<ReturnType<typeof show>>;

/** Holds `ids` through pages `from`…`to`, one Hold from last keyframe per page */
const hold = async (
    db: DbConnection,
    ids: readonly number[],
    from: number,
    to: number,
) => {
    for (let n = from; n <= to; n++) {
        await holdFromPreviousPage({
            db,
            pageBox: PAGE(n),
            marcherIds: [...ids],
        });
        await timelineResolverSettled();
    }
};

/** The shape edit `commitBox` writes for the box carried onto a later page */
const change = (
    placed: Placed,
    members: readonly ShapeRecipeMember[],
    plan: CanvasEditPlan,
) =>
    writePlacement(
        {
            recipe: { ...BOX, params: { ...BOX.params, edited: true } },
            members,
            replaces: {
                id: placed.recipeId,
                beat: placed.beat,
                shapeKey: placed.recipeId,
            },
            setAll: true,
        },
        new QueryClient(),
        "Error editing the shape",
        plan,
    );

const undoSteps = async (db: DbConnection) =>
    new Set(
        (await db.select().from(schema.history_undo).all()).map(
            (r) => r.history_group,
        ),
    ).size;

const recipes = async (db: DbConnection) =>
    (await readAllShapeRecipes(db))
        .map((r) => ({
            beat: r.beat,
            edited: (r.params as { edited?: boolean }).edited ?? false,
            members: r.members
                .map((m) => [m.marcherId, m.x, m.y])
                .sort((a, b) => a[0]! - b[0]!),
        }))
        .sort((a, b) => a.beat - b.beat);

const marksOf = async (db: DbConnection, id: number) =>
    (await readHeldMarks(db, [id])).map((m) => [
        m.start,
        m.end,
        m.style ?? null,
    ]);

/** `id`'s rows as [start, end], by start */
const rowsOf = async (db: DbConnection, id: number) =>
    (await db.select().from(schema.timeline_assignments).all())
        .filter((r) => r.marcher_id === id)
        .map((r) => [r.start_beat, r.end_beat])
        .sort((a, b) => a[0]! - b[0]!);

const at = (id: number, beat: number) => resolver().positionAt(id, beat);
const xy = (m: { x: number; y: number }) => [m.x, m.y];

/** Everything about one marcher an edit can change, to compare two edits */
const snapshot = async (db: DbConnection, id: number) => {
    await timelineResolverSettled();
    return {
        spots: [P3, P4, P5, P6].map((b) => at(id, b)),
        marks: await marksOf(db, id),
        rows: await rowsOf(db, id),
    };
};

/** Everything the edit can change, to check one undo puts it all back */
const whole = async (db: DbConnection, ids: readonly number[]) => ({
    recipes: await recipes(db),
    timelines: await db.select().from(schema.timelines).all(),
    each: await Promise.all(ids.map((id) => snapshot(db, id))),
});

/** One edit, one undo step, and that undo puts everything back */
const oneUndoStep = async (
    db: DbConnection,
    ids: readonly number[],
    edit: () => Promise<boolean>,
) => {
    const before = await whole(db, ids);
    const steps = await undoSteps(db);
    expect(await edit()).toBe(true);
    await timelineResolverSettled();
    expect(await undoSteps(db)).toBe(steps + 1);
    const after = await whole(db, ids);
    return {
        after,
        undo: async () => {
            expect((await performUndo(db)).success).toBe(true);
            await timelineResolverSettled();
            expect(await whole(db, ids)).toEqual(before);
        },
    };
};

for (const rule of ["holdMoves", "walks"] as const) {
    const A = rule === "holdMoves";
    describeDbTests(
        `#1460 ${A ? "A, the hold moves" : "B, held members walk"}`,
        (it) => {
            it("mixed: 3 of 8 Held, the box turned on page 5 (Basic)", async ({
                db,
                marchersAndPages: _,
            }) => {
                useRule(rule);
                const placed = await show(db);
                const held = placed.ids.slice(0, 3);
                const free = placed.ids.slice(3);
                await hold(db, held, 5, 5);
                // Turned a quarter: a column
                const turned = placed.members.map((m, i) => ({
                    ...m,
                    x: 300,
                    y: 50 + 20 * i,
                }));
                const { undo } = await oneUndoStep(db, placed.ids, () =>
                    change(placed, turned, basicPlan(5)),
                );
                const spot = (id: number) =>
                    turned.find((m) => m.marcherId === id)!;
                const old = (id: number) =>
                    placed.members.find((m) => m.marcherId === id)!;
                for (const id of placed.ids)
                    expect(at(id, P5)).toEqual(xy(spot(id)));
                for (const id of free) {
                    expect(at(id, P4)).toEqual(xy(old(id)));
                    expect(await rowsOf(db, id)).toContainEqual([P4, P5]);
                }
                for (const id of held)
                    if (A) {
                        // Page 4 changed too: the hold moved, nobody of them walks
                        expect(at(id, P4)).toEqual(xy(spot(id)));
                        expect(await marksOf(db, id)).toEqual([[P4, P5, null]]);
                        expect(await rowsOf(db, id)).not.toContainEqual([
                            P4,
                            P5,
                        ]);
                    } else {
                        // Page 4 untouched; they walk on page 5 and the hold is gone
                        expect(at(id, P4)).toEqual(xy(old(id)));
                        expect(await marksOf(db, id)).toEqual([]);
                        expect(await rowsOf(db, id)).toContainEqual([P4, P5]);
                    }
                // Page 4's shape still lists all 8 (A: three are off their spots there); page 5
                // gets its own, with everyone
                const saved = await recipes(db);
                expect(saved.map((r) => [r.beat, r.edited])).toEqual([
                    [P4, false],
                    [P5, true],
                ]);
                expect(saved[0]!.members).toHaveLength(8);
                expect(saved[1]!.members).toHaveLength(8);
                await undo();
            });

            it("all Held over pages 4–6 with Mark time, nudged on page 5 (Basic)", async ({
                db,
                marchersAndPages: _,
            }) => {
                useRule(rule);
                const placed = await show(db);
                await hold(db, placed.ids, 5, 6);
                await setHoldStyle({
                    db,
                    marcherIds: placed.ids,
                    beat: P5,
                    style: "markTime",
                });
                for (const id of placed.ids)
                    expect(await marksOf(db, id)).toEqual([
                        [P4, P6, "markTime"],
                    ]);
                const nudged = placed.members.map((m) => ({
                    ...m,
                    y: m.y + 10,
                }));
                const { undo } = await oneUndoStep(db, placed.ids, () =>
                    change(placed, nudged, basicPlan(5)),
                );
                for (const m of nudged) {
                    const old = placed.members.find(
                        (o) => o.marcherId === m.marcherId,
                    )!;
                    expect(at(m.marcherId, P5)).toEqual(xy(m));
                    expect(at(m.marcherId, P6)).toEqual(xy(m));
                    if (A) {
                        // Nobody walks; every page of the hold moved
                        expect(at(m.marcherId, P4)).toEqual(xy(m));
                        expect(
                            await rowsOf(db, m.marcherId),
                        ).not.toContainEqual([P4, P5]);
                        expect(await marksOf(db, m.marcherId)).toEqual([
                            [P4, P6, "markTime"],
                        ]);
                    } else {
                        // A short walk on page 5; page 6 holds the new spot, Mark time kept
                        expect(at(m.marcherId, P4)).toEqual(xy(old));
                        expect(await rowsOf(db, m.marcherId)).toContainEqual([
                            P4,
                            P5,
                        ]);
                        expect(await marksOf(db, m.marcherId)).toEqual([
                            [P5, P6, "markTime"],
                        ]);
                    }
                }
                const saved = await recipes(db);
                // A: the mark the hold grows out of changes, no new diamond. B: page 5's own
                expect(saved.map((r) => [r.beat, r.edited])).toEqual(
                    A
                        ? [[P4, true]]
                        : [
                              [P4, false],
                              [P5, true],
                          ],
                );
                await undo();
            });

            it("staggered: half arrive on page 3, half on page 4, all Held to page 6, widened on page 5", async ({
                db,
                marchersAndPages: _,
            }) => {
                useRule(rule);
                const placed = await show(db, true);
                const first = placed.ids.slice(0, 4);
                const late = placed.ids.slice(4);
                await hold(db, placed.ids, 5, 6);
                for (const id of first)
                    expect(await marksOf(db, id)).toEqual([[P3, P6, null]]);
                for (const id of late)
                    expect(await marksOf(db, id)).toEqual([[P4, P6, null]]);
                const wide = placed.members.map((m, i) => ({
                    ...m,
                    x: 100 + 30 * i,
                }));
                const { undo } = await oneUndoStep(db, placed.ids, () =>
                    change(placed, wide, basicPlan(5)),
                );
                for (const m of wide) {
                    const old = placed.members.find(
                        (o) => o.marcherId === m.marcherId,
                    )!;
                    const arrives = first.includes(m.marcherId) ? P3 : P4;
                    expect(at(m.marcherId, P5)).toEqual(xy(m));
                    expect(at(m.marcherId, P6)).toEqual(xy(m));
                    if (A) {
                        // Each hold moved from its own arrival; nobody walks
                        expect(at(m.marcherId, arrives)).toEqual(xy(m));
                        expect(await marksOf(db, m.marcherId)).toEqual([
                            [arrives, P6, null],
                        ]);
                    } else {
                        // Pages 3–4 untouched: the early ones still Held on page 4
                        expect(at(m.marcherId, arrives)).toEqual(xy(old));
                        expect(at(m.marcherId, P4)).toEqual(xy(old));
                        expect(await rowsOf(db, m.marcherId)).toContainEqual([
                            P4,
                            P5,
                        ]);
                        expect(await marksOf(db, m.marcherId)).toEqual(
                            arrives === P3
                                ? [
                                      [P3, P4, null],
                                      [P5, P6, null],
                                  ]
                                : [[P5, P6, null]],
                        );
                    }
                }
                const saved = await recipes(db);
                expect(saved.map((r) => [r.beat, r.edited])).toEqual(
                    A
                        ? [[P4, true]]
                        : [
                              [P4, false],
                              [P5, true],
                          ],
                );
                await undo();
            });

            it("Expert: the start flag decides, mid-page or at the hold's start", async ({
                db,
                marchersAndPages: _,
            }) => {
                useRule(rule);
                const placed = await show(db);
                await hold(db, placed.ids, 5, 6);
                const moved = placed.members.map((m) => ({
                    ...m,
                    y: m.y + 20,
                }));
                const mid = PAGE(5).start + 4; // 37

                // Start flag partway through page 5: both walk from it, page 5's start kept
                const midEdit = await oneUndoStep(db, placed.ids, () =>
                    change(placed, moved, expertPlan(mid, P5)),
                );
                for (const m of moved) {
                    const old = placed.members.find(
                        (o) => o.marcherId === m.marcherId,
                    )!;
                    expect(at(m.marcherId, P4)).toEqual(xy(old));
                    expect(at(m.marcherId, mid)).toEqual(xy(old));
                    expect(at(m.marcherId, P5)).toEqual(xy(m));
                    expect(await rowsOf(db, m.marcherId)).toContainEqual([
                        mid,
                        P5,
                    ]);
                    // A ends the hold at the start flag (as before); B keeps page 6 held
                    expect(await marksOf(db, m.marcherId)).toEqual(
                        A
                            ? [[P4, mid, null]]
                            : [
                                  [P4, mid, null],
                                  [P5, P6, null],
                              ],
                    );
                }
                await midEdit.undo();

                // Start flag on the hold's start: A moves the whole hold, B walks from it
                const atStart = await oneUndoStep(db, placed.ids, () =>
                    change(placed, moved, expertPlan(P4, P5)),
                );
                for (const m of moved) {
                    const old = placed.members.find(
                        (o) => o.marcherId === m.marcherId,
                    )!;
                    expect(at(m.marcherId, P5)).toEqual(xy(m));
                    expect(at(m.marcherId, P6)).toEqual(xy(m));
                    expect(at(m.marcherId, P4)).toEqual(xy(A ? m : old));
                    expect(await marksOf(db, m.marcherId)).toEqual(
                        A ? [[P4, P6, null]] : [[P5, P6, null]],
                    );
                }
                await atStart.undo();
            });

            it("a lone drag of a Held member does what the shape edit does to it, each one undo step", async ({
                db,
                marchersAndPages: _,
            }) => {
                useRule(rule);
                const placed = await show(db);
                const held = placed.ids.slice(0, 3);
                await hold(db, held, 5, 6);
                const h = held[0]!;
                const to = { x: 300, y: 80 };

                const lone = await oneUndoStep(db, placed.ids, async () => {
                    await moveMarchersInTarget({
                        db,
                        target: basicTarget(5),
                        moves: [{ marcherId: h, ...to }],
                    });
                    return true;
                });
                const alone = await snapshot(db, h);
                await lone.undo();

                const moved = placed.members.map((m) =>
                    m.marcherId === h ? { ...m, ...to } : { ...m, x: m.x + 5 },
                );
                const shaped = await oneUndoStep(db, placed.ids, () =>
                    change(placed, moved, basicPlan(5)),
                );
                expect(await snapshot(db, h)).toEqual(alone);
                expect(alone.spots[2]).toEqual([to.x, to.y]);
                expect(alone.spots[1]).toEqual(
                    A
                        ? [to.x, to.y]
                        : xy(placed.members.find((m) => m.marcherId === h)!),
                );
                await shaped.undo();

                // Dragged as a plain group (no shape), the same again
                const group = await oneUndoStep(db, placed.ids, async () => {
                    await moveMarchersInTarget({
                        db,
                        target: basicTarget(5),
                        moves: moved.map(({ marcherId, x, y }) => ({
                            marcherId,
                            x,
                            y,
                        })),
                    });
                    return true;
                });
                expect(await snapshot(db, h)).toEqual(alone);
                await group.undo();
            });
        },
    );
}
