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
import { moveMarchersAndOfferFollowUp } from "@/timeline/timelineMoveThemToo";
import { useBasicLocksStore } from "@/timeline/basicLocks";
import { useIsolationPlanStore } from "@/timeline/timelineIsolationPlan";
import { readStoredTimelineMemberships } from "@/timeline/useTimelineSelectionHost";
import {
    useTimelineSelectionStore,
    type PageBox,
} from "@/stores/TimelineSelectionStore";
import { performRedo, performUndo } from "@/db-functions/history";
import { createLastPage, deletePages } from "@/db-functions/page";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "@/db-functions/timelineMoves";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import {
    readAllShapeRecipes,
    saveShapeRecipeInTransaction,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
import { circleTool } from "../circle/circleTool";
import { boxMembershipEdit } from "../placed/boxMembership";
import type { MarkRide, StandingSpan } from "../placed/dragJudge";
import { boxesAt } from "../placed/placedBox";
import { placementOf, writePlacement } from "../tool/shapePlacement";
import type { ToolEnv } from "../tool/toolKind";
import { openTool, pointerMove, press, release } from "../tool/toolMachine";
import type { ShapeContext, XY } from "../types";

/**
 * **The membership rule's test matrix** (ADR 0006 §9.3; `membership-rule.md` section 3), each row
 * a scenario of the same id in the design's runnable model (`membership-rule-model.mjs`), run on
 * the database through the app's own drag write (`moveMarchersAndOfferFollowUp`): pages of 8
 * counts (page N's box is `[8N − 7, 8N + 1)`), a circle of 8 with members m0 to m7. Model ids are
 * the show's marchers in order. Every row also checks that no shape has two marks at one count,
 * and that one undo of its last drag gives back the recipes exactly, and one redo the result.
 *
 * Rows R1 to R7 and N1 to N1b are cases the model leaves out: marchers trading spots in one edit
 * while only some of them are Held, a shape over marchers standing in another shape that is
 * dragged whole, a drag onto an away member's spot at the shape's own count and at a carried one,
 * a whole drag with a member away, and Basic whole drags with most or half the members locked.
 *
 * Then what the model leaves out: a move cutting into a standing span (any layer), an isolated
 * move's edit, Basic's locks, and the cost case (G1).
 */

afterEach(() => {
    stopTimelineResolver();
    useBasicLocksStore.setState({ boxes: [], locked: new Map() });
    useIsolationPlanStore.getState().set(null);
    useTimelineSelectionStore.getState().reset();
});

const STEP = 10;
const env: ToolEnv = {
    stepPx: STEP,
    snap: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };
const D = { x: 30, y: 10 };
const FAR = { x: 600, y: 600 };
const ids8 = [0, 1, 2, 3, 4, 5, 6, 7];
const seven = [1, 2, 3, 4, 5, 6, 7];

const resolver = () => useTimelineResolverStore.getState().resolver!;
const close = (a: XY, b: XY) =>
    Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
const plus = (p: XY, d: XY) => ({ x: p.x + d.x, y: p.y + d.y });
const range = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "range", start, end },
    beat: end,
});
const HOME: CanvasEditPlan = { ok: true, target: { kind: "home" }, beat: 0 };
const sorted = (xs: readonly number[]) => [...xs].sort((p, q) => p - q);

type Move = { marcherId: number; x: number; y: number };
/** A recipe as the tests compare it: members by marcher, spots kept */
type Marks = Awaited<ReturnType<typeof readAllShapeRecipes>>;

/** Pages 1–`pages` of 8 counts, nobody moved; the show's marcher ids */
async function show(db: DbConnection, pages = 4): Promise<number[]> {
    const all = [...(await readShowTiming(db)).pages].sort(
        (a, b) => a.order - b.order,
    );
    await deletePages({
        db,
        pageIds: new Set(all.filter((p) => p.order >= 2).map((p) => p.id)),
    });
    for (let i = 0; i < pages - 1; i++)
        await createLastPage({ db, newPageCounts: 8 });
    await startTimelineResolver(db);
    return resolver().marcherIds();
}

/**
 * The model's world on the database: `place`, `hold`, `drag`, `by` and `to` as in
 * `membership-rule-model.mjs`, on model ids (the show's marchers in order), and reads of the result
 */
