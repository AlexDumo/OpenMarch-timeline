import { expect, it, vi } from "vitest";
import type { DbTransaction } from "@/db-functions/types";
// `vi.mock` is hoisted above this import, so it reads the counting reader
import { boxMembershipEdit } from "../boxMembership";

const reads = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/db-functions/shapeRecipes", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@/db-functions/shapeRecipes")>();
    return {
        ...actual,
        readShapeRecipesAround: vi.fn(async () => {
            reads.count++;
            return [];
        }),
    };
});

it("a drag's shape upkeep reads the recipes once per edit, however many calls the edit makes", async () => {
    const membership = boxMembershipEdit({
        moves: [
            { marcherId: 1, x: 0, y: 0 },
            { marcherId: 2, x: 1, y: 1 },
            { marcherId: 3, x: 2, y: 2 },
        ],
        beat: 9,
        positionOf: () => undefined,
    });
    // The rest, a hold's arrival and the starting spots: three calls, one edit
    const edit = [
        { beat: 9, ids: [1] },
        { beat: 9, ids: [2] },
        { beat: 0, ids: [3] },
    ];
    for (const write of edit)
        await membership.afterWrite(
            {} as DbTransaction,
            write.beat,
            write.ids,
            edit,
        );
    expect(reads.count).toBe(1);
});
