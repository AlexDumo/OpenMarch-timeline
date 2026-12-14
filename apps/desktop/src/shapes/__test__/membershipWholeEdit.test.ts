import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { type DbConnection, describeDbTests } from "@/test/base";
import { readShowTiming } from "@/timeline/showTiming";
import {
    resolverSpans,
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
import { standsUntil } from "../placed/dragJudge";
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
        standsUntil: (id) => standsUntil(resolverSpans(resolver(), id), end),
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
        const everyone = await pages(db);
        const ids = everyone.slice(0, 8);
        const placed = await circle(db, ids, { x: 100, y: 100 }, HOME, 0);
        expect(placed.beat).toBe(0);
        return { ids, placed, other: everyone[20]! };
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

    /** The home circle, all Held on page 1; member 1 dragged off there, so page 1 has a mark of 7 */
    const pageOneMark = async (db: DbConnection) => {
        const circle0 = await homeCircle(db);
        const members = circle0.ids;
        await holdFromPreviousPage({
            db,
            pageBox: { start: 1, end: 9 },
            marcherIds: members,
        });
        await timelineResolverSettled();
        expect(
            await drag(db, 1, 9, [{ marcherId: members[0]!, ...FAR }]),
        ).toEqual([[members[0]]]);
        const nine = (await readAllShapeRecipes(db)).find((r) => r.beat === 9)!;
        expect(ids(nine.members)).toEqual(sorted(members.slice(1)));
        return circle0;
    };

    for (const withOther of [false, true])
        it(`a drag of a starting spot after a later mark took over keeps count 0 one shape, and it leaves that mark too${withOther ? " (an unrelated marcher selected too)" : ""}`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { ids: members, placed, other } = await pageOneMark(db);
            // With the start flag at 0, member 3's starting spot moves: it leaves the circle there
            const moves = [{ marcherId: members[2]!, x: 400, y: 50 }];
            if (withOther) moves.push({ marcherId: other, x: 500, y: 80 });
            await drag(db, 0, 9, moves);
            expect(at(members[2]!, 0)).toEqual({ x: 400, y: 50 });
            const marks = await oneAtEachCount(db, placed.shapeKey);
            const zero = marks.find((r) => r.beat === 0)!;
            expect(zero.members).toEqual(
                placed.members.filter((m) => m.marcherId !== members[2]),
            );
            // Dragged at the playhead too: it left page 1's mark, whoever else was selected
            const nine = marks.find((r) => r.beat === 9)!;
            expect(ids(nine.members)).toEqual(
                sorted(members.slice(1).filter((id) => id !== members[2])),
            );
            for (const beat of [0, 9]) {
                const [shown] = await shownAt(db, beat);
                expect(shown!.open).toEqual([]);
            }
        });

    /** `members` moved by `DELTA` */
    const movedBy = (
        members: readonly StoredShapeRecipe["members"][number][],
    ) => members.map((m) => ({ ...m, x: m.x + DELTA.x, y: m.y + DELTA.y }));
    const sameSpots = (
        a: readonly { marcherId: number; slot: number; x: number; y: number }[],
        b: readonly { marcherId: number; slot: number; x: number; y: number }[],
    ) => {
        expect(a.map((m) => [m.marcherId, m.slot])).toEqual(
            b.map((m) => [m.marcherId, m.slot]),
        );
        a.forEach((m, i) => expect(close(m, b[i]!)).toBe(true));
    };

    // Matrix row D4 (membership-rule.md). Under #1756 the seven left count 0's mark, which kept
    // only member 1. Now nobody leaves a shape because the shape was moved: seven of the eight
    // standing in it there traveled with it, so it moves with them, and member 1 (it walked off
    // on page 1) is shown off its spot at count 0
    it("a drag together of a page's mark, all Held from their starting spots, moves it at the playhead and count 0's mark with them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { ids: members, placed } = await pageOneMark(db);
        const seven = members.slice(1);
        const moves = by(seven, 9);
        await drag(db, 0, 9, moves);
        for (const m of moves) expect(close(at(m.marcherId, 9), m)).toBe(true);
        const marks = await oneAtEachCount(db, placed.shapeKey);
        const [shown, ...rest] = await shownAt(db, 9);
        expect(rest).toEqual([]);
        expect(shown!.recipe.beat).toBe(9);
        expect(shown!.open).toEqual([]);
        expect(ids(shown!.recipe.members)).toEqual(sorted(seven));
        for (const m of shown!.recipe.members)
            expect(close(m, at(m.marcherId, 9))).toBe(true);
        // Count 0 keeps all eight, moved with the seven
        const zero = marks.find((r) => r.beat === 0)!;
        sameSpots(zero.members, movedBy(placed.members));
        const [atZero] = await shownAt(db, 0);
        expect(atZero!.open.map((o) => o.marcherId)).toEqual([members[0]]);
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
        // Matrix row D6. At count 0 six of the eight standing in it (those Held from their
        // starting spots) traveled with the shape, so count 0's mark moves with them; the swapped
        // two, whose own moves start from their spots, are shown off them there. Under #1756 the
        // six left it and it kept only the two
        const zero = marks.find((r) => r.beat === 0)!;
        sameSpots(zero.members, movedBy(placed.members));
        expect(marks.map((r) => r.beat)).toEqual([0]);
        // At 9 it moved whole, everyone where they were dragged
        const [shown9, ...rest] = await shownAt(db, 9);
        expect(rest).toEqual([]);
        expect(shown9!.open).toEqual([]);
        expect(shown9!.recipe.members).toHaveLength(ids.length);
        for (const m of shown9!.recipe.members)
            expect(close(m, at(m.marcherId, 9))).toBe(true);
    });

    // Matrix row D5 (from #1756, its expectation changed). #1756 saved the shape at the playhead
    // and left count 0 with only the eighth. Now count 0's mark moves with the seven (more than
    // half of the eight standing in it there), so it is the one mark, carried to 9 (findings 4, 5)
    for (const eighth of ["walked off on page 1", "taken by a later circle"])
        it(`a drag together at the playhead of seven Held from their starting spots, the eighth ${eighth}, moves count 0's mark with them`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { ids: members, placed } = await homeCircle(db);
            const seven = members.slice(0, 7);
            const last = members[7]!;
            if (eighth === "walked off on page 1") {
                // With no shape upkeep: an open spot at 9
                await moveMarchersInTarget({
                    db,
                    target: { kind: "range", start: 1, end: 9 },
                    moves: [{ marcherId: last, ...FAR }],
                });
                await timelineResolverSettled();
            } else {
                const everyone = resolver().marcherIds();
                await circle(
                    db,
                    [last, ...everyone.slice(8, 12)],
                    { x: 300, y: 300 },
                    range(1, 9),
                    9,
                );
            }
            await holdFromPreviousPage({
                db,
                pageBox: { start: 1, end: 9 },
                marcherIds: seven,
            });
            await timelineResolverSettled();
            const moves = by(seven, 9);
            await drag(db, 0, 9, moves);
            for (const m of moves)
                expect(close(at(m.marcherId, 9), m)).toBe(true);
            const marks = await oneAtEachCount(db, placed.shapeKey);
            // One mark: count 0's, all eight still listed, moved with the seven
            expect(marks.map((r) => r.beat)).toEqual([0]);
            sameSpots(marks[0]!.members, movedBy(placed.members));
            // Carried to the playhead: everyone dragged stands in it there, and at 0 and 4
            for (const beat of [0, 4, 9]) {
                const shown = (await shownAt(db, beat)).find(
                    (b) => b.recipe.shapeKey === placed.shapeKey,
                );
                expect(shown).toBeDefined();
                expect(shown!.recipe.beat).toBe(0);
                const standing = shown!.recipe.members.filter(
                    (m) => m.marcherId !== last,
                );
                expect(ids(standing)).toEqual(sorted(seven));
                for (const m of standing)
                    expect(close(m, at(m.marcherId, beat))).toBe(true);
            }
            // The eighth's spot stays open at 9, moved with the rest: left, or empty where the
            // later circle took it
            const shown9 = (await shownAt(db, 9)).find(
                (b) => b.recipe.shapeKey === placed.shapeKey,
            )!;
            expect(shown9.open.map((o) => [o.marcherId, o.taken])).toEqual([
                [last, eighth !== "walked off on page 1"],
            ]);
        });

    /** The home circle, all Held on pages 1–2; member 1 dragged off on page 1: a mark of 7 at 9 */
    const twoPageHold = async (db: DbConnection) => {
        const circle0 = await homeCircle(db);
        const members = circle0.ids;
        for (const start of [1, 9])
            await holdFromPreviousPage({
                db,
                pageBox: { start, end: start + 8 },
                marcherIds: members,
            });
        await timelineResolverSettled();
        expect(
            await drag(db, 1, 9, [{ marcherId: members[0]!, ...FAR }]),
        ).toEqual([[members[0]]]);
        const nine = (await readAllShapeRecipes(db)).find((r) => r.beat === 9)!;
        expect(ids(nine.members)).toEqual(sorted(members.slice(1)));
        return circle0;
    };

    // Matrix row D7 (from #1756; count 0 checked too)
    it("a drag at 17 of one Held from its starting spot over pages 1–2 takes it out of count 0's and page 1's marks", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { ids: members, placed } = await twoPageHold(db);
        const gone = members[1]!;
        await drag(db, 0, 17, [{ marcherId: gone, x: 400, y: 50 }]);
        expect(at(gone, 9)).toEqual({ x: 400, y: 50 });
        const marks = await oneAtEachCount(db, placed.shapeKey);
        expect(marks.map((r) => r.beat).sort((p, q) => p - q)).toEqual([0, 9]);
        const zero = marks.find((r) => r.beat === 0)!;
        expect(zero.members).toEqual(
            placed.members.filter((m) => m.marcherId !== gone),
        );
        const nine = marks.find((r) => r.beat === 9)!;
        expect(ids(nine.members)).toEqual(sorted(members.slice(2)));
        // Everyone it still lists stands on their spot there
        for (const m of nine.members)
            expect(close(m, at(m.marcherId, 9))).toBe(true);
    });

    // Matrix row D8 (from #1756; count 0 checked too)
    it("a drag together at 17 of page 1's mark, Held from their starting spots over pages 1–2, moves that mark and count 0's", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { ids: members, placed } = await twoPageHold(db);
        const seven = members.slice(1);
        const moves = by(seven, 17);
        await drag(db, 0, 17, moves);
        for (const m of moves) {
            expect(close(at(m.marcherId, 9), m)).toBe(true);
            expect(close(at(m.marcherId, 17), m)).toBe(true);
        }
        const marks = await oneAtEachCount(db, placed.shapeKey);
        expect(marks.map((r) => r.beat).sort((p, q) => p - q)).toEqual([0, 9]);
        for (const beat of [9, 17]) {
            const [shown, ...rest] = await shownAt(db, beat);
            expect(rest).toEqual([]);
            expect(shown!.open).toEqual([]);
            expect(ids(shown!.recipe.members)).toEqual(sorted(seven));
            for (const m of shown!.recipe.members)
                expect(close(m, at(m.marcherId, beat))).toBe(true);
        }
        // Nobody removed at count 0: it moved with the seven
        const zero = marks.find((r) => r.beat === 0)!;
        sameSpots(zero.members, movedBy(placed.members));
    });

    // Matrix row C1 (from #1756)
    it("a drag of a Held shape's hold, the start flag before it, moves the shape at its own count", async ({
        db,
        marchersAndPages: _,
    }) => {
        const everyone = await pages(db);
        const members = everyone.slice(0, 8);
        const placed = await circle(
            db,
            members,
            { x: 100, y: 100 },
            range(9, 17),
            17,
        );
        expect(placed.beat).toBe(17);
        for (const start of [17, 25])
            await holdFromPreviousPage({
                db,
                pageBox: { start, end: start + 8 },
                marcherIds: members,
            });
        await timelineResolverSettled();
        const moves = by(members, 25);
        await drag(db, 9, 25, moves);
        for (const m of moves) expect(close(at(m.marcherId, 17), m)).toBe(true);
        // Its own mark at 17 moved; no copy at the playhead
        const marks = await oneAtEachCount(db, placed.shapeKey);
        expect(marks.map((r) => r.beat)).toEqual([17]);
        for (const m of marks[0]!.members)
            expect(close(m, at(m.marcherId, 17))).toBe(true);
    });

    it("a drag of more marchers than one statement can bind still keeps its shapes", async ({
        db,
        marchersAndPages: _,
    }) => {
        const everyone = await pages(db);
        const members = everyone.slice(0, 8);
        const placed = await circle(
            db,
            members,
            { x: 100, y: 100 },
            range(9, 17),
            9,
        );
        // The circle dragged whole, among 40,000 more ids (SQLite binds at most 32,766 at once)
        const many = Array.from({ length: 40_000 }, (_, i) => 100_000 + i);
        const moves = [
            ...by(members, 17),
            ...many.map((marcherId) => ({ marcherId, x: 0, y: 0 })),
        ];
        const membership = boxMembershipEdit({
            moves,
            beat: 17,
            positionOf: (id, b = 17) => (id >= 100_000 ? undefined : at(id, b)),
        });
        const written = moves.map((m) => m.marcherId);
        expect(
            await membership.afterWrite(db as never, 17, written, [
                { beat: 17, ids: written },
            ]),
        ).toBe(true);
        const [moved] = (await readAllShapeRecipes(db)).filter(
            (r) => r.shapeKey === placed.shapeKey,
        );
        for (const m of moved!.members) {
            const was = placed.members.find(
                (p) => p.marcherId === m.marcherId,
            )!;
            expect(close(m, { x: was.x + DELTA.x, y: was.y + DELTA.y })).toBe(
                true,
            );
        }
    });
});
