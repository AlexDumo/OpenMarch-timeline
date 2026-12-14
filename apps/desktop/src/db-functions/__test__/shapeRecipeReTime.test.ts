import { afterEach, expect } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { readShowTiming } from "@/timeline/showTiming";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { deleteCounts, insertCounts } from "@/tempo/tempoWrites";
import { performRedo, performUndo, transactionWithHistory } from "../history";
import { createLastPage, deletePages } from "../page";
import { movePageFlag } from "../pageFlags";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import { mergeMoves, splitMarchersIntoNewMove } from "../timelineSplitMoves";
import { deleteTimeline, shiftTimeline } from "../timelineCommands";
import { resizeTimeline } from "../timelineResize";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import { readPageGrid } from "../timelinePageGrid";
import { setMarcherOrder } from "../marcherOrder";
import {
    readAllShapeRecipes,
    saveShapeRecipeInTransaction,
    type ShapeRecipeRecord,
} from "../shapeRecipes";

/**
 * A shape stands at a count (ADR 0006 revision of 2026-11-22), so it no longer rides along with
 * its move's end. §4's re-time row: an edit that re-times the arrival of **every** member at the
 * shape's count to one new count moves the shape there, in the same undo step; otherwise the shape
 * stays and its members are listed, the re-timed ones off their spots (`shapeRecipeUpkeep.ts`).
 * Page and beat edits (flag drags, tempo) move it with the page ripple, as an order mark's count.
 * One test per beat-moving edit, each undone and redone.
 */

afterEach(() => stopTimelineResolver());

const PAGE2 = { start: 9, end: 17 };
/** Page 2's last 4 counts */
const LAST_FOUR = { start: 13, end: 17 };
/** A move inside page 2, ending mid-page */
const INSIDE = { start: 10, end: 14 };
const ARC: ShapeRecipeRecord = {
    kind: "arc",
    kindVersion: 1,
    params: { bulge: 4 },
    orderMode: "keep",
    reverse: false,
};

const resolver = () => useTimelineResolverStore.getState().resolver!;

/** Pages 1–4 of 8 counts, nobody moved yet */
const show = async (db: DbConnection) => {
    const pages = [...(await readShowTiming(db)).pages].sort(
        (a, b) => a.order - b.order,
    );
    await deletePages({
        db,
        pageIds: new Set(pages.filter((p) => p.order >= 2).map((p) => p.id)),
    });
    for (let i = 0; i < 3; i++) await createLastPage({ db, newPageCounts: 8 });
    await startTimelineResolver(db);
    const [a, b, c, d] = resolver().marcherIds();
    return { a: a!, b: b!, c: c!, d: d! };
};

/** Places `ids` over `range` at x = 100, 120, ... with a shape, like the Shape tool's Place */
const place = async (
    db: DbConnection,
    ids: number[],
    range: { start: number; end: number },
) => {
    let saved: number | null = null;
    const target: TimelineEditTarget = { kind: "range", ...range };
    await moveMarchersInTarget({
        db,
        target,
        moves: ids.map((marcherId, i) => ({
            marcherId,
            x: 100 + 20 * i,
            y: 50,
        })),
        afterWrite: async (tx, beat) => {
            saved = await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: ARC,
                members: ids.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: 100 + 20 * i,
                    y: 50,
                })),
            });
        },
    });
    await timelineResolverSettled();
    return saved!;
};

/** Moves `ids` over `range` with no shape, to x = 40, 50, ... at `y` */
const moveOnly = async (
    db: DbConnection,
    ids: number[],
    range: { start: number; end: number },
    y = 20,
) => {
    await moveMarchersInTarget({
        db,
        target: { kind: "range", ...range },
        moves: ids.map((marcherId, i) => ({
            marcherId,
            x: 40 + 10 * i,
            y,
        })),
    });
    await timelineResolverSettled();
};

/** Marcher `id`'s rows, by start and layer */
const rowsOf = async (db: DbConnection, id: number) => {
    const a = schema.timeline_assignments;
    const t = schema.timeline_transitions;
    return (
        await db
            .select({
                start: a.start_beat,
                end: a.end_beat,
                layer: a.layer,
                timelineId: t.timeline_id,
            })
            .from(a)
            .innerJoin(t, eq(t.id, a.transition_id))
            .where(eq(a.marcher_id, id))
            .all()
    ).sort((x, y) => x.start - y.start || x.layer - y.layer);
};

