import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { type DbConnection, describeDbTests } from "@/test/base";
import { readShowTiming } from "@/timeline/showTiming";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import type { CanvasEditPlan } from "@/timeline/timelineCoordinateWrites";
import { createLastPage, deletePages } from "@/db-functions/page";
import { moveMarchersInTarget } from "@/db-functions/timelineMoves";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import {
    readAllShapeRecipes,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
import { circleTool } from "../circle/circleTool";
import { boxMembershipEdit } from "../placed/boxMembership";
import { boxesAt } from "../placed/placedBox";
import { placementOf, writePlacement } from "../tool/shapePlacement";
import type { ToolEnv } from "../tool/toolKind";
import { openTool, pointerMove, press, release } from "../tool/toolMachine";
import type { ShapeContext, XY } from "../types";

/**
 * A drag's shape upkeep (`boxMembershipEdit`) judged on the whole edit: shapes a later shape took
 * a member of, and shapes at the starting spots (count 0) when the drag moves those. Pages 1–4 are
 * empty pages of 8 counts, so page N's box is `[8N − 7, 8N + 1)`.
 */

afterEach(() => stopTimelineResolver());

const STEP = 10;
const env: ToolEnv = {
    stepPx: STEP,
    snap: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };
const FAR = { x: 600, y: 600 };
const DELTA = { x: 30, y: 10 };

const resolver = () => useTimelineResolverStore.getState().resolver!;
const at = (id: number, beat: number): XY => {
    const [x, y] = resolver().positionAt(id, beat);
    return { x, y };
};
const close = (a: XY, b: XY) =>
    Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
const range = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "range", start, end },
    beat: end,
});
const HOME: CanvasEditPlan = { ok: true, target: { kind: "home" }, beat: 0 };

const shownAt = async (db: DbConnection, beat: number) =>
    boxesAt({
        recipes: await readAllShapeRecipes(db),
        beat,
        positionOf: (id) => at(id, beat),
    });

/** Pages 1–4 of 8 counts, nobody moved; the show's marcher ids */
async function pages(db: DbConnection): Promise<number[]> {
    const all = [...(await readShowTiming(db)).pages].sort(
        (a, b) => a.order - b.order,
    );
    await deletePages({
        db,
        pageIds: new Set(all.filter((p) => p.order >= 2).map((p) => p.id)),
    });
    for (let i = 0; i < 3; i++) await createLastPage({ db, newPageCounts: 8 });
    await startTimelineResolver(db);
    return resolver().marcherIds();
}

/** A circle of `ids` centred at `center`, placed by `plan` (read at `beat`); its recipe */
async function circle(
    db: DbConnection,
    ids: readonly number[],
    center: XY,
    plan: CanvasEditPlan,
    beat: number,
): Promise<StoredShapeRecipe> {
    const before = new Set((await readAllShapeRecipes(db)).map((r) => r.id));
    let tool = openTool(
        circleTool,
        ids.map((id, i) => ({ id, at: at(id, beat), drillRank: i })),
    );
    tool = press(tool, center, env);
    tool = pointerMove(tool, { x: center.x + 40, y: center.y }, env);
    tool = release(tool, ctx);
    expect(
        await writePlacement(
            placementOf(tool, ctx)!,
            new QueryClient(),
            "err",
            plan,
        ),
    ).toBe(true);
    await timelineResolverSettled();
    return (await readAllShapeRecipes(db)).find((r) => !before.has(r.id))!;
}

/** A drag on the field with the window `[start, end]`, shapes kept up to date; who left */
async function drag(
    db: DbConnection,
    start: number,
    end: number,
    moves: { marcherId: number; x: number; y: number }[],
) {
    const membership = boxMembershipEdit({
        moves,
        beat: end,
        positionOf: (id, b = end) => at(id, b),
    });
    await moveMarchersInTarget({
        db,
        target: { kind: "range", start, end },
        moves,
        afterWrite: membership.afterWrite,
    });
    await timelineResolverSettled();
    return membership.leaves.map((l) => l.left);
}

const sorted = (xs: readonly number[]) => [...xs].sort((p, q) => p - q);
const ids = (members: readonly { marcherId: number }[]) =>
    sorted(members.map((m) => m.marcherId));

const by = (ids: readonly number[], beat: number) =>
    ids.map((id) => {
        const p = at(id, beat);
        return { marcherId: id, x: p.x + DELTA.x, y: p.y + DELTA.y };
    });

