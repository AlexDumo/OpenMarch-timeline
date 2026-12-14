import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { type DbConnection, describeDbTests } from "@/test/base";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import type { CanvasEditPlan } from "@/timeline/timelineCoordinateWrites";
import { performRedo, performUndo } from "@/db-functions/history";
import { readBasicRows } from "@/db-functions/basicRows";
import { moveMarchersInTarget } from "@/db-functions/timelineMoves";
import {
    readAllShapeRecipes,
    type ShapeRecipeMember,
    type ShapeRecipeRecord,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
import { writePlacement } from "../tool/shapePlacement";
import { writeMatchPreviousPage } from "../placed/matchPreviousPage";
import { matchPreviousRefusal, previousShapeMark } from "../placed/shapeMarks";

/**
 * **Make shape match previous page** (ADR 0006 §8.5): a box placed on page 1 and changed on page
 * 3, so page 3 has a mark of its own with the box's shape key. Matching page 3 deletes that mark,
 * its members go back to where they stand at page 1's count, and it's one undo step. On the
 * `marchersAndPages` show page N's box is `[8N − 7, 8N + 1)`.
 */

afterEach(() => stopTimelineResolver());

const BOX: ShapeRecipeRecord = {
    kind: "block",
    kindVersion: 1,
    params: { pivot: "c", spots: 3 },
    orderMode: "nearest",
    reverse: false,
};

const basicPlan = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "point", beat: end, box: { start, end } },
    beat: end,
});

const expertPlan = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "range", start, end },
    beat: end,
});

const resolver = () => useTimelineResolverStore.getState().resolver!;

for (const [mode, plan] of [
    ["Basic", basicPlan],
    ["Expert", expertPlan],
] as const)
    describeDbTests(`Make shape match previous page, in ${mode}`, (it) => {
        const setup = async (db: DbConnection) => {
            await startTimelineResolver(db);
            const ids = resolver().marcherIds().slice(0, 3);
            const spots = (x: number, y: number): ShapeRecipeMember[] =>
                ids.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: x + 20 * i,
                    y,
                }));
            const place = async (
                start: number,
                end: number,
                members: ShapeRecipeMember[],
                replaces?: StoredShapeRecipe,
            ) => {
                expect(
                    await writePlacement(
                        { recipe: BOX, members, replaces },
                        new QueryClient(),
                        "Error placing the shape",
                        plan(start, end),
                    ),
                ).toBe(true);
                await timelineResolverSettled();
            };
            await place(1, 9, spots(100, 50));
            const [first] = await readAllShapeRecipes(db);
            await place(17, 25, spots(60, 80), first);
            const recipes = await readAllShapeRecipes(db);
            const at = (beat: number) =>
                ids.map((id) => resolver().positionAt(id, beat));
            return { ids, recipes, at };
        };

        const match = async (
            db: DbConnection,
            recipes: StoredShapeRecipe[],
            beat: number,
        ) => {
            const mark = recipes.find((r) => r.beat === beat)!;
            const previous = previousShapeMark(recipes, mark.shapeKey, beat)!;
            expect(
                await writeMatchPreviousPage({
                    mark,
                    previous,
                    plan: plan(17, 25),
                    queryClient: new QueryClient(),
                    failure: "Couldn't match",
                }),
            ).toBe(true);
            await timelineResolverSettled();
        };

        it("page 3's edit is a mark of the same shape", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { recipes, at } = await setup(db);
            expect(recipes.map((r) => r.beat)).toEqual([9, 25]);
            expect(recipes[1]!.shapeKey).toBe(recipes[0]!.shapeKey);
            expect(at(25)).toEqual([
                [60, 80],
                [80, 80],
                [100, 80],
            ]);
        });

        it("deletes page 3's mark and puts its members back on page 1's spots", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { recipes, at } = await setup(db);
            await match(db, recipes, 25);

            const after = await readAllShapeRecipes(db);
            expect(after.map((r) => r.id)).toEqual([recipes[0]!.id]);
            expect(at(25)).toEqual(at(9));
            expect(at(9)).toEqual([
                [100, 50],
                [120, 50],
                [140, 50],
            ]);
            // Nothing left to match: page 3 now carries page 1's mark
            expect(matchPreviousRefusal(after, recipes[0]!.shapeKey, 25)).toBe(
                "noMarkHere",
            );
        });

        it("is one undo step, and Redo does it again", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { recipes, at } = await setup(db);
            const changed = at(25);
            await match(db, recipes, 25);

            await performUndo(db);
            await timelineResolverSettled();
            expect((await readAllShapeRecipes(db)).map((r) => r.beat)).toEqual([
                9, 25,
            ]);
            expect(at(25)).toEqual(changed);

            await performRedo(db);
            await timelineResolverSettled();
            expect((await readAllShapeRecipes(db)).map((r) => r.beat)).toEqual([
                9,
            ]);
            expect(at(25)).toEqual(at(9));
        });
    });