async function world(db: DbConnection) {
    const everyone = await show(db);
    const M = (i: number) => everyone[i]!;
    const modelId = new Map(everyone.map((id, i) => [id, i]));
    const pos = (i: number, beat: number): XY => {
        const [x, y] = resolver().positionAt(M(i), beat);
        return { x, y };
    };
    const atId = (id: number, beat: number): XY => {
        const [x, y] = resolver().positionAt(id, beat);
        return { x, y };
    };
    const recipes = () => readAllShapeRecipes(db);
    let last: { before: Marks; after: Marks } | null = null;
    const shown = async (c: number) =>
        boxesAt({
            recipes: await recipes(),
            beat: c,
            positionOf: (id) => atId(id, c),
        });
    /** The shape `key` as shown at `c`: its mark in force there */
    const shownAs = async (key: number, c: number) =>
        (await shown(c)).find(
            (b) =>
                b.recipe.shapeKey === key &&
                (b.carried === true || b.recipe.beat === c),
        );
    const api = {
        M,
        pos,
        /** A circle of `ids` placed at count `c` (its members land there; at 0 they start there) */
        async place(
            ids: readonly number[],
            c: number,
            center: XY = { x: 100, y: 100 },
            start = Math.max(c - 8, 0),
        ): Promise<StoredShapeRecipe> {
            const before = new Set((await recipes()).map((r) => r.id));
            let tool = openTool(
                circleTool,
                ids.map((i, k) => ({ id: M(i), at: pos(i, c), drillRank: k })),
            );
            tool = press(tool, center, env);
            tool = pointerMove(tool, { x: center.x + 40, y: center.y }, env);
            tool = release(tool, ctx);
            expect(
                await writePlacement(
                    placementOf(tool, ctx)!,
                    new QueryClient(),
                    "err",
                    c === 0 ? HOME : range(start, c),
                ),
            ).toBe(true);
            await timelineResolverSettled();
            return (await recipes()).find((r) => !before.has(r.id))!;
        },
        /** `ids` Held from the previous page over every page in `[start, end)` */
        async hold(ids: readonly number[], start: number, end: number) {
            for (let s = start; s < end; s += 8)
                await holdFromPreviousPage({
                    db,
                    pageBox: { start: s, end: s + 8 },
                    marcherIds: ids.map(M),
                });
            await timelineResolverSettled();
        },
        /** A move written with no shape upkeep: `id` to `to` over `[start, end)` */
        async rows(
            ids: readonly number[],
            start: number,
            end: number,
            to: (i: number) => XY,
        ) {
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start, end },
                moves: ids.map((i) => ({ marcherId: M(i), ...to(i) })),
            });
            await timelineResolverSettled();
        },
        /**
         * A mark of a shape of its own at count `c`, listing `spots` (each member on its spot): those
         * marked `arrives` walk there over `[start, c)` in the same edit, the rest stand there already
         */
        async mark(
            c: number,
            start: number,
            spots: readonly {
                i: number;
                x: number;
                y: number;
                arrives: boolean;
            }[],
        ): Promise<number> {
            let id = -1;
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start, end: c },
                moves: spots
                    .filter((s) => s.arrives)
                    .map((s) => ({ marcherId: M(s.i), x: s.x, y: s.y })),
                afterWrite: async (tx, beat) => {
                    id = await saveShapeRecipeInTransaction({
                        tx,
                        beat,
                        recipe: {
                            kind: "block",
                            kindVersion: 1,
                            params: {
                                center: { x: 100, y: 100 },
                                rotation: 0,
                                files: spots.length,
                                across: 10,
                                deep: 10,
                                pattern: "grid",
                                shortRank: "center",
                                shortRankAt: "back",
                                spots: spots.length,
                            },
                            orderMode: "nearest",
                            reverse: false,
                        },
                        members: spots.map((s, slot) => ({
                            marcherId: M(s.i),
                            slot,
                            x: s.x,
                            y: s.y,
                        })),
                    });
                },
            });
            await timelineResolverSettled();
            return (await recipes()).find((r) => r.id === id)!.shapeKey;
        },
        /**
         * A drag at count `B` with the window starting at `S` (Expert's start flag), through the
         * app's drag write; count 0 edits the starting spots. With `ride`, through the upkeep
         * directly, rule 2(b) as given
         */
        async drag(
            B: number,
            S: number,
            moves: readonly Move[],
            opts: {
                ride?: MarkRide;
                target?: TimelineEditTarget;
                /** The marchers' spans as the judge reads them (the resolver's, unless given) */
                spansOf?: (id: number) => readonly StandingSpan[];
            } = {},
        ) {
            const before = await recipes();
            const target: TimelineEditTarget =
                opts.target ??
                (B === 0
                    ? { kind: "home" }
                    : { kind: "range", start: S, end: B });
            if (opts.ride || opts.spansOf) {
                const membership = boxMembershipEdit({
                    moves,
                    beat: B,
                    positionOf: (id, b = B) => atId(id, b),
                    spansOf:
                        opts.spansOf ?? ((id) => resolverSpans(resolver(), id)),
                    ride: opts.ride,
                });
                await moveMarchersInTarget({
                    db,
                    target,
                    moves,
                    afterWrite: membership.afterWrite,
                });
            } else
                await moveMarchersAndOfferFollowUp({
                    database: db,
                    target,
                    moves,
                    quiet: true,
                });
            await timelineResolverSettled();
            last = { before, after: await recipes() };
        },
        by: (ids: readonly number[], B: number, d: XY = D): Move[] =>
            ids.map((i) => ({ marcherId: M(i), ...plus(pos(i, B), d) })),
        to: (i: number, p: XY): Move => ({ marcherId: M(i), x: p.x, y: p.y }),
        /** Shape `key`'s marks, by count */
        async of(key: number) {
            return (await recipes())
                .filter((r) => r.shapeKey === key)
                .sort((a, b) => a.beat - b.beat);
        },
        async counts(key: number) {
            return (await api.of(key)).map((r) => r.beat);
        },
        /** Who shape `key`'s mark at `count` lists, as model ids */
        async listedAt(key: number, count: number) {
            const mark = (await api.of(key)).find((r) => r.beat === count);
            return sorted(
                (mark?.members ?? []).map((m) => modelId.get(m.marcherId)!),
            );
        },
        shown,
        shownAs,
        /** Whether shape `key` reads whole at `c`, with each of `ids` standing in it */
        async everyoneOn(key: number, c: number, ids: readonly number[]) {
            const b = await shownAs(key, c);
            return (
                !!b &&
                b.open.length === 0 &&
                ids.every((i) =>
                    b.recipe.members.some(
                        (m) => m.marcherId === M(i) && close(m, pos(i, c)),
                    ),
                )
            );
        },
        /** How shape `key` reads at each count: standing/listed, or hidden */
        async reads(key: number, counts: readonly number[]) {
            const out: string[] = [];
            for (const c of counts) {
                const b = await shownAs(key, c);
                const away = b?.open.filter((o) => !o.taken).length ?? 0;
                out.push(
                    b
                        ? `${c}:${b.recipe.members.length - away}/${b.recipe.members.length}`
                        : `${c}:hidden`,
                );
            }
            return out.join(" ");
        },
        /** Whether the last drag left every recipe as it was */
        unchanged: () => !!last && same(last.before, last.after),
        /** The invariants every row checks */
        async checkAfter() {
            // One mark per shape per count
            const keys = (await recipes()).map(
                (r) => `${r.shapeKey}@${r.beat}`,
            );
            expect(new Set(keys).size).toBe(keys.length);
            // One undo of the last drag gives the recipes back exactly; one redo, the result
            if (!last) return;
            const undo = await performUndo(db);
            expect(undo.success, undo.error?.message).toBe(true);
            await timelineResolverSettled();
            expect(await recipes()).toEqual(last.before);
            const redo = await performRedo(db);
            expect(redo.success, redo.error?.message).toBe(true);
            await timelineResolverSettled();
            expect(await recipes()).toEqual(last.after);
        },
    };
    return api;
}
type World = Awaited<ReturnType<typeof world>>;

const same = (a: Marks, b: Marks) => JSON.stringify(a) === JSON.stringify(b);
/** Member `i`'s spot in `mark` */
const spotIn = (w: World, mark: StoredShapeRecipe, i: number): XY => {
    const m = mark.members.find((x) => x.marcherId === w.M(i))!;
    return { x: m.x, y: m.y };
};
/** Whether `mark`'s spots are `placed`'s, moved by `d` */
const spotsMoved = (
    mark: StoredShapeRecipe,
    placed: StoredShapeRecipe,
    d: XY = { x: 0, y: 0 },
) =>
    mark.members.length === placed.members.length &&
    mark.members.every((m, k) => {
        const p = placed.members[k]!;
        return (
            m.marcherId === p.marcherId &&
            m.slot === p.slot &&
            close(m, plus(p, d))
        );
    });