describeDbTests("A drag's shape upkeep, judged on the whole edit", (it) => {
    /** Circle 1 of 8 on page 2; on page 3 circle 2 takes its last member and four others */
    const twoCircles = async (db: DbConnection) => {
        const ids = await pages(db);
        const one = ids.slice(0, 8);
        const two = [one[7]!, ...ids.slice(8, 12)];
        const first = await circle(
            db,
            one,
            { x: 100, y: 100 },
            range(9, 17),
            9,
        );
        const second = await circle(
            db,
            two,
            { x: 300, y: 300 },
            range(17, 25),
            17,
        );
        return { one, two, first, second, kept: one.slice(0, 7) };
    };

    it("a drag of both, the second Held, moves each whole (the taken member stays the second's)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { one, two, first, second, kept } = await twoCircles(db);
        await holdFromPreviousPage({
            db,
            pageBox: { start: 25, end: 33 },
            marcherIds: two,
        });
        await timelineResolverSettled();
        const moves = by([...kept, ...two], 33);
        expect(await drag(db, 17, 33, moves)).toEqual([]);
        for (const m of moves) expect(close(at(m.marcherId, 33), m)).toBe(true);
        const shown = await shownAt(db, 33);
        const firstShown = shown.find(
            (b) => b.recipe.shapeKey === first.shapeKey,
        );
        const secondShown = shown.find(
            (b) => b.recipe.shapeKey === second.shapeKey,
        );
        expect(firstShown).toBeDefined();
        expect(secondShown).toBeDefined();
        expect(ids(firstShown!.recipe.members)).toEqual(sorted(kept));
        // Its own mark at 33, without the member the second took
        expect(firstShown!.recipe.beat).toBe(33);
        expect(firstShown!.open).toEqual([]);
        expect(ids(firstShown!.recipe.members)).not.toContain(one[7]);
        expect(secondShown!.open).toEqual([]);
        expect(
            secondShown!.recipe.members.map((m) => m.marcherId).sort(),
        ).toEqual([...two].sort());
    });

    it("a drag of the first's own members leaves the taken member to the second", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { one, first, second, kept } = await twoCircles(db);
        expect(await drag(db, 25, 33, by(kept, 33))).toEqual([]);
        const marks = (await readAllShapeRecipes(db)).filter(
            (r) => r.shapeKey === first.shapeKey && r.beat === 33,
        );
        expect(marks).toHaveLength(1);
        expect(ids(marks[0]!.members)).toEqual(sorted(kept));
        const shown = await shownAt(db, 33);
        const secondShown = shown.find(
            (b) => b.recipe.shapeKey === second.shapeKey,
        )!;
        expect(secondShown.open).toEqual([]);
        expect(secondShown.recipe.members.map((m) => m.marcherId)).toContain(
            one[7],
        );
    });

    /** A circle of 8 at the starting spots (count 0) */
    const homeCircle = async (db: DbConnection) => {
        const ids = (await pages(db)).slice(0, 8);
        const placed = await circle(db, ids, { x: 100, y: 100 }, HOME, 0);
        expect(placed.beat).toBe(0);
        return { ids, placed };
    };

    /** Each count's recipes of `key`: never two at one count */
    const oneAtEachCount = async (db: DbConnection, key: number) => {
        const marks = (await readAllShapeRecipes(db)).filter(
            (r) => r.shapeKey === key,
        );
        const counts = marks.map((r) => r.beat);
        expect(new Set(counts).size).toBe(counts.length);
        return marks;
    };

    it("a drag of a starting spot after a later mark took over keeps count 0 one shape", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { ids, placed } = await homeCircle(db);
        await holdFromPreviousPage({
            db,
            pageBox: { start: 1, end: 9 },
            marcherIds: ids,
        });
        await timelineResolverSettled();
        // Member 1 dragged off on page 1: it leaves, page 1 gets its own mark
        expect(await drag(db, 1, 9, [{ marcherId: ids[0]!, ...FAR }])).toEqual([
            [ids[0]],
        ]);
        // With the start flag at 0, member 3's starting spot moves: it leaves the circle there
        await drag(db, 0, 9, [{ marcherId: ids[2]!, x: 400, y: 50 }]);
        expect(at(ids[2]!, 0)).toEqual({ x: 400, y: 50 });
        const marks = await oneAtEachCount(db, placed.shapeKey);
        const zero = marks.find((r) => r.beat === 0)!;
        expect(zero.members).toEqual(
            placed.members.filter((m) => m.marcherId !== ids[2]),
        );
        const [shown0] = await shownAt(db, 0);
        expect(shown0!.open).toEqual([]);
    });

    it("a whole drag with the start flag at 0 of a swapped circle at count 0 keeps it shown and count 0 one shape", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { ids, placed } = await homeCircle(db);
        const spot = (id: number) => {
            const m = placed.members.find((x) => x.marcherId === id)!;
            return { x: m.x, y: m.y };
        };
        const [a, b] = ids as [number, number];
        expect(
            await drag(db, 1, 9, [
                { marcherId: a, ...spot(b) },
                { marcherId: b, ...spot(a) },
            ]),
        ).toEqual([]);
        await holdFromPreviousPage({
            db,
            pageBox: { start: 1, end: 9 },
            marcherIds: ids.slice(2),
        });
        await timelineResolverSettled();
        const moves = by(ids, 9);
        await drag(db, 0, 9, moves);
        for (const m of moves) expect(close(at(m.marcherId, 9), m)).toBe(true);
        const marks = await oneAtEachCount(db, placed.shapeKey);
        // At count 0 only the six Held from their starting spots moved: they leave it there, and
        // the swapped two, whose own moves start from theirs, keep their own spots
        const zero = marks.find((r) => r.beat === 0)!;
        expect(zero.members).toEqual(
            placed.members.filter(
                (m) => m.marcherId === a || m.marcherId === b,
            ),
        );
        // At 9 it moved whole, everyone where they were dragged
        const [shown9, ...rest] = await shownAt(db, 9);
        expect(rest).toEqual([]);
        expect(shown9!.open).toEqual([]);
        expect(shown9!.recipe.members).toHaveLength(ids.length);
        for (const m of shown9!.recipe.members)
            expect(close(m, at(m.marcherId, 9))).toBe(true);
    });
});