describeDbTests("Make shape match previous page, when nobody moves", (it) => {
    it("still deletes the mark, in one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const ids = resolver().marcherIds().slice(0, 3);
        const members = ids.map((marcherId, i) => ({
            marcherId,
            slot: i,
            x: 100 + 20 * i,
            y: 50,
        }));
        await writePlacement(
            { recipe: BOX, members },
            new QueryClient(),
            "Error placing the shape",
            expertPlan(1, 9),
        );
        await timelineResolverSettled();
        const [first] = await readAllShapeRecipes(db);
        // The same spots on page 3, with the shape changed (its pivot): a mark that moves no one
        await writePlacement(
            {
                recipe: { ...BOX, params: { pivot: "nw", spots: 3 } },
                members,
                replaces: first,
                setAll: true,
            },
            new QueryClient(),
            "Error placing the shape",
            expertPlan(17, 25),
        );
        await timelineResolverSettled();
        const recipes = await readAllShapeRecipes(db);
        expect(recipes.map((r) => r.beat)).toEqual([9, 25]);
        const mark = recipes[1]!;

        expect(
            await writeMatchPreviousPage({
                mark,
                previous: recipes[0]!,
                plan: expertPlan(17, 25),
                queryClient: new QueryClient(),
                failure: "Couldn't match",
            }),
        ).toBe(true);
        await timelineResolverSettled();
        expect((await readAllShapeRecipes(db)).map((r) => r.beat)).toEqual([9]);

        await performUndo(db);
        await timelineResolverSettled();
        expect((await readAllShapeRecipes(db)).map((r) => r.beat)).toEqual([
            9, 25,
        ]);
    });
});

describeDbTests(
    "Make shape match previous page, on a page that carried the box (Basic)",
    (it) => {
        it("lets the members follow from before again, so the page carries page 1's mark", async ({
            db,
            marchersAndPages: _,
        }) => {
            await startTimelineResolver(db);
            const ids = resolver().marcherIds().slice(0, 3);
            const members = ids.map((marcherId, i) => ({
                marcherId,
                slot: i,
                x: 100 + 20 * i,
                y: 50,
            }));
            await writePlacement(
                { recipe: BOX, members },
                new QueryClient(),
                "Error placing the shape",
                basicPlan(1, 9),
            );
            await timelineResolverSettled();
            // Pages 2 and 3 cleared for them: they stand on page 1's spots through page 3
            for (const [start, end] of [
                [9, 17],
                [17, 25],
            ] as const) {
                await moveMarchersInTarget({
                    db,
                    target: { kind: "point", beat: end, box: { start, end } },
                    moves: ids.map((marcherId) => {
                        const [x, y] = resolver().positionAt(marcherId, start);
                        return { marcherId, x, y };
                    }),
                    clearPage: true,
                });
                await timelineResolverSettled();
            }
            const onPage3 = async () =>
                (await readBasicRows(db, { marcherIds: ids }))
                    .filter((r) => r.start < 25 && r.end > 17)
                    .map((r) => r.marcherId);
            const at = (beat: number) =>
                ids.map((id) => resolver().positionAt(id, beat));
            expect(at(25)).toEqual(at(9));
            expect(await onPage3()).toEqual([]);

            // Changed on page 3: a mark there, and the members set on page 3
            const [first] = await readAllShapeRecipes(db);
            await writePlacement(
                {
                    recipe: BOX,
                    members: members.map((m) => ({ ...m, y: 80 })),
                    replaces: first,
                },
                new QueryClient(),
                "Error placing the shape",
                basicPlan(17, 25),
            );
            await timelineResolverSettled();
            const recipes = await readAllShapeRecipes(db);
            expect(recipes.map((r) => r.beat)).toEqual([9, 25]);
            expect(await onPage3()).toEqual(ids);

            expect(
                await writeMatchPreviousPage({
                    mark: recipes[1]!,
                    previous: recipes[0]!,
                    plan: basicPlan(17, 25),
                    queryClient: new QueryClient(),
                    failure: "Couldn't match",
                }),
            ).toBe(true);
            await timelineResolverSettled();
            expect((await readAllShapeRecipes(db)).map((r) => r.beat)).toEqual([
                9,
            ]);
            expect(at(25)).toEqual(at(9));
            // A drag back: page 3 has no rows of theirs, so it follows page 1 again
            expect(await onPage3()).toEqual([]);
        });
    },
);