/** The home circle, all Held on page 1; m0 dragged off there: a mark of 7 at 9 */
const pageOneMark = async (w: World) => {
    const placed = await w.place(ids8, 0);
    await w.hold(ids8, 1, 9);
    await w.drag(9, 1, [w.to(0, FAR)]);
    expect(await w.listedAt(placed.shapeKey, 9)).toEqual(seven);
    return placed;
};
/** The home circle, all Held over pages 1–2; m0 dragged off on page 1: a mark of 7 at 9 */
const twoPageHold = async (w: World) => {
    const placed = await w.place(ids8, 0);
    await w.hold(ids8, 1, 17);
    await w.drag(9, 1, [w.to(0, FAR)]);
    return placed;
};
/** Circle 1 of 8 at 17; circle 2 at 25 takes m7 and four others */
const twoCircles = async (w: World) => {
    const first = await w.place(ids8, 17);
    const two = [7, 8, 9, 10, 11];
    const second = await w.place(two, 25, { x: 300, y: 300 });
    return {
        first: first.shapeKey,
        second: second.shapeKey,
        two,
        kept: [0, 1, 2, 3, 4, 5, 6],
    };
};

interface Row {
    readonly id: string;
    readonly title: string;
    readonly run: (w: World) => Promise<void>;
}

