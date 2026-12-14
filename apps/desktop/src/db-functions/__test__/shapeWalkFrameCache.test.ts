import { expect, vi } from "vitest";
import { describeDbTests } from "@/test/base";
import { circleSpots, outlineCircle } from "@/shapes/circle/circleGeometry";
import { walkFrameBetween } from "@/shapes/placed/walkFrame";
import { saveShapeRecipeInTransaction } from "../shapeRecipes";
import { moveMarchersInTarget } from "../timelineMoves";
import { walksAreTrue } from "../shapeWalkUpkeep";
import {
    CENTER,
    editCircle,
    links,
    moves,
    N,
    placeCircle,
    walk,
} from "./shapeWalkShow";

vi.mock("@/shapes/placed/walkFrame", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@/shapes/placed/walkFrame")>();
    return { ...actual, walkFrameBetween: vi.fn(actual.walkFrameBetween) };
});

/**
 * The bean's cost (P8, review item 8): the frame a walk rides depends only on the shape's mark
 * where it starts and the designer's mark where it ends, so the upkeep works it out once for each
 * pair of marks, not once for each walker.
 */
describeDbTests("The bean's frame, worked out once", (it) => {
    it("editing the shape where a bean starts works out its frame once for every walker, not once each", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { a, b } = await moves(db);
        // The designer's mark where the walk ends: the circle made bigger, each member on the spot
        // the walk takes them to
        const bigger = outlineCircle(CENTER, 36, 0);
        const at = circleSpots(bigger, N);
        const onto = members.map((marcherId, i) => ({
            marcherId,
            slot: (i + 3) % N,
            x: at[(i + 3) % N]!.x,
            y: at[(i + 3) % N]!.y,
        }));
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: b.start_beat, end: b.end_beat },
            moves: onto,
            keepUnchanged: true,
            afterWrite: async (tx, beat) => {
                await saveShapeRecipeInTransaction({
                    tx,
                    beat,
                    shapeKey,
                    recipe: {
                        kind: "circle",
                        kindVersion: 2,
                        params: { ...bigger, spots: N },
                        orderMode: "keep",
                        reverse: false,
                    },
                    members: onto,
                });
            },
        });
        expect(await links(db)).toHaveLength(N);
        const calls = vi.mocked(walkFrameBetween);
        calls.mockClear();
        // The shape where the walk starts moved: every walker's frame changes, the same for all
        await editCircle(
            db,
            shapeKey,
            members,
            outlineCircle({ x: CENTER.x + 8, y: CENTER.y }, 24, 0),
            { kind: "range", start: a.start_beat, end: a.end_beat },
        );
        expect(await links(db)).toHaveLength(N);
        expect(calls.mock.calls.length).toBeGreaterThan(0);
        expect(calls.mock.calls.length).toBeLessThanOrEqual(2);
        expect(await walksAreTrue(db)).toEqual([]);
    });
});
