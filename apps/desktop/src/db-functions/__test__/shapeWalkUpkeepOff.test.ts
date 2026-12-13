import { expect, vi } from "vitest";
import { describeDbTests } from "@/test/base";
import { outlineCircle } from "@/shapes/circle/circleGeometry";
import { walksAreTrue } from "../shapeWalkUpkeep";
import { CENTER, editCircle, N, placeCircle, walk } from "./shapeWalkShow";

/**
 * Negative control for the walks-are-true invariant (`shapeWalkFuzz.test.ts`): with the upkeep
 * switched off, an edit of the shape's mark leaves every walk stale, and `walksAreTrue` says so.
 */
vi.mock("../shapeWalkUpkeep", async (original) => ({
    ...(await original<typeof import("../shapeWalkUpkeep")>()),
    keepLinkedWalksTrueInTransaction: async () => ({
        rewritten: [],
        endsMoved: [],
        joined: [],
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
        // The circle twice as wide where it's placed, its members moved onto it
        await editCircle(db, shapeKey, members, outlineCircle(CENTER, 48, 0));
        const untrue = await walksAreTrue(db);
        expect(untrue).toHaveLength(N);
        expect(new Set(untrue.map((u) => u.problem))).toEqual(
            new Set(["stale"]),
        );
    });
});