const ROWS: Row[] = [
    // ---- A. No holds ----
    {
        id: "A1",
        title: "own mark, whole drag",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.drag(17, 9, w.by(ids8, 17));
            expect(await w.counts(k)).toEqual([17]);
            expect(await w.everyoneOn(k, 17, ids8)).toBe(true);
        },
    },
    {
        id: "A2",
        title: "own mark, one member dragged off",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.drag(17, 9, [w.to(0, FAR)]);
            expect(await w.listedAt(k, 17)).toEqual(seven);
            expect(await w.counts(k)).toEqual([17]);
        },
    },
    {
        id: "A3",
        title: "carried page, whole drag",
        run: async (w) => {
            const placed = await w.place(ids8, 17);
            const k = placed.shapeKey;
            await w.drag(25, 17, w.by(ids8, 25));
            expect(await w.counts(k)).toEqual([17, 25]);
            expect(spotsMoved((await w.of(k))[0]!, placed)).toBe(true);
            expect(await w.everyoneOn(k, 17, ids8)).toBe(true);
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
        },
    },
    {
        id: "A4",
        title: "carried page, one member dragged off",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.drag(25, 17, [w.to(0, FAR)]);
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(await w.listedAt(k, 25)).toEqual(seven);
        },
    },
    {
        id: "A5",
        title: "carried page, two members trade spots in one edit",
        run: async (w) => {
            const m = await w.place(ids8, 17);
            await w.drag(25, 17, [
                w.to(0, spotIn(w, m, 1)),
                w.to(1, spotIn(w, m, 0)),
            ]);
            expect(w.unchanged()).toBe(true);
            expect((await w.shownAs(m.shapeKey, 25))!.open).toEqual([]);
        },
    },
    {
        id: "A6",
        title: "carried page, a swap in two drags",
        run: async (w) => {
            const m = await w.place(ids8, 17);
            await w.drag(25, 17, [w.to(0, spotIn(w, m, 1))]);
            await w.drag(25, 17, [w.to(1, spotIn(w, m, 0))]);
            expect(await w.listedAt(m.shapeKey, 25)).toEqual([
                2, 3, 4, 5, 6, 7,
            ]);
            expect(await w.shown(25)).toHaveLength(1);
            expect(await w.shown(33)).toHaveLength(1);
        },
    },
    {
        id: "A7",
        title: "own mark, two members trade spots in one edit (changes from #1756: both left)",
        run: async (w) => {
            const m = await w.place(ids8, 17);
            await w.drag(17, 9, [
                w.to(0, spotIn(w, m, 1)),
                w.to(1, spotIn(w, m, 0)),
            ]);
            expect(await w.counts(m.shapeKey)).toEqual([17]);
            expect(await w.everyoneOn(m.shapeKey, 17, ids8)).toBe(true);
        },
    },
    {
        id: "A8",
        title: "a drag of marchers in no shape",
        run: async (w) => {
            await w.place(ids8, 17);
            await w.drag(25, 17, [w.to(20, FAR)]);
            expect(w.unchanged()).toBe(true);
        },
    },

    // ---- B. Held, the window wins: everyone walks (#1460) ----
    {
        id: "B1",
        title: "all Held on page 3, window from the hold's start: whole drag",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.hold(ids8, 17, 25);
            const was = ids8.map((i) => w.pos(i, 17));
            await w.drag(25, 17, w.by(ids8, 25));
            ids8.forEach((i, n) =>
                expect(close(w.pos(i, 17), was[n]!)).toBe(true),
            );
            expect(await w.counts(k)).toEqual([17, 25]);
            expect(await w.everyoneOn(k, 17, ids8)).toBe(true);
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
        },
    },
    {
        id: "B2",
        title: "all Held on page 3, window from the hold's start: one pulled out",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.hold(ids8, 17, 25);
            await w.drag(25, 17, [w.to(0, FAR)]);
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(await w.listedAt(k, 25)).toEqual(seven);
        },
    },
    {
        id: "B3",
        title: "walks on page 3; a later mark inside the rest of the hold",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.hold(ids8, 17, 33);
            await w.drag(33, 25, [w.to(7, FAR)]);
            expect(await w.listedAt(k, 33)).toHaveLength(7);
            await w.drag(25, 17, w.by(ids8, 25));
            expect(await w.counts(k)).toEqual([17, 25, 33]);
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
            expect(await w.everyoneOn(k, 33, [0, 1, 2, 3, 4, 5, 6])).toBe(true);
            expect(await w.listedAt(k, 33)).toHaveLength(7);
        },
    },

    // ---- C. Held, the window starts before the hold: the whole hold moves ----
    {
        id: "C1",
        title: "all Held on page 3, flag at 9: whole drag at 25",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.hold(ids8, 17, 25);
            await w.drag(25, 9, w.by(ids8, 25));
            expect(await w.counts(k)).toEqual([17]);
            for (const c of [17, 20, 25])
                expect(await w.everyoneOn(k, c, ids8)).toBe(true);
        },
    },
    {
        id: "C2",
        title: "all Held on page 3, flag at 9: one pulled out at 25",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.hold(ids8, 17, 25);
            await w.drag(25, 9, [w.to(0, FAR)]);
            expect(await w.counts(k)).toEqual([17]);
            expect(await w.listedAt(k, 17)).toEqual(seven);
        },
    },
    {
        id: "C3",
        title: "all Held on page 3, flag at 9: two trade spots at 25 (finding 2)",
        run: async (w) => {
            const m = await w.place(ids8, 17);
            await w.hold(ids8, 17, 25);
            await w.drag(25, 9, [
                w.to(0, spotIn(w, m, 1)),
                w.to(1, spotIn(w, m, 0)),
            ]);
            expect(await w.counts(m.shapeKey)).toEqual([17]);
            expect(await w.listedAt(m.shapeKey, 17)).toEqual(ids8);
            expect(await w.everyoneOn(m.shapeKey, 17, ids8)).toBe(true);
            expect(await w.everyoneOn(m.shapeKey, 25, ids8)).toBe(true);
        },
    },
    {
        id: "C4",
        title: "four Held, four not, flag at 9: whole drag at 25 (finding 5)",
        run: async (w) => {
            const placed = await w.place(ids8, 17);
            const k = placed.shapeKey;
            await w.hold([0, 1, 2, 3], 17, 25);
            await w.drag(25, 9, w.by(ids8, 25));
            expect(await w.counts(k)).toEqual([17, 25]);
            expect(spotsMoved((await w.of(k))[0]!, placed)).toBe(true);
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
            // Four at the new place, four on their way: hidden from 17 to 24
            expect(await w.reads(k, [17, 20, 25])).toBe(
                "17:hidden 20:hidden 25:8/8",
            );
        },
    },
    {
        id: "C5",
        title: "five Held, three not, flag at 9: whole drag at 25",
        run: async (w) => {
            const placed = await w.place(ids8, 17);
            const k = placed.shapeKey;
            await w.hold([0, 1, 2, 3, 4], 17, 25);
            await w.drag(25, 9, w.by(ids8, 25));
            expect(await w.counts(k)).toEqual([17]);
            expect(spotsMoved((await w.of(k))[0]!, placed, D)).toBe(true);
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
            expect(await w.reads(k, [17, 20, 25])).toBe("17:5/8 20:5/8 25:8/8");
        },
    },
    {
        id: "C6",
        title: "hold runs past the playhead to a later mark, flag at 9: whole drag (finding 5)",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.hold(ids8, 17, 33);
            await w.drag(33, 25, [w.to(7, FAR)]);
            await w.drag(25, 9, w.by(ids8, 25));
            expect(await w.counts(k)).toEqual([17, 33]);
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(await w.listedAt(k, 33)).toEqual([0, 1, 2, 3, 4, 5, 6]);
            expect(await w.everyoneOn(k, 17, ids8)).toBe(true);
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
            expect(await w.everyoneOn(k, 33, [0, 1, 2, 3, 4, 5, 6])).toBe(true);
        },
    },
    {
        id: "C7",
        title: "the shape's own page edited, members Held after it, a later mark inside the hold (finding 3)",
        run: async (w) => {
            const k = (await w.place(ids8, 17)).shapeKey;
            await w.hold(ids8, 17, 33);
            await w.drag(33, 25, [w.to(7, FAR)]);
            await w.drag(17, 9, w.by(ids8, 17));
            expect(await w.counts(k)).toEqual([17, 33]);
            expect(await w.everyoneOn(k, 17, ids8)).toBe(true);
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
            expect(await w.everyoneOn(k, 33, [0, 1, 2, 3, 4, 5, 6])).toBe(true);
        },
    },
    {
        id: "C9",
        title: "one Held, seven not, flag at 9: whole drag at 25 (pins rule 2(b))",
        run: async (w) => {
            const placed = await w.place(ids8, 17);
            const k = placed.shapeKey;
            await w.hold([0], 17, 25);
            await w.drag(25, 9, w.by(ids8, 25));
            expect(spotsMoved((await w.of(k))[0]!, placed)).toBe(true);
            expect(await w.counts(k)).toEqual([17, 25]);
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
        },
    },
    {
        id: "C8",
        title: "all Held on page 3, flag at 9: whole drag there and back",
        run: async (w) => {
            const placed = await w.place(ids8, 17);
            await w.hold(ids8, 17, 25);
            await w.drag(25, 9, w.by(ids8, 25));
            await w.drag(25, 9, w.by(ids8, 25, { x: -D.x, y: -D.y }));
            const now = await w.of(placed.shapeKey);
            expect(now).toHaveLength(1);
            expect(spotsMoved(now[0]!, placed)).toBe(true);
        },
    },

    // ---- D. Starting spots (count 0). A hold out of the starting spot starts at count 1 ----
    {
        id: "D1",
        title: "starting spots: whole drag at count 0",
        run: async (w) => {
            const k = (await w.place(ids8, 0)).shapeKey;
            await w.drag(0, 0, w.by(ids8, 0));
            expect(await w.counts(k)).toEqual([0]);
            expect(await w.everyoneOn(k, 0, ids8)).toBe(true);
        },
    },
    {
        id: "D2",
        title: "starting spots, everyone Held on pages 1–2, a mark of 7 at 9: whole drag at count 0 (finding 3)",
        run: async (w) => {
            const k = (await twoPageHold(w)).shapeKey;
            await w.drag(0, 0, w.by(ids8, 0));
            expect(await w.counts(k)).toEqual([0, 9]);
            expect(await w.everyoneOn(k, 0, ids8)).toBe(true);
            expect(await w.everyoneOn(k, 9, seven)).toBe(true);
            expect(await w.everyoneOn(k, 17, seven)).toBe(true);
        },
    },
    ...[false, true].map(
        (other): Row => ({
            id: other ? "D3b" : "D3",
            title: `page 1's mark of 7; one starting spot dragged at 9, flag at 0${other ? ", an unrelated marcher too" : ""}`,
            run: async (w) => {
                const k = (await pageOneMark(w)).shapeKey;
                await w.drag(9, 0, [
                    w.to(2, { x: 400, y: 50 }),
                    ...(other ? [w.to(20, FAR)] : []),
                ]);
                expect(await w.listedAt(k, 0)).toEqual([0, 1, 3, 4, 5, 6, 7]);
                expect(await w.listedAt(k, 9)).toEqual([1, 3, 4, 5, 6, 7]);
                for (const c of [0, 9])
                    expect((await w.shownAs(k, c))!.open).toEqual([]);
            },
        }),
    ),
    ...(["more than half", "all"] as const).map(
        (ride): Row => ({
            id: `D4/${ride === "all" ? "all" : "half"}`,
            title: `page 1's mark of 7, all Held from their starting spots: dragged whole at 9, flag at 0 (ride: ${ride})`,
            run: async (w) => {
                const placed = await pageOneMark(w);
                const k = placed.shapeKey;
                await w.drag(9, 0, w.by(seven, 9), { ride });
                expect(await w.everyoneOn(k, 9, seven)).toBe(true);
                expect(await w.listedAt(k, 9)).toHaveLength(7);
                expect(await w.listedAt(k, 0)).toEqual(ids8);
                // More than half: count 0 moves with the seven; all: it stays as placed
                expect(
                    spotsMoved(
                        (await w.of(k))[0]!,
                        placed,
                        ride === "all" ? undefined : D,
                    ),
                ).toBe(true);
                // As the model reads it: with "all", count 0 keeps only m0 on its spot
                expect(await w.reads(k, [0, 4, 9])).toBe(
                    ride === "all"
                        ? "0:1/8 4:hidden 9:7/7"
                        : "0:7/8 4:7/8 9:7/7",
                );
            },
        }),
    ),
    ...(["walked", "taken"] as const).flatMap((eighth) =>
        (["more than half", "all"] as const).map(
            (ride): Row => ({
                id: `D5/${eighth}/${ride === "all" ? "all" : "half"}`,
                title: `seven Held from their starting spots, the eighth ${eighth === "walked" ? "walked off on page 1" : "taken by a later circle"}: dragged whole at 9, flag at 0 (ride: ${ride}) (findings 4, 5)`,
                run: async (w) => {
                    const placed = await w.place(ids8, 0);
                    const k = placed.shapeKey;
                    const s7 = [0, 1, 2, 3, 4, 5, 6];
                    if (eighth === "walked") await w.rows([7], 1, 9, () => FAR);
                    else
                        await w.place(
                            [7, 8, 9, 10, 11],
                            9,
                            { x: 300, y: 300 },
                            1,
                        );
                    await w.hold(s7, 1, 9);
                    await w.drag(9, 0, w.by(s7, 9), { ride });
                    const b = (await w.shownAs(k, 9))!;
                    for (const i of s7) {
                        expect(
                            b.recipe.members.some(
                                (m) =>
                                    m.marcherId === w.M(i) &&
                                    close(m, w.pos(i, 9)),
                            ),
                        ).toBe(true);
                        expect(b.open.map((o) => o.marcherId)).not.toContain(
                            w.M(i),
                        );
                    }
                    expect(await w.listedAt(k, 0)).toEqual(ids8);
                    if (ride === "more than half") {
                        expect(await w.counts(k)).toEqual([0]);
                        for (const c of [0, 4]) {
                            const at = (await w.shownAs(k, c))!;
                            for (const i of s7)
                                expect(
                                    at.open.map((o) => o.marcherId),
                                ).not.toContain(w.M(i));
                        }
                    } else expect(await w.counts(k)).toEqual([0, 9]);
                    // As the model reads it
                    expect(await w.reads(k, [0, 4, 9])).toBe(
                        {
                            "walked/more than half": "0:7/8 4:7/8 9:7/8",
                            "walked/all": "0:1/8 4:hidden 9:7/8",
                            "taken/more than half": "0:7/8 4:7/8 9:7/7",
                            "taken/all": "0:1/8 4:hidden 9:7/7",
                        }[`${eighth}/${ride}`],
                    );
                },
            }),
        ),
    ),
    {
        id: "D6",
        title: "a circle at count 0, two swapped on page 1, six Held from their starting spots: dragged whole at 9, flag at 0",
        run: async (w) => {
            const m = await w.place(ids8, 0);
            await w.drag(9, 1, [
                w.to(0, spotIn(w, m, 1)),
                w.to(1, spotIn(w, m, 0)),
            ]);
            await w.hold([2, 3, 4, 5, 6, 7], 1, 9);
            await w.drag(9, 0, w.by(ids8, 9));
            const shown = await w.shown(9);
            expect(shown).toHaveLength(1);
            expect(shown[0]!.open).toEqual([]);
            expect(shown[0]!.recipe.members).toHaveLength(8);
            expect(await w.listedAt(m.shapeKey, 0)).toEqual(ids8);
            expect(await w.counts(m.shapeKey)).toEqual([0]);
            expect(await w.reads(m.shapeKey, [0, 4, 9])).toBe(
                "0:6/8 4:6/8 9:8/8",
            );
        },
    },
    {
        id: "D9",
        title: "a circle at count 0, two swapped on page 1, the rest Held from their starting spots: one pulled out at 9, flag at 0",
        run: async (w) => {
            const m = await w.place(ids8, 0);
            await w.drag(9, 1, [
                w.to(0, spotIn(w, m, 1)),
                w.to(1, spotIn(w, m, 0)),
            ]);
            await w.hold([2, 3, 4, 5, 6, 7], 1, 9);
            await w.drag(9, 0, [w.to(2, FAR)]);
            const now = await w.of(m.shapeKey);
            expect(now).toHaveLength(1);
            expect(now[0]!.members).toEqual(
                m.members.filter((x) => x.marcherId !== w.M(2)),
            );
            for (const c of [0, 9]) {
                const [b] = await w.shown(c);
                expect(b!.open).toEqual([]);
                expect(b!.recipe.members).toHaveLength(7);
            }
        },
    },
    {
        id: "D7",
        title: "Held from starting spots over pages 1–2, a mark of 7 at 9: one pulled out at 17, flag at 0",
        run: async (w) => {
            const k = (await twoPageHold(w)).shapeKey;
            await w.drag(17, 0, [w.to(1, { x: 400, y: 50 })]);
            expect(await w.counts(k)).toEqual([0, 9]);
            expect(await w.listedAt(k, 0)).not.toContain(1);
            expect(await w.listedAt(k, 9)).toEqual([2, 3, 4, 5, 6, 7]);
            expect(await w.everyoneOn(k, 9, [2, 3, 4, 5, 6, 7])).toBe(true);
        },
    },
    {
        id: "D8",
        title: "Held from starting spots over pages 1–2, a mark of 7 at 9: the seven dragged whole at 17, flag at 0",
        run: async (w) => {
            const k = (await twoPageHold(w)).shapeKey;
            await w.drag(17, 0, w.by(seven, 17));
            expect(await w.counts(k)).toEqual([0, 9]);
            expect(await w.everyoneOn(k, 9, seven)).toBe(true);
            expect(await w.everyoneOn(k, 17, seven)).toBe(true);
            expect(await w.listedAt(k, 0)).toEqual(ids8);
        },
    },

    // ---- E. Overlapping shapes ----
    {
        id: "E1",
        title: "two circles sharing a member, the second Held: both dragged at 33, flag at 17",
        run: async (w) => {
            const { first, second, two, kept } = await twoCircles(w);
            await w.hold(two, 25, 33);
            await w.drag(33, 17, w.by([...kept, ...two], 33));
            expect(await w.listedAt(first, 33)).toEqual(kept);
            expect(await w.everyoneOn(first, 33, kept)).toBe(true);
            expect(await w.everyoneOn(second, 33, two)).toBe(true);
            expect(await w.counts(second)).toEqual([25]);
        },
    },
    {
        id: "E2",
        title: "two circles sharing a member: the first's own 7 dragged at 33",
        run: async (w) => {
            const { first, second, two, kept } = await twoCircles(w);
            await w.drag(33, 25, w.by(kept, 33));
            expect(await w.listedAt(first, 33)).toEqual(kept);
            expect(await w.counts(second)).toEqual([25]);
            expect(await w.everyoneOn(second, 33, two)).toBe(true);
        },
    },
    {
        id: "E3",
        title: "a marcher standing still through two shapes' counts, pulled out with the flag before both",
        run: async (w) => {
            const first = await w.place(ids8, 9, { x: 100, y: 100 }, 1);
            const m7 = spotIn(w, first, 7);
            const second = await w.mark(17, 9, [
                { i: 7, ...m7, arrives: false },
                ...[8, 9, 10].map((i, n) => ({
                    i,
                    x: 200 + 10 * n,
                    y: 200,
                    arrives: true,
                })),
            ]);
            await w.hold([7], 9, 25);
            await w.drag(25, 1, [w.to(7, FAR)]);
            expect(await w.listedAt(first.shapeKey, 9)).not.toContain(7);
            expect(await w.listedAt(second, 17)).not.toContain(7);
            expect(await w.counts(first.shapeKey)).toEqual([9]);
            expect(await w.counts(second)).toEqual([17]);
        },
    },
    {
        id: "E4",
        title: "two marchers standing still through an earlier shape's count travel with their later shape",
        run: async (w) => {
            const first = await w.place(ids8, 9, { x: 100, y: 100 }, 1);
            const others = [8, 9, 10];
            const second = await w.mark(17, 9, [
                ...[6, 7].map((i) => ({
                    i,
                    ...spotIn(w, first, i),
                    arrives: false,
                })),
                ...others.map((i, n) => ({
                    i,
                    x: 200 + 10 * n,
                    y: 200,
                    arrives: true,
                })),
            ]);
            await w.hold([6, 7], 9, 25);
            await w.hold(others, 17, 25);
            const group = [6, 7, ...others];
            await w.drag(25, 1, w.by(group, 25));
            expect(await w.counts(second)).toEqual([17]);
            expect(await w.everyoneOn(second, 17, group)).toBe(true);
            expect(await w.everyoneOn(second, 25, group)).toBe(true);
            expect(await w.listedAt(first.shapeKey, 9)).toEqual(ids8);
            expect(spotsMoved((await w.of(first.shapeKey))[0]!, first)).toBe(
                true,
            );
            const b = (await w.shown(9)).find(
                (x) => x.recipe.shapeKey === first.shapeKey,
            )!;
            expect(sorted(b.open.map((o) => o.marcherId))).toEqual(
                sorted([w.M(6), w.M(7)]),
            );
        },
    },
    {
        id: "E5",
        title: "a line shifted one interval with its five Held; then one pulled out: marchers the drag didn't move aren't relisted",
        run: async (w) => {
            const spots = ids8.map((i) => ({ x: 100 + 10 * i, y: 100 }));
            const line = await w.mark(
                17,
                9,
                ids8.map((i) => ({ i, ...spots[i]!, arrives: true })),
            );
            await w.hold([0, 1, 2, 3, 4], 17, 25);
            await w.rows([5, 6, 7], 17, 25, (i) => ({
                x: 300 + 10 * (i - 5),
                y: 300,
            }));
            await w.drag(25, 9, w.by([0, 1, 2, 3, 4], 25, { x: 10, y: 0 }));
            expect(await w.counts(line)).toEqual([17]);
            expect(await w.reads(line, [17, 25])).toBe("17:5/8 25:5/8");
            const moved = (await w.of(line))[0]!;
            const spot5 = moved.members.find((m) => m.marcherId === w.M(5))!;
            expect(close(w.pos(6, 17), spot5)).toBe(true);
            const kept = moved.members.filter((m) => m.marcherId !== w.M(0));
            await w.drag(25, 9, [w.to(0, FAR)]);
            expect(await w.listedAt(line, 17)).toEqual(seven);
            expect(await w.counts(line)).toEqual([17]);
            expect((await w.of(line))[0]!.members).toEqual(kept);
        },
    },
    {
        id: "F2",
        title: "an earlier mark its shape has replaced is never saved again (finding 1)",
        run: async (w) => {
            const k = (await w.place(ids8, 9, { x: 100, y: 100 }, 1)).shapeKey;
            const spot0 = w.pos(0, 9);
            await w.drag(17, 9, [w.to(0, FAR)]);
            await w.drag(25, 17, [w.to(0, spot0)]);
            const both = (await w.shown(25)).filter(
                (b) => b.recipe.shapeKey === k,
            );
            expect(both).toHaveLength(2);
            await w.drag(33, 25, w.by(ids8, 33));
            expect(await w.listedAt(k, 33)).toEqual(seven);
            expect(await w.counts(k)).toEqual([9, 17, 33]);
        },
    },
    // ---- R, N. Cases the model leaves out: trades with some members Held, other shapes, away
    // members, Basic's locks ----
    {
        id: "R1",
        title: "two members trade spots in one edit at 25, flag 9, one of them Held on page 3: neither leaves the mark at 17",
        run: async (w) => {
            const p = await w.place(ids8, 17);
            const k = p.shapeKey;
            await w.hold([0], 17, 25);
            await w.drag(25, 9, [
                w.to(0, spotIn(w, p, 1)),
                w.to(1, spotIn(w, p, 0)),
            ]);
            // A trade pulls nobody out: m0 stands on m1's spot from 17, where m1 still stands
            expect(await w.counts(k)).toEqual([17]);
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(await w.reads(k, [17, 21, 25])).toBe("17:6/8 21:7/8 25:8/8");
        },
    },
    {
        id: "R2",
        title: "the circle rotated one spot in one edit at 25, flag 9, even members Held on page 3: nobody leaves, and the circle stands at 25",
        run: async (w) => {
            const p = await w.place(ids8, 17);
            const k = p.shapeKey;
            await w.hold([0, 2, 4, 6], 17, 25);
            await w.drag(
                25,
                9,
                ids8.map((i) => w.to(i, spotIn(w, p, (i + 1) % 8))),
            );
            expect(await w.counts(k)).toEqual([17]);
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(await w.reads(k, [21, 25])).toBe("21:4/8 25:8/8");
            expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
        },
    },
    {
        id: "R3",
        title: "the circle rotated one spot in one edit at 25, flag 9, everyone Held on page 3: everyone is listed on the spot they stand on from 17",
        run: async (w) => {
            const p = await w.place(ids8, 17);
            const k = p.shapeKey;
            await w.hold(ids8, 17, 25);
            await w.drag(
                25,
                9,
                ids8.map((i) => w.to(i, spotIn(w, p, (i + 1) % 8))),
            );
            expect(await w.counts(k)).toEqual([17]);
            for (const c of [17, 21, 25])
                expect(await w.everyoneOn(k, c, ids8)).toBe(true);
        },
    },
    {
        id: "R4",
        title: "a shape dragged whole moves no mark of another shape: a group at 33 over three of its members standing still keeps its spots",
        run: async (w) => {
            const a = await w.place(ids8, 17);
            await w.hold(ids8, 17, 33);
            const newcomers = [8, 9];
            const b = await w.mark(33, 25, [
                ...[0, 1, 2].map((i) => ({
                    i,
                    ...w.pos(i, 33),
                    arrives: false,
                })),
                ...newcomers.map((i, n) => ({
                    i,
                    x: 300 + 10 * n,
                    y: 300,
                    arrives: true,
                })),
            ]);
            const group = (await w.of(b))[0]!;
            await w.drag(25, 9, w.by(ids8, 25));
            // The circle moves with everyone, from 17
            expect(await w.counts(a.shapeKey)).toEqual([17]);
            expect(spotsMoved((await w.of(a.shapeKey))[0]!, a, D)).toBe(true);
            // The group's mark keeps its spots and its listing: the two who never moved stand in
            // it, and the three dragged with the circle show off their spots
            expect(await w.counts(b)).toEqual([33]);
            expect(spotsMoved((await w.of(b))[0]!, group)).toBe(true);
            const shown = (await w.shownAs(b, 33))!;
            expect(shown.open.map((o) => o.marcherId).sort()).toEqual(
                [0, 1, 2].map(w.M).sort(),
            );
        },
    },
    {
        id: "R5",
        title: "at the shape's own count, a member dragged onto an away member's spot leaves, as it always did",
        run: async (w) => {
            const p = await w.place(ids8, 17);
            const k = p.shapeKey;
            await w.rows([7], 9, 17, () => ({ x: 500, y: 50 }));
            await w.drag(17, 9, [w.to(0, spotIn(w, p, 7))]);
            expect(await w.counts(k)).toEqual([17]);
            expect(await w.listedAt(k, 17)).toEqual(seven);
            expect(await w.reads(k, [17, 25])).toBe("17:6/7 25:6/7");
        },
    },
    {
        id: "R6",
        title: "where the shape is only carried, a member dragged onto an away member's spot fills it, as it always did",
        run: async (w) => {
            const p = await w.place(ids8, 17);
            const k = p.shapeKey;
            await w.rows([7], 17, 25, () => ({ x: 500, y: 50 }));
            await w.drag(25, 17, [w.to(0, spotIn(w, p, 7))]);
            expect(await w.counts(k)).toEqual([17]);
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(await w.reads(k, [17, 25, 33])).toBe("17:8/8 25:7/8 33:7/8");
        },
    },
    {
        id: "R7",
        title: "a shape dragged whole with a member away moves; the away member stays listed",
        run: async (w) => {
            const p = await w.place(ids8, 17);
            const k = p.shapeKey;
            await w.hold(ids8, 17, 33);
            // m0 walks off its spot over 19–23, on its own move inside the hold
            await w.rows([0], 19, 23, () => ({ x: 50, y: 400 }));
            await w.drag(25, 9, w.by(ids8, 25));
            expect(await w.counts(k)).toEqual([17]);
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(spotsMoved((await w.of(k))[0]!, p, D)).toBe(true);
            // The seven stand in it at 17 and 25; m0 shows off its spot (at 17 the price of
            // rule 2(b), at 25 away on its own move)
            expect(await w.reads(k, [17, 21, 25])).toBe("17:7/8 21:7/8 25:7/8");
            for (const c of [17, 25])
                expect(
                    (await w.shownAs(k, c))!.open.map((o) => o.marcherId),
                ).toEqual([w.M(0)]);
        },
    },
    {
        id: "N1",
        title: "Basic, a whole drag with seven of eight members locked on the page: the one who moved leaves, and the seven keep the shape",
        run: async (w) => {
            const p = await w.place(ids8, 17);
            const k = p.shapeKey;
            await w.hold(ids8, 17, 33);
            lockOnPage3(w, seven);
            await w.drag(25, 17, w.by(ids8, 25), {
                target: {
                    kind: "point",
                    beat: 25,
                    box: { start: 17, end: 25 },
                },
            });
            expect(close(w.pos(0, 25), plus(spotIn(w, p, 0), D))).toBe(true);
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(await w.listedAt(k, 25)).toEqual(seven);
            expect(await w.everyoneOn(k, 25, seven)).toBe(true);
        },
    },
    {
        id: "N1b",
        title: "Basic, a whole drag with half the members locked on the page: a tie keeps the locked members, who didn't move",
        run: async (w) => {
            const p = await w.place(ids8, 17);
            const k = p.shapeKey;
            await w.hold(ids8, 17, 33);
            const locked = [0, 1, 2, 3];
            lockOnPage3(w, locked);
            await w.drag(25, 17, w.by(ids8, 25), {
                target: {
                    kind: "point",
                    beat: 25,
                    box: { start: 17, end: 25 },
                },
            });
            for (const i of [4, 5, 6, 7])
                expect(close(w.pos(i, 25), plus(spotIn(w, p, i), D))).toBe(
                    true,
                );
            expect(await w.listedAt(k, 17)).toEqual(ids8);
            expect(await w.listedAt(k, 25)).toEqual(locked);
            expect(await w.everyoneOn(k, 25, locked)).toBe(true);
        },
    },
];