/** The move marcher `id` arrives at count `beat` in */
const moveArriving = async (db: DbConnection, id: number, beat: number) => {
    const a = schema.timeline_assignments;
    const t = schema.timeline_transitions;
    const row = await db
        .select({ timelineId: t.timeline_id })
        .from(a)
        .innerJoin(t, eq(t.id, a.transition_id))
        .where(and(eq(a.marcher_id, id), eq(a.end_beat, beat)))
        .get();
    return row!.timelineId;
};

/** The move on top (highest layer) of those marcher `id` arrives at count `beat` in */
const topMoveArriving = async (db: DbConnection, id: number, beat: number) => {
    const a = schema.timeline_assignments;
    const t = schema.timeline_transitions;
    const row = await db
        .select({ timelineId: t.timeline_id })
        .from(a)
        .innerJoin(t, eq(t.id, a.transition_id))
        .where(and(eq(a.marcher_id, id), eq(a.end_beat, beat)))
        .orderBy(desc(a.layer))
        .get();
    return row!.timelineId;
};

/** Where recipe `id` stands and who it lists, or null once it's gone */
const recipe = async (db: DbConnection, id: number) => {
    const found = (await readAllShapeRecipes(db)).find((r) => r.id === id);
    return found
        ? {
              beat: found.beat,
              members: found.members.map((m) => m.marcherId).sort(),
          }
        : null;
};

/**
 * Runs `edit`, then checks recipe `id` stands at `to` listing `members`, that undo puts it back at
 * `from` and redo at `to` again, with the same members each time
 */
const expectShapeAt = async (
    db: DbConnection,
    id: number,
    members: number[],
    { from, to }: { from: number; to: number },
    edit: () => Promise<unknown>,
) => {
    const listed = [...members].sort();
    expect(await recipe(db, id)).toEqual({ beat: from, members: listed });
    await edit();
    expect(await recipe(db, id)).toEqual({ beat: to, members: listed });
    await performUndo(db);
    expect(await recipe(db, id)).toEqual({ beat: from, members: listed });
    await performRedo(db);
    expect(await recipe(db, id)).toEqual({ beat: to, members: listed });
};

