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
import { standsUntil } from "../placed/dragJudge";
import type { CanvasEditPlan } from "@/timeline/timelineCoordinateWrites";
import { useBasicLocksStore } from "@/timeline/basicLocks";
import type { PageBox } from "@/stores/TimelineSelectionStore";
import { performRedo, performUndo } from "@/db-functions/history";
import { createLastPage, deletePages } from "@/db-functions/page";
import { moveMarchersInTarget } from "@/db-functions/timelineMoves";
import { moveMarchersAndOfferFollowUp } from "@/timeline/timelineMoveThemToo";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import {
    readAllShapeRecipes,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
import { circleTool } from "../circle/circleTool";
import { boxMembershipEdit } from "../placed/boxMembership";
import { recipeOrderFields } from "../placed/commitBox";
import { liveTargets } from "../placed/liveBox";
import { writeMatchPreviousPage } from "../placed/matchPreviousPage";
import { boxesAt, UNGROUPED_KIND, type PlacedBox } from "../placed/placedBox";
import { splitPlacement } from "../placed/splitShape";
import { placedOrderChoice } from "../placed/placedOrder";
import { writeRemoveFromShape } from "../placed/removeFromShape";
import { previousShapeMark } from "../placed/shapeMarks";
import { placementOf, writePlacement } from "../tool/shapePlacement";
import type { ToolEnv } from "../tool/toolKind";
import { openTool, pointerMove, press, release } from "../tool/toolMachine";
import type { ShapeContext, XY } from "../types";

/**
 * The owner's try for carried shapes that keep permuted members (ADR 0006 §9.3): a circle placed
 * on page 2; on page 3 two members swap spots by hand. The circle stays whole on page 3 with no
 * mark of its own there, it can be edited, and its first edit keeps everyone where they stand.
 * Make shape match previous page and Remove from shape work as before. Pages 1–4 are empty pages of
 * 8 counts, so page N's box is `[8N − 7, 8N + 1)`.
 */

afterEach(() => {
    stopTimelineResolver();
    useBasicLocksStore.setState({ boxes: [], locked: new Map() });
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
const N = 8;
const FAR = { x: 600, y: 600 };

const range = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "range", start, end },
    beat: end,
});
const point = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "point", beat: end, box: { start, end } },
    beat: end,
});

const resolver = () => useTimelineResolverStore.getState().resolver!;
const at = (id: number, beat: number): XY => {
    const [x, y] = resolver().positionAt(id, beat);
    return { x, y };
};
const close = (a: XY, b: XY) =>
    Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

/** The shapes shown at `beat`, from the stored recipes and the resolver */
const shownAt = async (db: DbConnection, beat: number) =>
    boxesAt({
        recipes: await readAllShapeRecipes(db),
        beat,
        positionOf: (id) => at(id, beat),
    });

