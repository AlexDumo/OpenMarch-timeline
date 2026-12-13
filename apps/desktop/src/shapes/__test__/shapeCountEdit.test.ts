import { afterEach, expect, vi } from "vitest";
import { toast } from "sonner";
import { QueryClient } from "@tanstack/react-query";
import type { XY } from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { readShowTiming } from "@/timeline/showTiming";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import type { CanvasEditPlan } from "@/timeline/timelineCoordinateWrites";
import { performUndo, transactionWithHistory } from "@/db-functions/history";
import { createLastPage, deletePages } from "@/db-functions/page";
import { moveMarchersInTarget } from "@/db-functions/timelineMoves";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import { readHeldMarks } from "@/db-functions/timelineHeldMarks";
import {
    readAllShapeRecipes,
    saveShapeRecipeInTransaction,
    type ShapeRecipeMember,
    type ShapeRecipeRecord,
} from "@/db-functions/shapeRecipes";
import { writePlacement } from "../tool/shapePlacement";
import { shapeEditPlan } from "../placed/shapeEditPlan";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { forgetEditRun } from "@/utilities/moveThemToo";

/**
 * **A shape edit in Expert writes at the shape's count** (ADR 0006 §3, "Edits"; the count target,
 * `{ kind: "count" }`): every member's own arrival at the count moves, whichever move holds it, so
 * a late or taken-over member isn't pulled into the edit window's move. A Not defined member gets
 * its move in the selected window, or the page's window with none; a partly Held shape is still
 * refused (fork #1460 replaces that); and an edit at a later count the shape is only carried onto
 * still saves a new mark there.
 *
 * The show: home, page 1 [1, 9), page 2 [9, 17), page 3 [17, 25), page 4 [25, 33).
 */

afterEach(() => {
    forgetEditRun();
    stopTimelineResolver();
    useTimelineSelectionStore.getState().reset();
    vi.restoreAllMocks();
});

const PAGE1 = { start: 1, end: 9 };
const PAGE2 = { start: 9, end: 17 };
const PAGE3 = { start: 17, end: 25 };
const PAGE_BOXES = [PAGE1, PAGE2, PAGE3, { start: 25, end: 33 }];
const LINE: ShapeRecipeRecord = {
    kind: "line",
    kindVersion: 1,
    params: { spots: 3 },
    orderMode: "keep",
    reverse: false,
};

const resolver = () => useTimelineResolverStore.getState().resolver!;

/** Pages 1–4, nobody moved yet: the first three marchers */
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
    const [a, b, c] = resolver().marcherIds();
    return { a: a!, b: b!, c: c! };
};

/** An Expert drag over `range`: the start flag at its start, the playhead at its end */
const drag = async (
    db: DbConnection,
    range: { start: number; end: number },
    moves: { id: number; at: XY }[],
) => {
    await moveMarchersInTarget({
        db,
        target: { kind: "range", ...range },
        moves: moves.map(({ id, at: [x, y] }) => ({ marcherId: id, x, y })),
    });
    await timelineResolverSettled();
};

/** A shape at count `beat` over `ids`, each on the spot it stands on there */
const shapeAt = async (db: DbConnection, beat: number, ids: number[]) => {
    const members: ShapeRecipeMember[] = ids.map((marcherId, slot) => {
        const [x, y] = resolver().positionAt(marcherId, beat);
        return { marcherId, slot, x, y };
    });
    const id = await transactionWithHistory(db, "placeShape", (tx) =>
        saveShapeRecipeInTransaction({ tx, beat, recipe: LINE, members }),
    );
    await timelineResolverSettled();
    return { id, beat, members };
};

/** The Expert edit window `[start, end)`, as `planCanvasEdit` returns it */
const windowPlan = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "range", start, end },
    beat: end,
});

/** The selection with start flag `start` and playhead `end` */
const rangeState = (start: number, end: number) => ({
    selection: { kind: "range" as const, start, end },
    isolation: null,
    pageBoxes: PAGE_BOXES,
    windowTimelineId: null,
});

/** The shape's members moved by `dx`, through the shape tool's write, as `commitBox` saves it */
const editShape = async (
    db: DbConnection,
    shape: Awaited<ReturnType<typeof shapeAt>>,
    plan: CanvasEditPlan,
    dx = 30,
    setAll = false,
) => {
    const moved = shape.members.map((m) => ({ ...m, x: m.x + dx }));
    const ok = await writePlacement(
        {
            recipe: { ...LINE, params: { ...LINE.params, moved: dx } },
            members: moved,
            replaces: { id: shape.id, beat: shape.beat, shapeKey: shape.id },
            setAll,
        },
        new QueryClient(),
        "Couldn't edit the shape",
        plan,
    );
    await timelineResolverSettled();
    return { ok, moved };
};