describeDbTests("Shapes follow re-timed moves", (it) => {
    it("a clip dragged 2 counts later takes its shape along, 14 → 16", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], INSIDE);
        const move = await moveArriving(db, a, INSIDE.end);
        await expectShapeAt(db, id, [a, b], { from: 14, to: 16 }, () =>
            shiftTimeline({ db, timelineId: move, delta: 2 }),
        );
    });

    it("a clip dragged earlier takes its shape along, 14 → 13", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], INSIDE);
        const move = await moveArriving(db, a, INSIDE.end);
        await expectShapeAt(db, id, [a, b], { from: 14, to: 13 }, () =>
            shiftTimeline({ db, timelineId: move, delta: -1 }),
        );
    });

    it("a clip dragged past the show's end takes its shape along, onto the counts it adds", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const grid = await db.transaction((tx) => readPageGrid(tx));
        const end = grid.beatIds.length;
        const id = await place(db, [a, b], { start: end - 4, end });
        const move = await moveArriving(db, a, end);
        await expectShapeAt(db, id, [a, b], { from: end, to: end + 3 }, () =>
            shiftTimeline({ db, timelineId: move, delta: 3 }),
        );
    });

    it("resizing a clip's end takes its shape along, 14 → 16", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], INSIDE);
        const move = await moveArriving(db, a, INSIDE.end);
        await expectShapeAt(db, id, [a, b], { from: 14, to: 16 }, () =>
            resizeTimeline({ db, timelineId: move, start: 10, end: 16 }),
        );
    });

    it("resizing a clip's start leaves its shape at its count: the arrival didn't move", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], INSIDE);
        const move = await moveArriving(db, a, INSIDE.end);
        await expectShapeAt(db, id, [a, b], { from: 14, to: 14 }, () =>
            resizeTimeline({ db, timelineId: move, start: 12, end: 14 }),
        );
    });

    it("merging a shorter move into the page's refits it and takes its shape along, 14 → 17", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c } = await show(db);
        await moveOnly(db, [c], PAGE2);
        const id = await place(db, [a, b], INSIDE);
        const source = await moveArriving(db, a, INSIDE.end);
        const target = await moveArriving(db, c, PAGE2.end);
        await expectShapeAt(db, id, [a, b], { from: 14, to: 17 }, () =>
            mergeMoves({ db, sourceId: source, targetId: target }),
        );
    });

    it("dragging the page flag the shape stands on takes it along, 17 → 19", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], PAGE2);
        const grid = await db.transaction((tx) => readPageGrid(tx));
        const page = grid.pages.find((p) => p.end === PAGE2.end)!;
        await expectShapeAt(db, id, [a, b], { from: 17, to: 19 }, () =>
            movePageFlag({ db, pageId: page.id, beat: 19 }),
        );
    });

    it("adding counts inside the page before the shape takes it along, 17 → 19", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], PAGE2);
        await expectShapeAt(db, id, [a, b], { from: 17, to: 19 }, () =>
            insertCounts({ at: 12, count: 2, duration: 0.5, drill: "adjust" }),
        );
    });

    it("removing counts inside the page before the shape takes it along, 17 → 15", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], PAGE2);
        await expectShapeAt(db, id, [a, b], { from: 17, to: 15 }, () =>
            deleteCounts({ from: 12, to: 14, drill: "adjust" }),
        );
    });

    it("adding a page's worth of counts moves back-to-back shapes once each, with their flags", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const first = await place(db, [a, b], PAGE2);
        const second = await place(db, [a, b], { start: 17, end: 25 });
        await insertCounts({
            at: 12,
            count: 8,
            duration: 0.5,
            drill: "adjust",
        });
        expect(await recipe(db, first)).toEqual({
            beat: 25,
            members: [a, b].sort(),
        });
        expect(await recipe(db, second)).toEqual({
            beat: 33,
            members: [a, b].sort(),
        });
        await performUndo(db);
        expect((await recipe(db, first))?.beat).toBe(17);
        expect((await recipe(db, second))?.beat).toBe(25);
    });

    it("adding counts moves a shape with its count once, even onto a count whose arrivals moved on", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        // a and b arrive at 12, stand still in a shape at 14, then move on over 14–16
        await moveOnly(db, [a, b], { start: 10, end: 12 });
        const id = await transactionWithHistory(db, "place", (tx) =>
            saveShapeRecipeInTransaction({
                tx,
                beat: 14,
                recipe: ARC,
                members: [a, b].map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: 40 + 10 * i,
                    y: 20,
                })),
            }),
        );
        await moveOnly(db, [a, b], { start: 14, end: 16 }, 60);
        // Two counts at 13: the shape's count 14 goes to 16, the move after it to 16–18. The
        // re-time rule must not then take the shape on to 18 with that move's arrival
        await expectShapeAt(db, id, [a, b], { from: 14, to: 16 }, () =>
            insertCounts({ at: 13, count: 2, duration: 0.5, drill: "adjust" }),
        );
        expect(await moveArriving(db, a, 18)).toBeDefined();
    });

    it("a clip dragged with only some members leaves the shape at its count, everyone listed", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], INSIDE);
        const split = await splitMarchersIntoNewMove({
            db,
            timelineId: await moveArriving(db, a, INSIDE.end),
            marcherIds: [b],
        });
        await timelineResolverSettled();
        await expectShapeAt(db, id, [a, b], { from: 14, to: 14 }, () =>
            shiftTimeline({ db, timelineId: split.timeline.id, delta: 2 }),
        );
        // b now arrives late, at 16; a still at 14
        expect(await moveArriving(db, b, 16)).toBe(split.timeline.id);
        expect(await moveArriving(db, a, 14)).toBeDefined();
    });

    it("a split at the playhead leaves the shape at its count: its members still arrive there", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const id = await place(db, [a, b], INSIDE);
        const move = await moveArriving(db, a, INSIDE.end);
        await expectShapeAt(db, id, [a, b], { from: 14, to: 14 }, () =>
            splitTimelineAtBeat({ db, timelineId: move, beat: 12 }),
        );
    });

    it("a shape dragged onto another shape's count settles one shape per marcher there, and undo brings both back", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        const first = await place(db, [a, b], INSIDE);
        // A second shape of the same marchers at 16, where they stand still
        const second = await transactionWithHistory(db, "place", (tx) =>
            saveShapeRecipeInTransaction({
                tx,
                beat: 16,
                recipe: ARC,
                members: [a, b].map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: 100 + 20 * i,
                    y: 50,
                })),
            }),
        );
        const move = await moveArriving(db, a, INSIDE.end);
        await shiftTimeline({ db, timelineId: move, delta: 2 });
        // The shape already at 16 keeps its marchers; the one that came is left with nobody
        expect(await recipe(db, first)).toBeNull();
        expect(await recipe(db, second)).toEqual({
            beat: 16,
            members: [a, b].sort(),
        });
        await performUndo(db);
        expect(await recipe(db, first)).toEqual({
            beat: 14,
            members: [a, b].sort(),
        });
        expect((await recipe(db, second))?.beat).toBe(16);
    });

    it("a group's move dragged 2 counts later takes its shape along over the page's own moves, 17 → 19", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        // The page's own moves over page 2, then the group placed in its last 4 counts, on top
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        await expectShapeAt(db, id, all, { from: 17, to: 19 }, () =>
            resizeTimeline({ db, timelineId: group, start: 13, end: 19 }),
        );
        // The page's own moves still end at 17, under the group's, which now arrives at 19
        expect(await rowsOf(db, a)).toEqual([
            { start: 1, end: 9, layer: 0, timelineId: expect.any(Number) },
            { start: 9, end: 17, layer: 0, timelineId: expect.any(Number) },
            { start: 13, end: 19, layer: 1, timelineId: group },
        ]);
    });

    it("a group's move dragged past its shape's count goes on taking the shape, though the page's own moves show there again, 17 → 21 (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        await expectShapeAt(db, id, all, { from: 17, to: 21 }, () =>
            shiftTimeline({ db, timelineId: group, delta: 4 }),
        );
    });

    it("a group's move made to end before its shape's count takes the shape there, over the page's own moves, 17 → 15 (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        await expectShapeAt(db, id, all, { from: 17, to: 15 }, () =>
            resizeTimeline({ db, timelineId: group, start: 13, end: 15 }),
        );
    });

    it("a group's move dragged to start exactly at its shape's count takes the shape to its new end, 17 → 21, and one undo puts back both (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        const rowsBefore = await Promise.all(all.map((m) => rowsOf(db, m)));
        // +4: the group's move now runs 17–21. It starts at the shape's count, so it doesn't run
        // across it: the page's own moves arrive at 17 again, unburied. The shape still goes
        // with the move that brought it, as at +3 (no jump between the two)
        await shiftTimeline({ db, timelineId: group, delta: 4 });
        expect(await recipe(db, id)).toEqual({
            beat: 21,
            members: [...all].sort(),
        });
        for (const marcher of all) {
            expect(await rowsOf(db, marcher)).toEqual([
                { start: 1, end: 9, layer: 0, timelineId: expect.any(Number) },
                { start: 9, end: 17, layer: 0, timelineId: expect.any(Number) },
                // It overlaps nothing now, so its level is 0 (ADR 0012 §8.2)
                { start: 17, end: 21, layer: 0, timelineId: group },
            ]);
            expect(await topMoveArriving(db, marcher, PAGE2.end)).not.toBe(
                group,
            );
        }
        await performUndo(db);
        expect(await recipe(db, id)).toEqual({
            beat: 17,
            members: [...all].sort(),
        });
        expect(await Promise.all(all.map((m) => rowsOf(db, m)))).toEqual(
            rowsBefore,
        );
        await performRedo(db);
        expect((await recipe(db, id))?.beat).toBe(21);
    });

    it("a group's move dragged 2 counts earlier over the page's own moves takes its shape along, 17 → 15 (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        const rowsBefore = await Promise.all(all.map((m) => rowsOf(db, m)));
        // Every member's playing arrival at 17 (the group's) moves to 15. The page's own moves
        // play at 17 again, below the group's layer, so they don't hold the shape back
        await expectShapeAt(db, id, all, { from: 17, to: 15 }, () =>
            shiftTimeline({ db, timelineId: group, delta: -2 }),
        );
        for (const marcher of all) {
            expect(await rowsOf(db, marcher)).toEqual([
                { start: 1, end: 9, layer: 0, timelineId: expect.any(Number) },
                { start: 9, end: 17, layer: 0, timelineId: expect.any(Number) },
                { start: 11, end: 15, layer: 1, timelineId: group },
            ]);
        }
        await performUndo(db);
        expect(await recipe(db, id)).toEqual({
            beat: 17,
            members: [...all].sort(),
        });
        expect(await Promise.all(all.map((m) => rowsOf(db, m)))).toEqual(
            rowsBefore,
        );
    });

    it("a group's move dragged earlier with only some members over the page's own moves leaves the shape at its count, everyone listed (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        // c and d leave for a move of their own, still arriving at 17
        const split = await splitMarchersIntoNewMove({
            db,
            timelineId: group,
            marcherIds: [c, d],
        });
        await timelineResolverSettled();
        // Only a and b's arrival moves to 15: the shape stays at 17, a and b off their spots
        await expectShapeAt(db, id, all, { from: 17, to: 17 }, () =>
            shiftTimeline({ db, timelineId: group, delta: -2 }),
        );
        expect(await topMoveArriving(db, a, 15)).toBe(group);
        expect(await topMoveArriving(db, c, 17)).toBe(split.timeline.id);
        await performUndo(db);
        expect(await recipe(db, id)).toEqual({
            beat: 17,
            members: [...all].sort(),
        });
        expect(await topMoveArriving(db, a, 17)).toBe(group);
    });

    it("a group's move holding its marchers on two layers still takes the shape past the page's own moves, 17 → 21 (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        // a and b: the page's own move, with the group's on top (layer 1); c and d: a move on
        // layer 0 merged into the group's, which keeps its rows' layer
        await moveOnly(db, [a, b], PAGE2);
        await moveOnly(db, [a, b], LAST_FOUR, 50);
        const group = await topMoveArriving(db, a, PAGE2.end);
        await moveOnly(db, [c, d], { start: 15, end: 17 }, 50);
        await mergeMoves({
            db,
            sourceId: await topMoveArriving(db, c, PAGE2.end),
            targetId: group,
        });
        await timelineResolverSettled();
        expect(await topMoveArriving(db, c, PAGE2.end)).toBe(group);
        const layers = async (id: number) =>
            (await rowsOf(db, id))
                .filter((r) => r.timelineId === group)
                .map((r) => r.layer);
        expect(await layers(a)).toEqual([1]);
        expect(await layers(c)).toEqual([0]);
        const id = await transactionWithHistory(db, "place", (tx) =>
            saveShapeRecipeInTransaction({
                tx,
                beat: 17,
                recipe: ARC,
                members: all.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: 40 + 10 * i,
                    y: 50,
                })),
            }),
        );
        await expectShapeAt(db, id, all, { from: 17, to: 21 }, () =>
            shiftTimeline({ db, timelineId: group, delta: 4 }),
        );
    });

    it("one undo puts back both the group's move and its shape over the page's own moves", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        const before = await rowsOf(db, a);
        await resizeTimeline({ db, timelineId: group, start: 13, end: 19 });
        expect((await recipe(db, id))?.beat).toBe(19);
        await performUndo(db);
        expect(await recipe(db, id)).toEqual({
            beat: 17,
            members: [...all].sort(),
        });
        expect(await rowsOf(db, a)).toEqual(before);
    });

    it("a whole page's move dragged 2 counts later, with no move under it, takes its shape along, 17 → 19", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        const id = await place(db, all, PAGE2);
        const move = await topMoveArriving(db, a, PAGE2.end);
        await expectShapeAt(db, id, all, { from: 17, to: 19 }, () =>
            shiftTimeline({ db, timelineId: move, delta: 2 }),
        );
    });

    it("deleting a group's move over the page's own moves deletes its shape, and one undo brings back both (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        // The page's own move under the group's, ending at the shape's count too
        const page = (await rowsOf(db, a)).find(
            (r) => r.start === PAGE2.start && r.layer === 0,
        )!.timelineId;
        expect(page).not.toBe(group);
        const rowsBefore = await Promise.all(all.map((m) => rowsOf(db, m)));
        await deleteTimeline({ db, timelineId: group });
        // The shape goes with its move (owner, 2026-12-11), though the page's moves still end at 17
        expect(await recipe(db, id)).toBeNull();
        for (const marcher of all) {
            const rows = await rowsOf(db, marcher);
            expect(rows.some((r) => r.timelineId === group)).toBe(false);
            expect(await topMoveArriving(db, marcher, PAGE2.end)).toBe(page);
        }
        await performUndo(db);
        expect(await recipe(db, id)).toEqual({
            beat: 17,
            members: [...all].sort(),
        });
        expect(await Promise.all(all.map((m) => rowsOf(db, m)))).toEqual(
            rowsBefore,
        );
        await performRedo(db);
        expect(await recipe(db, id)).toBeNull();
    });

    it("deleting a group's move that brought only some members over the page's own moves keeps the shape, everyone listed (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        // c and d leave for a move of their own, still arriving at 17
        const split = await splitMarchersIntoNewMove({
            db,
            timelineId: group,
            marcherIds: [c, d],
        });
        await timelineResolverSettled();
        await expectShapeAt(db, id, all, { from: 17, to: 17 }, () =>
            deleteTimeline({ db, timelineId: group }),
        );
        expect(await topMoveArriving(db, c, 17)).toBe(split.timeline.id);
        expect(await topMoveArriving(db, a, 17)).not.toBe(group);
    });

    it("deleting the move that brought everyone, with no move under it, deletes the shape (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        const id = await place(db, all, PAGE2);
        const move = await topMoveArriving(db, a, PAGE2.end);
        expect(
            (await rowsOf(db, a)).filter((r) => r.end === PAGE2.end),
        ).toHaveLength(1);
        await deleteTimeline({ db, timelineId: move });
        expect(await recipe(db, id)).toBeNull();
        await performUndo(db);
        expect(await recipe(db, id)).toEqual({
            beat: 17,
            members: [...all].sort(),
        });
    });

    it("deleting a group's move over the page's own moves leaves an order mark at the shape's count (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const mark = await setMarcherOrder(db, {
            beat: PAGE2.end,
            order: [d, c, b, a],
        });
        const group = await topMoveArriving(db, a, PAGE2.end);
        await deleteTimeline({ db, timelineId: group });
        expect(await recipe(db, id)).toBeNull();
        expect(await recipe(db, mark)).toEqual({
            beat: 17,
            members: [...all].sort(),
        });
    });

    it("deleting a move whose row was buried at the shape's count keeps the shape: that arrival never played (#1572)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        const id = await place(db, all, PAGE2);
        const page = await topMoveArriving(db, a, PAGE2.end);
        // A move on top running across the shape's count: the page's move ending at 17 is buried
        await moveOnly(db, all, { start: 15, end: 19 }, 60);
        const over = (await rowsOf(db, a)).find((r) => r.start === 15)!;
        expect(over.layer).toBeGreaterThan(0);
        expect(await recipe(db, id)).toEqual({
            beat: 17,
            members: [...all].sort(),
        });
        await expectShapeAt(db, id, all, { from: 17, to: 17 }, () =>
            deleteTimeline({ db, timelineId: page }),
        );
        for (const marcher of all)
            expect(
                (await rowsOf(db, marcher)).some((r) => r.timelineId === page),
            ).toBe(false);
    });

    it("an edit that writes new rows in place of the group's, ending at the same count, keeps the shape (a re-cut)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const group = await topMoveArriving(db, a, PAGE2.end);
        const t = schema.timeline_transitions;
        const [transition] = await db
            .select({ id: t.id })
            .from(t)
            .where(eq(t.timeline_id, group))
            .all();
        await expectShapeAt(db, id, all, { from: 17, to: 17 }, () =>
            transactionWithHistory(db, "reCut", async (tx) => {
                // The group's rows deleted, then written again under new ids
                const a = schema.timeline_assignments;
                const rows = await tx
                    .select()
                    .from(a)
                    .where(eq(a.transition_id, transition!.id))
                    .all();
                await tx
                    .delete(a)
                    .where(eq(a.transition_id, transition!.id))
                    .run();
                await tx
                    .insert(a)
                    .values(rows.map(({ id: _id, ...row }) => row))
                    .run();
            }),
        );
    });

    it("a group's move re-timed for only some members over the page's own moves leaves the shape at its count, everyone listed", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b, c, d } = await show(db);
        const all = [a, b, c, d];
        await moveOnly(db, all, PAGE2);
        const id = await place(db, all, LAST_FOUR);
        const split = await splitMarchersIntoNewMove({
            db,
            timelineId: await topMoveArriving(db, a, PAGE2.end),
            marcherIds: [c, d],
        });
        await timelineResolverSettled();
        await expectShapeAt(db, id, all, { from: 17, to: 17 }, () =>
            resizeTimeline({
                db,
                timelineId: split.timeline.id,
                start: 13,
                end: 19,
            }),
        );
        // c and d now arrive late, at 19; a and b still at 17
        expect(await topMoveArriving(db, c, 19)).toBe(split.timeline.id);
        expect(await topMoveArriving(db, a, 17)).not.toBe(split.timeline.id);
    });
});