for (const [mode, plan] of [
    ["Expert", range],
    ["Basic", point],
] as const)
    describeDbTests(
        `A carried circle with swapped members, in ${mode}`,
        (it) => {
            const PAGE2 = plan(9, 17);
            const PAGE3 = plan(17, 25);

            const PAGE4 = plan(25, 33);

            /** A drag on the field on page 3: `moves` written with placed shapes kept up to date */
            const drag = async (
                db: DbConnection,
                moves: { marcherId: number; x: number; y: number }[],
            ) => {
                const membership = boxMembershipEdit({
                    moves,
                    beat: 25,
                    positionOf: (id) => at(id, 25),
                    standsUntil: (id) =>
                        standsUntil(resolverSpans(resolver(), id), 25),
                });
                await moveMarchersInTarget({
                    db,
                    target: PAGE3.ok ? PAGE3.target : (undefined as never),
                    moves,
                    afterWrite: membership.afterWrite,
                });
                await timelineResolverSettled();
                return membership.leaves;
            };

            /** Pages 1–4, nobody moved; a circle of 8 placed on page 2 */
            const placeCircle = async (db: DbConnection) => {
                const pages = [...(await readShowTiming(db)).pages].sort(
                    (a, b) => a.order - b.order,
                );
                await deletePages({
                    db,
                    pageIds: new Set(
                        pages.filter((p) => p.order >= 2).map((p) => p.id),
                    ),
                });
                for (let i = 0; i < 3; i++)
                    await createLastPage({ db, newPageCounts: 8 });
                await startTimelineResolver(db);
                const ids = resolver().marcherIds().slice(0, N);
                expect(ids).toHaveLength(N);

                let tool = openTool(
                    circleTool,
                    ids.map((id, i) => ({ id, at: at(id, 9), drillRank: i })),
                );
                tool = press(tool, { x: 100, y: 100 }, env);
                tool = pointerMove(tool, { x: 140, y: 100 }, env);
                tool = release(tool, ctx);
                expect(
                    await writePlacement(
                        placementOf(tool, ctx)!,
                        new QueryClient(),
                        "err",
                        PAGE2,
                    ),
                ).toBe(true);
                await timelineResolverSettled();
                const [placed] = await readAllShapeRecipes(db);
                const spot = (id: number) => {
                    const m = placed!.members.find((x) => x.marcherId === id)!;
                    return { x: m.x, y: m.y };
                };

                return { ids, placed: placed!, spot, a: ids[0]!, b: ids[1]! };
            };

            /** The circle, with members 1 and 2 swapping spots on page 3 in one edit */
            const setup = async (db: DbConnection) => {
                const circle = await placeCircle(db);
                const { a, b, spot } = circle;
                expect(
                    await drag(db, [
                        { marcherId: a, ...spot(b) },
                        { marcherId: b, ...spot(a) },
                    ]),
                ).toEqual([]);
                return circle;
            };

            it("stays whole on page 3, with no mark of its own there", async ({
                db,
                marchersAndPages: _,
            }) => {
                const { placed, spot, a, b } = await setup(db);
                // The swap wrote no mark: page 3 carries page 2's
                const recipes = await readAllShapeRecipes(db);
                expect(recipes).toEqual([placed]);
                expect(at(a, 25)).toEqual(spot(b));
                expect(at(b, 25)).toEqual(spot(a));

                const [box, ...rest] = await shownAt(db, 25);
                expect(rest).toEqual([]);
                expect(box!.recipe.id).toBe(placed.id);
                expect(box!.open).toEqual([]);
                for (const m of box!.recipe.members)
                    expect(close(m, at(m.marcherId, 25))).toBe(true);
                // Page 2 is as it was
                const [own] = await shownAt(db, 17);
                expect(own!.recipe).toEqual(placed);
                expect(own!.open).toEqual([]);
            });

            it("its first edit keeps everyone where they stand, as page 3's own mark, one undo step", async ({
                db,
                marchersAndPages: _,
            }) => {
                const { ids, placed, a, b, spot } = await setup(db);
                const [box] = await shownAt(db, 25);
                // The floating editor's save (`saveBox`): the circle moved 20 to the right
                const frame = box!.kind.frameOf(box!.params, box!.spots);
                const params = box!.kind.withFrame(box!.params, box!.spots, {
                    ...frame,
                    center: { x: frame.center.x + 20, y: frame.center.y },
                });
                const { members, spots } = liveTargets(box!, params, ctx);
                const before = {
                    recipes: await readAllShapeRecipes(db),
                    at25: ids.map((id) => at(id, 25)),
                };
                expect(
                    await writePlacement(
                        {
                            recipe: {
                                ...box!.recipe,
                                params: { ...(params as object), spots },
                                ...recipeOrderFields(
                                    box!,
                                    placedOrderChoice(box!),
                                ),
                            },
                            members,
                            replaces: box!.recipe,
                            setAll: true,
                        },
                        new QueryClient(),
                        "err",
                        PAGE3,
                    ),
                ).toBe(true);
                await timelineResolverSettled();

                const recipes = await readAllShapeRecipes(db);
                expect(recipes.map((r) => r.beat)).toEqual([17, 25]);
                expect(recipes[0]).toEqual(placed);
                const mark = recipes[1]!;
                expect(mark.shapeKey).toBe(placed.shapeKey);
                // Everyone moved 20 right from where they stood: 1 and 2 still swapped
                for (const id of ids) {
                    const was = before.at25[ids.indexOf(id)]!;
                    expect(close(at(id, 25), { x: was.x + 20, y: was.y })).toBe(
                        true,
                    );
                    const listed = mark.members.find(
                        (m) => m.marcherId === id,
                    )!;
                    expect(close(listed, at(id, 25))).toBe(true);
                }
                expect(
                    close(at(a, 25), { x: spot(b).x + 20, y: spot(b).y }),
                ).toBe(true);
                const slotOf = (r: StoredShapeRecipe, id: number) =>
                    r.members.find((m) => m.marcherId === id)!.slot;
                expect(slotOf(mark, a)).toBe(slotOf(placed, b));
                expect(slotOf(mark, b)).toBe(slotOf(placed, a));
                // Page 3 shows its own mark, whole
                const [own] = await shownAt(db, 25);
                expect(own!.recipe.id).toBe(mark.id);
                expect(own!.open).toEqual([]);
                const after = recipes;
                const after25 = ids.map((id) => at(id, 25));

                // One undo: back to page 2's mark carried, members swapped
                const undo = await performUndo(db);
                expect(undo.success, undo.error?.message).toBe(true);
                await timelineResolverSettled();
                expect(await readAllShapeRecipes(db)).toEqual(before.recipes);
                expect(ids.map((id) => at(id, 25))).toEqual(before.at25);

                const redo = await performRedo(db);
                expect(redo.success, redo.error?.message).toBe(true);
                await timelineResolverSettled();
                expect(await readAllShapeRecipes(db)).toEqual(after);
                expect(ids.map((id) => at(id, 25))).toEqual(after25);
            });

            it("Make shape match previous page on page 3's mark puts everyone back on page 2's spots", async ({
                db,
                marchersAndPages: _,
            }) => {
                const { ids, placed } = await setup(db);
                // A pivot-free edit at page 3 gives it a mark: the circle nudged 10 down
                const [box] = await shownAt(db, 25);
                const frame = box!.kind.frameOf(box!.params, box!.spots);
                const params = box!.kind.withFrame(box!.params, box!.spots, {
                    ...frame,
                    center: { x: frame.center.x, y: frame.center.y + 10 },
                });
                const { members, spots } = liveTargets(box!, params, ctx);
                await writePlacement(
                    {
                        recipe: {
                            ...box!.recipe,
                            params: { ...(params as object), spots },
                        },
                        members,
                        replaces: box!.recipe,
                        setAll: true,
                    },
                    new QueryClient(),
                    "err",
                    PAGE3,
                );
                await timelineResolverSettled();
                const recipes = await readAllShapeRecipes(db);
                expect(recipes).toHaveLength(2);

                const mark = recipes.find((r) => r.beat === 25)!;
                expect(
                    await writeMatchPreviousPage({
                        mark,
                        previous: previousShapeMark(
                            recipes,
                            mark.shapeKey,
                            25,
                        )!,
                        plan: PAGE3,
                        queryClient: new QueryClient(),
                        failure: "Couldn't match",
                    }),
                ).toBe(true);
                await timelineResolverSettled();
                expect(await readAllShapeRecipes(db)).toEqual([placed]);
                // As before: the members both marks list go back to where page 2 leaves them
                expect(ids.map((id) => at(id, 25))).toEqual(
                    ids.map((id) => at(id, 17)),
                );
                const [shown] = await shownAt(db, 25);
                expect(shown!.open).toEqual([]);
                expect(shown!.recipe).toEqual(placed);
            });

            it("Remove from shape on page 3 takes the away member out and keeps the swapped ones near where they stand", async ({
                db,
                marchersAndPages: _,
            }) => {
                const { ids, placed, a, b, spot } = await setup(db);
                // Member 3 goes elsewhere on page 3 by a move that keeps no membership (a path
                // pasted, a clip moved): its spot is open, it's still listed
                const away = ids[2]!;
                await moveMarchersInTarget({
                    db,
                    target: PAGE3.ok ? PAGE3.target : (undefined as never),
                    moves: [{ marcherId: away, ...FAR }],
                });
                await timelineResolverSettled();
                const [box] = await shownAt(db, 25);
                expect(box!.open.map((o) => o.marcherId)).toEqual([away]);
                expect(box!.open[0]).toMatchObject(spot(away));

                expect(
                    await writeRemoveFromShape({
                        box: box as PlacedBox,
                        marcherIds: [away],
                        env,
                        ctx,
                        queryClient: new QueryClient(),
                        plan: PAGE3,
                    }),
                ).toBe(true);
                await timelineResolverSettled();

                const recipes = await readAllShapeRecipes(db);
                expect(recipes[0]).toEqual(placed);
                const mark = recipes.find((r) => r.beat === 25)!;
                expect(mark.members.map((m) => m.marcherId).sort()).toEqual(
                    ids.filter((id) => id !== away).sort(),
                );
                expect((mark.params as { spots: number }).spots).toBe(N - 1);
                for (const m of mark.members)
                    expect(close(at(m.marcherId, 25), m)).toBe(true);
                expect(at(away, 25)).toEqual(FAR);
                // Dealt again from where they stood on page 3, not from page 2's listing
                const d = (p: XY, q: XY) => Math.hypot(p.x - q.x, p.y - q.y);
                expect(d(at(a, 25), spot(b))).toBeLessThan(
                    d(at(a, 25), spot(a)),
                );
                expect(d(at(b, 25), spot(a))).toBeLessThan(
                    d(at(b, 25), spot(b)),
                );
                const [shown] = await shownAt(db, 25);
                expect(shown!.open).toEqual([]);
            });

            it("a member dragged off every spot on page 3 leaves, and the swapped ones are listed where they stand", async ({
                db,
                marchersAndPages: _,
            }) => {
                const { ids, placed, a, b, spot } = await setup(db);
                const gone = ids[3]!;
                const moves = [{ marcherId: gone, ...FAR }];
                const membership = boxMembershipEdit({
                    moves,
                    beat: 25,
                    positionOf: (id) => at(id, 25),
                    standsUntil: (id) =>
                        standsUntil(resolverSpans(resolver(), id), 25),
                });
                await moveMarchersInTarget({
                    db,
                    target: PAGE3.ok ? PAGE3.target : (undefined as never),
                    moves,
                    afterWrite: membership.afterWrite,
                });
                await timelineResolverSettled();
                expect(membership.leaves.map((l) => l.left)).toEqual([[gone]]);
                const recipes = await readAllShapeRecipes(db);
                expect(recipes[0]).toEqual(placed);
                const mark = recipes.find((r) => r.beat === 25)!;
                expect(mark.members.map((m) => m.marcherId)).not.toContain(
                    gone,
                );
                expect((mark.params as { spots: number }).spots).toBe(N);
                const listed = (id: number) =>
                    mark.members.find((m) => m.marcherId === id)!;
                expect(close(listed(a), spot(b))).toBe(true);
                expect(close(listed(b), spot(a))).toBe(true);
                const [shown] = await shownAt(db, 25);
                expect(shown!.recipe.id).toBe(mark.id);
                expect(shown!.open).toEqual([]);
            });
            it("a swap in two drags leaves page 3's own mark the only circle there and after (page 2's mark never comes back)", async ({
                db,
                marchersAndPages: _,
            }) => {
                const { placed, a, b, spot } = await placeCircle(db);
                // One drag moves every selected marcher the same way, so a swap by hand is two
                // drags: 1 onto 2's spot (2 still stands there: 1 leaves), then 2 onto 1's
                expect(
                    (await drag(db, [{ marcherId: a, ...spot(b) }])).map(
                        (l) => l.left,
                    ),
                ).toEqual([[a]]);
                expect(
                    (await drag(db, [{ marcherId: b, ...spot(a) }])).map(
                        (l) => l.left,
                    ),
                ).toEqual([[b]]);
                const recipes = await readAllShapeRecipes(db);
                expect(recipes[0]).toEqual(placed);
                const mark = recipes.find((r) => r.beat === 25)!;
                expect(mark.members).toHaveLength(N - 2);
                for (const beat of [25, 33]) {
                    const shown = await shownAt(db, beat);
                    expect(shown.map((box) => box.recipe.id)).toEqual([
                        mark.id,
                    ]);
                    expect(shown[0]!.open).toEqual([]);
                }
            });

            it("a Held circle's pivot changed on page 4 keeps page 2's own listing", async ({
                db,
                marchersAndPages: _,
            }) => {
                const { ids, placed } = await setup(db);
                const held = await holdFromPreviousPage({
                    db,
                    pageBox: { start: 25, end: 33 },
                    marcherIds: ids,
                });
                expect(held.held).toEqual([...ids].sort((x, y) => x - y));
                await timelineResolverSettled();
                const [box] = await shownAt(db, 33);
                expect(box!.carried).toBe(true);
                const params = { ...(box!.params as object), pivot: "n" };
                const { members, spots } = liveTargets(box!, params, ctx);
                const before33 = ids.map((id) => at(id, 33));
                expect(
                    await writePlacement(
                        {
                            recipe: {
                                ...box!.recipe,
                                params: { ...params, spots },
                            },
                            members,
                            replaces: box!.recipe,
                            setAll: true,
                        },
                        new QueryClient(),
                        "err",
                        PAGE4,
                    ),
                ).toBe(true);
                await timelineResolverSettled();
                // Wherever the pivot was saved, nobody moved and page 2 lists who stands where there
                expect(ids.map((id) => at(id, 33))).toEqual(before33);
                const recipes = await readAllShapeRecipes(db);
                const page2 = recipes.find((r) => r.beat === 17)!;
                expect(page2.members).toEqual(placed.members);
                expect(
                    recipes.some(
                        (r) => (r.params as { pivot?: string }).pivot === "n",
                    ),
                ).toBe(true);
                for (const beat of [17, 25, 33]) {
                    const shown = await shownAt(db, beat);
                    expect(shown).toHaveLength(1);
                    expect(shown[0]!.open).toEqual([]);
                }
            });
            /** `setup`, then everyone Held through page 4 */
            const heldSetup = async (db: DbConnection) => {
                const circle = await setup(db);
                await holdFromPreviousPage({
                    db,
                    pageBox: { start: 25, end: 33 },
                    marcherIds: circle.ids,
                });
                await timelineResolverSettled();
                return circle;
            };

            /** Every shape shown at `beat` has no open spot, and lists its members where they stand */
            const allWhole = async (db: DbConnection, beat: number) => {
                const shown = await shownAt(db, beat);
                for (const box of shown) {
                    expect(box.open).toEqual([]);
                    for (const m of box.recipe.members)
                        expect(close(m, at(m.marcherId, beat))).toBe(true);
                }
                return shown;
            };

            for (const across of [false, true])
                it(`Split on page 4 of a Held circle keeps page 2's own listing in each piece (the swapped two ${across ? "either side of" : "on one side of"} the cut)`, async ({
                    db,
                    marchersAndPages: _,
                }) => {
                    const { ids, placed, a, b } = await heldSetup(db);
                    const [box] = await shownAt(db, 33);
                    expect(box!.carried).toBe(true);
                    const split = [0, 1, 2, 3]
                        .map((from) =>
                            splitPlacement(box!, {
                                kind: "ring",
                                from,
                                to: from + 4,
                            }),
                        )
                        .find((s) => {
                            const first = new Set(
                                s?.first.members.map((m) => m.marcherId),
                            );
                            return (
                                s !== null &&
                                (first.has(a) !== first.has(b)) === across
                            );
                        })!;
                    expect(split).toBeDefined();
                    const before = ids.map((id) => at(id, 33));
                    expect(
                        await writePlacement(
                            {
                                ...split.first,
                                alongside: split.alongside,
                                replaces: box!.recipe,
                                setAll: true,
                            },
                            new QueryClient(),
                            "err",
                            PAGE4,
                        ),
                    ).toBe(true);
                    await timelineResolverSettled();
                    expect(ids.map((id) => at(id, 33))).toEqual(before);
                    // Nobody moved, so the pieces went onto page 2's mark, listed as members stand there
                    const recipes = await readAllShapeRecipes(db);
                    expect(recipes.map((r) => r.beat)).toEqual([17, 17]);
                    expect(
                        recipes.flatMap((r) =>
                            r.members.map((m) => m.marcherId),
                        ),
                    ).toHaveLength(N);
                    for (const r of recipes)
                        for (const m of r.members) {
                            const own = placed.members.find(
                                (o) => o.marcherId === m.marcherId,
                            )!;
                            expect(close(m, own)).toBe(true);
                        }
                    expect(await allWhole(db, 17)).toHaveLength(2);
                    for (const beat of [25, 33]) {
                        const shown = await shownAt(db, beat);
                        expect(shown).toHaveLength(2);
                        // Swapped across the cut, each stands in the other piece: a piece fills
                        // only by its own members, so each is a ring in its own
                        expect(
                            shown
                                .flatMap((x) => x.open.map((o) => o.marcherId))
                                .sort(),
                        ).toEqual(across ? [a, b].sort() : []);
                    }
                });

            it("a Held circle's pivot changed on page 4, with a member a later shape took, keeps page 2's own listing", async ({
                db,
                marchersAndPages: _,
            }) => {
                const { ids, placed, a, b } = await setup(db);
                // Member 8 is taken out of the circle on page 3 (marked as in no shape there)
                const taken = ids[N - 1]!;
                await writePlacement(
                    {
                        recipe: {
                            kind: UNGROUPED_KIND,
                            kindVersion: 1,
                            params: {},
                            orderMode: "nearest",
                            reverse: false,
                        },
                        members: [
                            { marcherId: taken, slot: 0, ...at(taken, 25) },
                        ],
                        setAll: true,
                    },
                    new QueryClient(),
                    "err",
                    PAGE3,
                );
                await timelineResolverSettled();
                await holdFromPreviousPage({
                    db,
                    pageBox: { start: 25, end: 33 },
                    marcherIds: ids,
                });
                await timelineResolverSettled();
                const [box] = (await shownAt(db, 33)).filter(
                    (x) => x.kind === circleTool,
                );
                expect(box!.carried).toBe(true);
                expect(box!.open.map((o) => o.marcherId)).toEqual([taken]);
                const params = { ...(box!.params as object), pivot: "n" };
                const { members, spots } = liveTargets(box!, params, ctx);
                const before = ids.map((id) => at(id, 33));
                await writePlacement(
                    {
                        recipe: {
                            ...box!.recipe,
                            params: { ...params, spots },
                        },
                        members,
                        replaces: box!.recipe,
                        setAll: true,
                    },
                    new QueryClient(),
                    "err",
                    PAGE4,
                );
                await timelineResolverSettled();
                expect(ids.map((id) => at(id, 33))).toEqual(before);
                const page2 = (await readAllShapeRecipes(db)).find(
                    (r) => r.beat === 17 && r.kind === placed.kind,
                )!;
                expect((page2.params as { pivot?: string }).pivot).toBe("n");
                // Everyone it lists on their own spot from page 2: the swapped two not swapped
                for (const m of page2.members) {
                    const own = placed.members.find(
                        (o) => o.marcherId === m.marcherId,
                    )!;
                    expect(m).toEqual(own);
                }
                expect(page2.members.map((m) => m.marcherId)).toContain(a);
                expect(page2.members.map((m) => m.marcherId)).toContain(b);
                const [shown2] = await shownAt(db, 17);
                expect(
                    shown2!.open.filter((o) => o.marcherId !== taken),
                ).toEqual([]);
            });

            if (mode === "Expert")
                it("a whole Held, swapped circle dragged with page 3 in the window moves whole", async ({
                    db,
                    marchersAndPages: _,
                }) => {
                    const { ids } = await heldSetup(db);
                    const delta = { x: 30, y: 10 };
                    const moves = ids.map((id) => {
                        const p = at(id, 33);
                        return {
                            marcherId: id,
                            x: p.x + delta.x,
                            y: p.y + delta.y,
                        };
                    });
                    const membership = boxMembershipEdit({
                        moves,
                        beat: 33,
                        positionOf: (id) => at(id, 33),
                        standsUntil: (id) =>
                            standsUntil(resolverSpans(resolver(), id), 33),
                    });
                    await moveMarchersInTarget({
                        db,
                        target: { kind: "range", start: 17, end: 33 },
                        moves,
                        afterWrite: membership.afterWrite,
                    });
                    await timelineResolverSettled();
                    expect(membership.leaves).toEqual([]);
                    for (const m of moves)
                        expect(close(at(m.marcherId, 33), m)).toBe(true);
                    const [shown, ...rest] = await allWhole(db, 33);
                    expect(rest).toEqual([]);
                    expect(shown!.recipe.members).toHaveLength(N);
                });

            if (mode === "Expert")
                it("the same drag through the app's drag write (Move them too's) moves it whole too", async ({
                    db,
                    marchersAndPages: _,
                }) => {
                    const { ids } = await heldSetup(db);
                    const moves = ids.map((id) => {
                        const p = at(id, 33);
                        return { marcherId: id, x: p.x + 30, y: p.y + 10 };
                    });
                    await moveMarchersAndOfferFollowUp({
                        database: db,
                        target: { kind: "range", start: 17, end: 33 },
                        moves,
                        quiet: true,
                    });
                    await timelineResolverSettled();
                    for (const m of moves)
                        expect(close(at(m.marcherId, 33), m)).toBe(true);
                    const [shown, ...rest] = await allWhole(db, 33);
                    expect(rest).toEqual([]);
                    expect(shown!.recipe.members).toHaveLength(N);
                });

            if (mode === "Expert")
                it("a drag at the starting spots of a member Held from them keeps a count-0 shape's own listing", async ({
                    db,
                    marchersAndPages: _,
                }) => {
                    const pages = [...(await readShowTiming(db)).pages].sort(
                        (x, y) => x.order - y.order,
                    );
                    await deletePages({
                        db,
                        pageIds: new Set(
                            pages.filter((p) => p.order >= 2).map((p) => p.id),
                        ),
                    });
                    for (let i = 0; i < 3; i++)
                        await createLastPage({ db, newPageCounts: 8 });
                    await startTimelineResolver(db);
                    const ids = resolver().marcherIds().slice(0, N);
                    // A circle at the starting spots (count 0)
                    let tool = openTool(
                        circleTool,
                        ids.map((id, i) => ({
                            id,
                            at: at(id, 0),
                            drillRank: i,
                        })),
                    );
                    tool = press(tool, { x: 100, y: 100 }, env);
                    tool = pointerMove(tool, { x: 140, y: 100 }, env);
                    tool = release(tool, ctx);
                    expect(
                        await writePlacement(
                            placementOf(tool, ctx)!,
                            new QueryClient(),
                            "err",
                            { ok: true, target: { kind: "home" }, beat: 0 },
                        ),
                    ).toBe(true);
                    await timelineResolverSettled();
                    const [placed] = await readAllShapeRecipes(db);
                    expect(placed!.beat).toBe(0);
                    const spot = (id: number) => {
                        const m = placed!.members.find(
                            (x) => x.marcherId === id,
                        )!;
                        return { x: m.x, y: m.y };
                    };
                    const [a, b, c] = ids as [number, number, number];
                    const dragIn = async (
                        start: number,
                        moves: { marcherId: number; x: number; y: number }[],
                    ) => {
                        const membership = boxMembershipEdit({
                            moves,
                            beat: 9,
                            positionOf: (id, b = 9) => at(id, b),
                            standsUntil: (id) =>
                                standsUntil(resolverSpans(resolver(), id), 9),
                        });
                        await moveMarchersInTarget({
                            db,
                            target: { kind: "range", start, end: 9 },
                            moves,
                            afterWrite: membership.afterWrite,
                        });
                        await timelineResolverSettled();
                        return membership.leaves.map((l) => l.left);
                    };
                    // Page 1: two swap; the rest Held there from their starting spots
                    expect(
                        await dragIn(1, [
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
                    const [carried] = await shownAt(db, 9);
                    expect(carried!.carried).toBe(true);
                    expect(carried!.recipe.ownMembers).toBeDefined();
                    // With the start flag at 0, a drag of one of them moves its starting spot
                    expect(await dragIn(0, [{ marcherId: c, ...FAR }])).toEqual(
                        [[c]],
                    );
                    expect(at(c, 0)).toEqual(FAR);
                    const [mark] = await readAllShapeRecipes(db);
                    expect(mark!.beat).toBe(0);
                    expect(mark!.members).toEqual(
                        placed!.members.filter((m) => m.marcherId !== c),
                    );
                    // It left: its spot is a hole, the swapped two fill theirs at 0 and at 9
                    for (const beat of [0, 9]) {
                        const [shown] = await shownAt(db, beat);
                        expect(shown!.open).toEqual([]);
                        expect(shown!.recipe.members).toHaveLength(N - 1);
                    }
                });

            if (mode === "Basic")
                it("a pivot change on page 4 with a member locked there falls back to page 2's mark, keeping its own listing", async ({
                    db,
                    marchersAndPages: _,
                }) => {
                    const { ids, placed, a } = await setup(db);
                    // Stands in for a real Basic lock: the write only reads the store
                    useBasicLocksStore.setState({
                        boxes: [{ start: 25, end: 33 } as PageBox],
                        locked: new Map([
                            [0, new Map([[a, "crossesFlag" as const]])],
                        ]),
                    });
                    const [box] = await shownAt(db, 33);
                    expect(box!.carried).toBe(true);
                    const params = { ...(box!.params as object), pivot: "s" };
                    const { members, spots } = liveTargets(box!, params, ctx);
                    const before = ids.map((id) => at(id, 33));
                    await writePlacement(
                        {
                            recipe: {
                                ...box!.recipe,
                                params: { ...params, spots },
                            },
                            members,
                            replaces: box!.recipe,
                            setAll: true,
                        },
                        new QueryClient(),
                        "err",
                        PAGE4,
                    );
                    await timelineResolverSettled();
                    expect(ids.map((id) => at(id, 33))).toEqual(before);
                    const recipes = await readAllShapeRecipes(db);
                    const page2 = recipes.find((r) => r.beat === 17)!;
                    expect(page2.members).toEqual(placed.members);
                    expect(
                        recipes.some(
                            (r) =>
                                (r.params as { pivot?: string }).pivot === "s",
                        ),
                    ).toBe(true);
                    for (const beat of [17, 25, 33]) {
                        const shown = await shownAt(db, beat);
                        expect(shown).toHaveLength(1);
                        expect(shown[0]!.open).toEqual([]);
                    }
                });
        },
    );