/** Each of the marcher's rows: its span and the move (timeline) it's in */
const rowsOf = async (db: DbConnection, id: number) => {
    const rows = await db.select().from(schema.timeline_assignments).all();
    const transitions = await db
        .select()
        .from(schema.timeline_transitions)
        .all();
    const timelineOf = new Map(transitions.map((t) => [t.id, t.timeline_id]));
    return rows
        .filter((r) => r.marcher_id === id)
        .sort((x, y) => x.start_beat - y.start_beat)
        .map((r) => ({
            span: [r.start_beat, r.end_beat],
            move: timelineOf.get(r.transition_id),
        }));
};

const timelineCount = async (db: DbConnection) =>
    (await db.select().from(schema.timelines).all()).length;

const undoSteps = async (db: DbConnection) =>
    new Set(
        (await db.select().from(schema.history_undo).all()).map(
            (r) => r.history_group,
        ),
    ).size;

const recipes = async (db: DbConnection) =>
    (await readAllShapeRecipes(db)).map((r) => ({
        id: r.id,
        beat: r.beat,
        shapeKey: r.shapeKey,
        members: r.members.map((m) => [m.marcherId, m.x, m.y]),
    }));

const at = (id: number, beat: number) => resolver().positionAt(id, beat);

describeDbTests("a shape edited in Expert, at its count", (it) => {
    it("members arriving in two different moves: each arrival moves in place, in one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        await drag(db, PAGE2, [{ id: a, at: [100, 50] }]);
        // b's move runs over page 1's flag into page 2
        await drag(db, { start: 1, end: 17 }, [{ id: b, at: [120, 50] }]);
        const shape = await shapeAt(db, 17, [a, b]);
        const rowsA = await rowsOf(db, a);
        const rowsB = await rowsOf(db, b);
        const moves = await timelineCount(db);
        const steps = await undoSteps(db);
        const before = await recipes(db);

        const plan = shapeEditPlan(
            17,
            windowPlan(9, 17),
            rangeState(9, 17),
            false,
        );
        expect(plan.ok && plan.target.kind).toBe("count");
        const { ok } = await editShape(db, shape, plan);
        expect(ok).toBe(true);

        expect(await rowsOf(db, a)).toEqual(rowsA);
        expect(await rowsOf(db, b)).toEqual(rowsB);
        expect(await timelineCount(db)).toBe(moves);
        expect(at(a, 17)).toEqual([130, 50]);
        expect(at(b, 17)).toEqual([150, 50]);
        // b still starts its move at page 1's start
        expect(at(b, 1)).toEqual(at(b, 0));
        expect(await recipes(db)).toEqual([
            {
                id: shape.id,
                beat: 17,
                shapeKey: shape.id,
                members: [
                    [a, 130, 50],
                    [b, 150, 50],
                ],
            },
        ]);
        expect(await undoSteps(db)).toBe(steps + 1);

        expect((await performUndo(db)).success).toBe(true);
        await timelineResolverSettled();
        expect(await recipes(db)).toEqual(before);
        expect(at(a, 17)).toEqual([100, 50]);
        expect(at(b, 17)).toEqual([120, 50]);
    });

    it("a late member: its own arrival moves, and no stray move is made in the window", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, c } = await show(db);
        await drag(db, PAGE2, [{ id: a, at: [100, 50] }]);
        // c leaves late, at count 13
        await drag(db, { start: 13, end: 17 }, [{ id: c, at: [120, 50] }]);
        const shape = await shapeAt(db, 17, [a, c]);
        const rowsC = await rowsOf(db, c);
        const moves = await timelineCount(db);

        const plan = shapeEditPlan(
            17,
            windowPlan(9, 17),
            rangeState(9, 17),
            false,
        );
        expect((await editShape(db, shape, plan)).ok).toBe(true);

        expect(await rowsOf(db, c)).toEqual(rowsC);
        expect(await timelineCount(db)).toBe(moves);
        expect(at(c, 17)).toEqual([150, 50]);
        // Still standing still until count 13
        expect(at(c, 13)).toEqual(at(c, 9));
    });

    it("a Not defined member gets its move in the selected window", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        await drag(db, PAGE1, [{ id: b, at: [120, 50] }]);
        await drag(db, PAGE2, [{ id: a, at: [100, 50] }]);
        // b stands still from page 1 through page 2: Not defined at count 17
        const shape = await shapeAt(db, 17, [a, b]);
        const rowsA = await rowsOf(db, a);

        // The window selected is the move's last four counts
        const plan = shapeEditPlan(
            17,
            windowPlan(13, 17),
            rangeState(13, 17),
            false,
        );
        expect(plan.ok && plan.target).toEqual({
            kind: "count",
            beat: 17,
            window: { start: 13 },
        });
        expect((await editShape(db, shape, plan)).ok).toBe(true);

        // a's own arrival moved in place; b got a move in the window
        expect(await rowsOf(db, a)).toEqual(rowsA);
        expect((await rowsOf(db, b)).map((r) => r.span)).toEqual([
            [1, 9],
            [13, 17],
        ]);
        expect(at(b, 17)).toEqual([150, 50]);
        expect(at(b, 13)).toEqual([120, 50]);
    });

    it("with no window selected, a Not defined member gets its move in the page's window", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        await drag(db, PAGE1, [{ id: b, at: [120, 50] }]);
        await drag(db, PAGE2, [{ id: a, at: [100, 50] }]);
        const shape = await shapeAt(db, 17, [a, b]);

        const plan = shapeEditPlan(
            17,
            { ok: false, error: new Error("nothing selected") as never },
            {
                selection: { kind: "none" },
                isolation: null,
                pageBoxes: PAGE_BOXES,
                windowTimelineId: null,
            },
            false,
            17,
        );
        expect(plan.ok && plan.target).toEqual({
            kind: "count",
            beat: 17,
            window: { start: 9 },
        });
        expect((await editShape(db, shape, plan)).ok).toBe(true);
        expect((await rowsOf(db, b)).map((r) => r.span)).toEqual([
            [1, 9],
            [9, 17],
        ]);
        expect(at(b, 17)).toEqual([150, 50]);
    });

    it("a Held member: a partly Held shape is edited in one undo step, the Held one's hold moving (#1460, A)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        await drag(db, PAGE2, [
            { id: a, at: [100, 50] },
            { id: b, at: [120, 50] },
        ]);
        // a holds page 2's spot through page 3; b moves on page 3
        await holdFromPreviousPage({ db, pageBox: PAGE3, marcherIds: [a] });
        await drag(db, PAGE3, [{ id: b, at: [140, 50] }]);
        const shape = await shapeAt(db, 25, [a, b]);
        const plan = shapeEditPlan(
            25,
            windowPlan(17, 25),
            rangeState(17, 25),
            false,
        );
        expect(plan.ok && plan.target.kind).toBe("count");

        const steps = await undoSteps(db);
        expect((await editShape(db, shape, plan)).ok).toBe(true);
        expect(await undoSteps(db)).toBe(steps + 1);
        // a stays Held, its arrival on page 2 moved with the shape
        expect(await readHeldMarks(db, [a])).toMatchObject([
            { start: 17, end: 25 },
        ]);
        expect(at(a, 17)).toEqual(at(a, 25));
        const moved = shape.members.find((m) => m.marcherId === a)!;
        expect(at(a, 17)).toEqual([moved.x + 30, moved.y]);
    });

    it("every member Held: the edit moves their arrival and the whole hold, as before", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        await drag(db, PAGE2, [
            { id: a, at: [100, 50] },
            { id: b, at: [120, 50] },
        ]);
        await holdFromPreviousPage({ db, pageBox: PAGE3, marcherIds: [a, b] });
        const shape = await shapeAt(db, 25, [a, b]);
        const plan = shapeEditPlan(
            25,
            windowPlan(17, 25),
            rangeState(17, 25),
            false,
        );
        const rowsA = await rowsOf(db, a);
        expect((await editShape(db, shape, plan)).ok).toBe(true);
        // Page 2's arrival moved, and page 3 still has no move of a's
        expect(await rowsOf(db, a)).toEqual(rowsA);
        expect(at(a, 17)).toEqual([130, 50]);
        expect(at(a, 25)).toEqual([130, 50]);
    });

    it("at a later count the shape is only carried onto, the edit isn't the count target and saves a new mark there", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { a, b } = await show(db);
        await drag(db, PAGE2, [
            { id: a, at: [100, 50] },
            { id: b, at: [120, 50] },
        ]);
        const shape = await shapeAt(db, 17, [a, b]);
        const page3 = windowPlan(17, 25);
        // The shape is shown at count 25, carried from 17
        const plan = shapeEditPlan(17, page3, rangeState(17, 25), false);
        expect(plan).toBe(page3);
        expect((await editShape(db, shape, plan, 30, true)).ok).toBe(true);
        const after = await recipes(db);
        expect(after).toHaveLength(2);
        expect(after[0]).toMatchObject({ id: shape.id, beat: 17 });
        expect(after[1]).toMatchObject({ beat: 25, shapeKey: shape.id });
        expect(at(a, 17)).toEqual([100, 50]);
        expect(at(a, 25)).toEqual([130, 50]);
    });

    it("Basic and isolation keep their own edit targets", () => {
        const basic: CanvasEditPlan = {
            ok: true,
            target: { kind: "point", beat: 17, box: PAGE2 },
            beat: 17,
        };
        expect(shapeEditPlan(17, basic, rangeState(9, 17), true)).toBe(basic);
        const isolated: CanvasEditPlan = {
            ok: true,
            target: { kind: "timeline", timelineId: 4, ghosts: true },
            beat: 17,
        };
        expect(
            shapeEditPlan(
                17,
                isolated,
                {
                    ...rangeState(9, 17),
                    isolation: {
                        timelineId: 4,
                        start: 9,
                        end: 17,
                        restore: { startBeat: 9, playheadBeat: 17 },
                    },
                },
                false,
            ),
        ).toBe(isolated);
        // The starting spots stay the homes
        const home: CanvasEditPlan = {
            ok: true,
            target: { kind: "home" },
            beat: 0,
        };
        expect(shapeEditPlan(0, home, rangeState(0, 0), false)).toBe(home);
    });
});

