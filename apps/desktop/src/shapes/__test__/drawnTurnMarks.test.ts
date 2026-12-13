import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { describeDbTests } from "@/test/base";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import type { CanvasEditPlan } from "@/timeline/timelineCoordinateWrites";
import { performRedo, performUndo } from "@/db-functions/history";
import { insertCounts } from "@/tempo/tempoWrites";
import {
    readAllShapeRecipes,
    type ShapeRecipeMember,
    type ShapeRecipeRecord,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
import { writePlacement } from "../tool/shapePlacement";
import { drawnTurnOf } from "../frame/drawnTurn";

/**
 * The turn as drawn (bean council D5) as marks save it: a mark's `drawnTurn` counts from the
 * shape's mark before. A new shape saves none, an edit of a mark at its own count keeps what it
 * was turned to, and a new mark of the shape on a later page keeps only what that edit turned it
 * from the mark it was carried from. Undo, redo and the count rewrite keep it. On the
 * `marchersAndPages` show page N's box is `[8N − 7, 8N + 1)`.
 */

afterEach(() => stopTimelineResolver());

const QUARTER = Math.PI / 2;

/** A box recipe turned `turn` as drawn */
const box = (turn?: number): ShapeRecipeRecord => ({
    kind: "box",
    kindVersion: 1,
    params: {
        pivot: "c",
        spots: 3,
        ...(turn === undefined ? {} : { drawnTurn: turn }),
    },
    orderMode: "nearest",
    reverse: false,
});

/** An Expert edit window over `[start, end)`, as `planCanvasEdit` returns it */
const plan = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "range", start, end },
    beat: end,
});

describeDbTests("a mark's turn as drawn", (it) => {
    it("counts from the mark before, and undo, redo and added counts keep it", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const ids = useTimelineResolverStore
            .getState()
            .resolver!.marcherIds()
            .slice(0, 3);
        const members = (x: number): ShapeRecipeMember[] =>
            ids.map((marcherId, i) => ({
                marcherId,
                slot: i,
                x: x + 20 * i,
                y: 50,
            }));
        const marks = async () =>
            (await readAllShapeRecipes(db)).map(
                (r) => [r.beat, drawnTurnOf(r.params)] as const,
            );
        const at = async (beat: number): Promise<StoredShapeRecipe> =>
            (await readAllShapeRecipes(db)).find((r) => r.beat === beat)!;
        const write = async (
            recipe: ShapeRecipeRecord,
            x: number,
            window: CanvasEditPlan,
            replaces?: StoredShapeRecipe,
        ) => {
            expect(
                await writePlacement(
                    {
                        recipe,
                        members: members(x),
                        ...(replaces ? { replaces } : {}),
                    },
                    new QueryClient(),
                    "Error placing the shape",
                    window,
                ),
            ).toBe(true);
            await timelineResolverSettled();
        };

        // A new shape has no mark before: whatever the open shape was turned, none is saved
        await write(box(QUARTER), 100, plan(1, 9));
        expect(await marks()).toEqual([[9, undefined]]);

        // Turned three quarters clockwise on page 2: a new mark of the shape, turned that much
        await write(box(3 * QUARTER), 110, plan(9, 17), await at(9));
        expect(await marks()).toEqual([
            [9, undefined],
            [17, 3 * QUARTER],
        ]);
        expect((await at(17)).shapeKey).toBe((await at(9)).shapeKey);

        // Turned on another quarter on page 2's own mark: it adds up there
        await write(box(4 * QUARTER), 120, plan(9, 17), await at(17));
        expect(await marks()).toEqual([
            [9, undefined],
            [17, 4 * QUARTER],
        ]);

        // Page 3 carries page 2's shape: turned a quarter back there, its own mark keeps only that
        await write(box(3 * QUARTER), 130, plan(17, 25), await at(17));
        const three = [
            [9, undefined],
            [17, 4 * QUARTER],
            [25, -QUARTER],
        ] as const;
        expect(await marks()).toEqual(three);

        await performUndo(db);
        await timelineResolverSettled();
        expect(await marks()).toEqual(three.slice(0, 2));
        await performRedo(db);
        await timelineResolverSettled();
        expect(await marks()).toEqual(three);

        // The count rewrite: two counts added on page 2 move the later marks, turns and all
        await insertCounts({
            at: 12,
            count: 2,
            duration: 0.5,
            drill: "adjust",
        });
        await timelineResolverSettled();
        expect(await marks()).toEqual([
            [9, undefined],
            [19, 4 * QUARTER],
            [27, -QUARTER],
        ]);
    });
});
