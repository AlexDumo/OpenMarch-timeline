import {
    readShapeRecipe,
    readShapeRecipesWithMarksOf,
    saveShapeRecipeInTransaction,
    type ShapeRecipeMember,
} from "@/db-functions/shapeRecipes";
import type { DbTransaction } from "@/db-functions/types";
import type { XY } from "../types";
import {
    boxesAt,
    membershipAfter,
    movedBox,
    withoutMembers,
    type MembershipChange,
    type PlacedBox,
    type StoredParams,
} from "./placedBox";
import { recipeCount, sameCount } from "./recipeCount";
import { withDrawnTurn } from "../frame/drawnTurn";

/**
 * `box`'s recipe with `params`, as a member drag saves it: at its own count (`own`) as it is, or
 * as a new mark with no turn since the mark before, as a drag of members turns nothing (a turn
 * copied on would wheel a whole turn nobody drew)
 */
const draggedRecipe = (
    box: PlacedBox,
    params: StoredParams,
    own: boolean,
): PlacedBox["recipe"] => ({
    ...box.recipe,
    params: own ? params : withDrawnTurn(params, undefined),
});

/** `box`'s recipe without the members leaving it, the others where `change` lists them */
const keptAfter = (
    box: PlacedBox,
    change: MembershipChange & { type: "leave" },
) =>
    withoutMembers(
        change.relisted
            ? { ...box.recipe, members: change.relisted }
            : box.recipe,
        change.left,
    );

/** Marchers that left a box in an edit, and the box as it was saved without them */
export interface BoxLeave {
    readonly recipeId: number;
    /** The count the box was saved at */
    readonly beat: number;
    readonly left: readonly number[];
    readonly box: PlacedBox;
    /** Who is still in the box, on their spots */
    readonly members: readonly ShapeRecipeMember[];
}

/**
 * Keeps placed boxes true to the field through a coordinate edit
 * (docs/timeline/research/shapes/07-placed-boxes.md): `afterWrite` runs inside the edit, after its
 * positions are written, and saves what the edit did to the boxes it touched, in the same undo
 * step.
 *
 * - Every member of a box moved the same way: the box moves.
 * - Some members moved off their spots: they leave, and their spots stay as holes, with no toast
 *   (ADR 0006 §4); the shape's bar fills them (Close up). `leaves` lists them after the
 *   edit. On a page the shape is only carried onto, a member moved onto another member's spot
 *   fills it and stays (§9.3): an edit that only moves members onto each other's spots there
 *   writes nothing.
 *
 * A box placed at an earlier count and held to this moment is saved as a copy at this edit's
 * count, a mark of the same shape (its `shapeKey`); the earlier one stays as it was.
 *
 * @param beat the moment the edit writes at
 * @param positionOf where a marcher stands at `beat` before the edit (the resolver, which doesn't
 *   have the edit yet while it is inside its transaction)
 */
export function boxMembershipEdit({
    moves,
    beat,
    positionOf,
}: {
    moves: readonly { marcherId: number; x: number; y: number }[];
    beat: number;
    positionOf: (marcherId: number) => XY | undefined;
}): {
    afterWrite: (
        tx: DbTransaction,
        beat: number,
        written: readonly number[],
    ) => Promise<boolean>;
    readonly leaves: readonly BoxLeave[];
} {
    const leaves: BoxLeave[] = [];
    const movedAll = new Map(
        moves.map((m) => [m.marcherId, { x: m.x, y: m.y }] as const),
    );
    return {
        leaves,
        async afterWrite(tx, at, written) {
            // Only the marchers whose positions went to this count: a drag inside a hold writes
            // the Held ones to the move arriving at it, and is called again for the rest
            const here = new Set(written);
            const moved = new Map([...movedAll].filter(([id]) => here.has(id)));
            if (moved.size === 0) return false;
            // With every mark of their shapes, so only the mark in force fills by anyone (§9.3)
            const recipes = await readShapeRecipesWithMarksOf({
                db: tx,
                marcherIds: [...moved.keys()],
            });
            if (recipes.length === 0) return false;
            const boxes = boxesAt({
                recipes,
                beat,
                positionOf,
            });
            let wrote = false;
            // A member dragged by hand keeps an order set by hand (pathways step 4g)
            const into = { tx, beat: at, keepOrderMarks: true };
            for (const box of boxes) {
                const own = sameCount(recipeCount(box.recipe), at);
                // Members swapped by hand on a page the shape is carried onto stay in it (§9.3)
                const carried = !own && box.carried === true;
                const change = membershipAfter(box, moved, carried);
                if (change.type === "none") continue;
                const save = (
                    params: StoredParams,
                    members: readonly ShapeRecipeMember[],
                ) =>
                    saveShapeRecipeInTransaction({
                        ...into,
                        recipe: draggedRecipe(box, params, own),
                        members,
                        ...(own
                            ? { replaces: box.recipe.id }
                            : { shapeKey: box.recipe.shapeKey }),
                    });
                if (change.type === "move") {
                    const out = movedBox(box, change.delta);
                    await save(out.params, out.members);
                } else {
                    const kept = keptAfter(box, change);
                    const recipeId = await save(
                        kept.params as StoredParams,
                        kept.members,
                    );
                    // Who is in it as saved: the save deletes a recipe it left with no one
                    const saved = await readShapeRecipe(tx, recipeId);
                    if (saved && saved.members.length > 0)
                        leaves.push({
                            recipeId,
                            beat: at,
                            left: change.left,
                            box,
                            members: saved.members,
                        });
                }
                wrote = true;
            }
            return wrote;
        },
    };
}