/**
 * **Only Page N** after an Expert shape nudge (UI-18 keep later pages): a nudge of a shape whose
 * members' later pages have no positions of their own offers to keep those pages as before, as the
 * same nudge did when it was a range edit, before the count target.
 */
describeDbTests("a shape nudged in Expert, later pages following", (it) => {
    /** a and b moved on page 2 and a shape over them at its count; pages 3 and 4 follow */
    const followedShow = async (db: DbConnection) => {
        const { a, b } = await show(db);
        await drag(db, PAGE2, [
            { id: a, at: [100, 50] },
            { id: b, at: [120, 50] },
        ]);
        const shape = await shapeAt(db, 17, [a, b]);
        useTimelineSelectionStore
            .getState()
            .setPageBoxes(
                PAGE_BOXES.map((box, i) => ({ ...box, name: String(i + 1) })),
            );
        return { a, b, shape };
    };

    /**
     * The nudge through `plan`: what it says, and where a and b stand on pages 2 and 3 once its
     * Keep Pages 3–4 as before is taken
     */
    const nudgeAndKeep = async (
        db: DbConnection,
        plan: CanvasEditPlan,
    ): Promise<{ said: string[]; page2: XY[]; page3: XY[] }> => {
        const { a, b, shape } = await followedShow(db);
        const info = vi.spyOn(toast, "info").mockImplementation(() => 0);
        const { ok } = await editShape(db, shape, plan, 10);
        expect(ok).toBe(true);
        await vi.waitFor(() => expect(info).toHaveBeenCalled());
        const said = info.mock.calls.map((c) => String(c[0]));
        const options = info.mock.calls.at(-1)![1] as {
            action: { label: string; onClick: () => void };
        };
        expect(options.action.label).toBe("Keep Pages 3–4 as before");
        options.action.onClick();
        await vi.waitFor(() => expect(at(a, 25)).toEqual([100, 50]));
        await timelineResolverSettled();
        return {
            said,
            page2: [at(a, 17), at(b, 17)],
            page3: [at(a, 25), at(b, 25)],
        };
    };

    const FOLLOWED =
        "Pages 3–4 had no positions of their own for these marchers, so they changed too";

    it("a range edit of the shape's window (as before the count target) offers Only Page N", async ({
        db,
        marchersAndPages: _,
    }) => {
        expect(await nudgeAndKeep(db, windowPlan(9, 17))).toEqual({
            said: [FOLLOWED],
            page2: [
                [110, 50],
                [130, 50],
            ],
            page3: [
                [100, 50],
                [120, 50],
            ],
        });
    });

    it("the count target at the shape's count offers the same, and keeps the later pages the same way", async ({
        db,
        marchersAndPages: _,
    }) => {
        const plan = shapeEditPlan(
            17,
            windowPlan(9, 17),
            rangeState(9, 17),
            false,
        );
        expect(plan.ok && plan.target.kind).toBe("count");
        expect(await nudgeAndKeep(db, plan)).toEqual({
            said: [FOLLOWED],
            page2: [
                [110, 50],
                [130, 50],
            ],
            page3: [
                [100, 50],
                [120, 50],
            ],
        });
    });
});