/** Basic's locks: `ids` use Expert moves on page 3 (17–25), so Basic doesn't move them there */
function lockOnPage3(w: World, ids: readonly number[]) {
    useBasicLocksStore.setState({
        boxes: [{ start: 17, end: 25 } as PageBox],
        locked: new Map([
            [0, new Map(ids.map((i) => [w.M(i), "crossesFlag" as const]))],
        ]),
    });
}

describeDbTests(
    "The membership rule's matrix (membership-rule.md §3)",
    (it) => {
        for (const row of ROWS)
            it(`${row.id}: ${row.title}`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const w = await world(db);
                await row.run(w);
                await w.checkAfter();
            });
    },
);

describeDbTests("The membership rule beyond the model", (it) => {
    it("a move written into a marcher's standing span ends its reach: pulled out, it leaves only the marks it stood still through", async ({
        db,
        marchersAndPages: _,
    }) => {
        const w = await world(db);
        const k = (await w.place(ids8, 17)).shapeKey;
        await w.hold(ids8, 17, 33);
        await w.drag(33, 25, [w.to(7, FAR)]);
        // m0's own move over counts 27–31, written over its hold: its hold ends at 27
        await w.rows([0], 27, 31, () => ({ x: 50, y: 400 }));
        await w.drag(25, 9, [w.to(0, { x: 400, y: 50 })]);
        // It stood still on its new spot from 17 to 27: it left the mark at 17 only
        expect(await w.listedAt(k, 17)).toEqual(seven);
        expect(await w.listedAt(k, 33)).toEqual([0, 1, 2, 3, 4, 5, 6]);
        await w.checkAfter();
    });

    it("a higher layer's move over the playhead: the marcher it plays is judged where that layer puts it", async ({
        db,
        marchersAndPages: _,
    }) => {
        const w = await world(db);
        const placed = await w.place(ids8, 17);
        const k = placed.shapeKey;
        // Page 3's own moves for everyone (a stay), then m0's move on top over its last 4 counts
        await w.rows(ids8, 17, 25, (i) => w.pos(i, 17));
        await w.rows([0], 21, 25, () => ({ x: 50, y: 400 }));
        expect(close(w.pos(0, 25), { x: 50, y: 400 })).toBe(true);
        // The circle shows at 25 with m0 off its spot; the seven dragged whole there
        await w.drag(25, 17, w.by(seven, 25));
        // Everyone standing in it moved: it moves, saved at 25 with m0's spot open, moved too
        expect(await w.counts(k)).toEqual([17, 25]);
        const at25 = (await w.of(k))[1]!;
        expect(spotsMoved(at25, placed, D)).toBe(true);
        expect(spotsMoved((await w.of(k))[0]!, placed)).toBe(true);
        await w.checkAfter();
    });

    it("an isolated move's edit is judged at its end, its members reaching the marks they stand still through (C7 isolated)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const w = await world(db);
        const k = (await w.place(ids8, 17)).shapeKey;
        await w.hold(ids8, 17, 33);
        await w.drag(33, 25, [w.to(7, FAR)]);
        const stored = await readStoredTimelineMemberships(db);
        useTimelineSelectionStore.getState().setStoredTimelines(stored);
        const move = stored.find((t) => t.end === 17)!;
        useIsolationPlanStore.getState().set({
            timelineId: move.id,
            plan: resolver(),
            members: new Set(ids8.map(w.M)),
        });
        await w.drag(17, 9, w.by(ids8, 17), {
            target: { kind: "timeline", timelineId: move.id },
        });
        expect(await w.counts(k)).toEqual([17, 33]);
        expect(await w.everyoneOn(k, 17, ids8)).toBe(true);
        expect(await w.everyoneOn(k, 25, ids8)).toBe(true);
        expect(await w.everyoneOn(k, 33, [0, 1, 2, 3, 4, 5, 6])).toBe(true);
        await w.checkAfter();
    });

    it("Basic: a member locked on the page isn't moved, so it leaves the shape the others move whole", async ({
        db,
        marchersAndPages: _,
    }) => {
        const w = await world(db);
        const placed = await w.place(ids8, 17);
        const k = placed.shapeKey;
        await w.hold(ids8, 17, 33);
        await w.drag(33, 25, [w.to(7, FAR)]);
        useBasicLocksStore.setState({
            boxes: [{ start: 17, end: 25 } as PageBox],
            locked: new Map([[0, new Map([[w.M(0), "crossesFlag" as const]])]]),
        });
        // Basic edits page 3 at its flag: the window wins over the hold, so everyone walks
        await w.drag(25, 17, w.by(ids8, 25), {
            target: { kind: "point", beat: 25, box: { start: 17, end: 25 } },
        });
        // m0 wasn't moved, as Basic's toast says: it stays where it stands, off the moved shape
        expect(close(w.pos(0, 25), spotIn(w, placed, 0))).toBe(true);
        // The others moved the shape, saved at 25 without m0 (page 3 only, #1460)
        expect(await w.counts(k)).toEqual([17, 25, 33]);
        expect(await w.listedAt(k, 17)).toEqual(ids8);
        expect(await w.listedAt(k, 25)).toEqual(seven);
        expect(await w.everyoneOn(k, 25, seven)).toBe(true);
        const at25 = (await w.of(k))[1]!;
        const moved = at25.members.every((m) => {
            const p = placed.members.find((x) => x.marcherId === m.marcherId)!;
            return m.slot === p.slot && close(m, plus(p, D));
        });
        expect(moved).toBe(true);
        // The mark at 33 rode with the six who walked on there, and m0 left it too
        expect(await w.listedAt(k, 33)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(await w.everyoneOn(k, 33, [1, 2, 3, 4, 5, 6])).toBe(true);
        await w.checkAfter();
    });

    it("a move on a higher layer inside the hold, between where the drag lands and the playhead, ends the reach where it starts", async ({
        db,
        marchersAndPages: _,
    }) => {
        const w = await world(db);
        const k = (await w.place(ids8, 17)).shapeKey;
        await w.hold(ids8, 17, 33);
        await w.drag(33, 25, [w.to(7, FAR)]);
        // m0's spans as a move on a higher layer over 19–23 leaves them, the hold going on around
        // it (the write paths here cut a Held mark instead, so the spans are given)
        const layered = (id: number): readonly StandingSpan[] => {
            const spans = resolverSpans(resolver(), id);
            if (id !== w.M(0)) return spans;
            return [
                ...spans.filter((s) => s.end <= 17),
                { start: 17, end: 19, kind: "hold" },
                { start: 19, end: 23, kind: "founding" },
                { start: 23, end: Infinity, kind: "hold" },
            ];
        };
        // m0 dragged off at 25 with the flag before its hold: it lands at 17
        await w.drag(25, 9, [w.to(0, { x: 400, y: 50 })], {
            spansOf: layered,
        });
        // It stood still on its new spot from 17 to 19 only: it leaves the mark at 17, not 33
        expect(await w.listedAt(k, 17)).toEqual(seven);
        expect(await w.listedAt(k, 33)).toEqual([0, 1, 2, 3, 4, 5, 6]);
        await w.checkAfter();
    });
});
