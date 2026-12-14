import { expect, vi } from "vitest";
import { describeDbTests } from "@/test/base";
import { circleSpots, outlineCircle } from "@/shapes/circle/circleGeometry";
import { transactionWithHistory } from "../history";
import { saveShapeRecipeInTransaction } from "../shapeRecipes";
import { walksAreTrue } from "../shapeWalkUpkeep";
import { CENTER, moves, N, placeCircle, walk } from "./shapeWalkShow";

/**
 * Negative control for the walks-are-true invariant (`shapeWalkFuzz.test.ts`): with the upkeep
 * switched off, an edit of the shape's mark leaves every walk stale, and `walksAreTrue` says so.
 */
vi.mock("../shapeWalkUpkeep", async (original) => ({
    ...(await original<typeof import("../shapeWalkUpkeep")>()),
    keepLinkedWalksTrueInTransaction: async () => ({
        rewritten: [],
        linksEnded: [],
    }),
}));

describeDbTests("Walks are true, with the upkeep off", (it) => {
    it("an edit of the shape's mark leaves every walk stale", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        expect(await walksAreTrue(db)).toEqual([]);
        const wider = outlineCircle(CENTER, 48, 0);
        const at = circleSpots(wider, N);
        // The mark stands at the end of the first move (`placeCircle`)
        const beat = (await moves(db)).a.end_beat;
        await transactionWithHistory(db, "editShape", (tx) =>
            saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: {
                    kind: "circle",
                    kindVersion: 2,
                    params: { ...wider, spots: N },
                    orderMode: "keep",
                    reverse: false,
                },
                members: members.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: at[i]!.x,
                    y: at[i]!.y,
                })),
                replaces: shapeKey,
            }),
        );
        const untrue = await walksAreTrue(db);
        expect(untrue).toHaveLength(N);
        expect(new Set(untrue.map((u) => u.problem))).toEqual(
            new Set(["stale"]),
        );
    });
});
