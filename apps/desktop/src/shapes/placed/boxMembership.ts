import {
    readShapeRecipe,
    readShapeRecipesWithMarksOf,
    saveShapeRecipeInTransaction,
    type ShapeRecipeMember,
} from "@/db-functions/shapeRecipes";
import type { DbTransaction } from "@/db-functions/types";
import type { EditWrite } from "@/db-functions/timelineMoves";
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

/**
 * `box` listed as at its own count: read at a count it's carried onto, it lists members where they
 * stand there (`boxesAt`, §9.3), its own listing beside (`ownMembers`)
 */
const atOwnCount = (box: PlacedBox): PlacedBox =>
    box.recipe.ownMembers
        ? { ...box, recipe: { ...box.recipe, members: box.recipe.ownMembers } }
        : box;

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
 * Saves what an edit at count `at` did to `box` (`change`, not "none"): at its own count (`own`)
 * over its recipe, else as a new mark of its shape. The members who left and the box as saved,
 * unless it moved whole or the save left no one in it.
 */
async function saveChange(
    tx: DbTransaction,
    at: number,
    box: PlacedBox,
    own: boolean,
    change: Exclude<MembershipChange, { type: "none" }>,
): Promise<BoxLeave | null> {
    const save = (
        params: StoredParams,
        members: readonly ShapeRecipeMember[],
    ) =>
        saveShapeRecipeInTransaction({
            tx,
            beat: at,
            // A member dragged by hand keeps an order set by hand (pathways step 4g)
            keepOrderMarks: true,
            recipe: draggedRecipe(box, params, own),
            members,
            ...(own
                ? { replaces: box.recipe.id }
                : { shapeKey: box.recipe.shapeKey }),
        });
    if (change.type === "move") {
        const out = movedBox(box, change.delta);
        await save(out.params, out.members);
        return null;
    }
    const kept = keptAfter(box, change);
    const recipeId = await save(kept.params as StoredParams, kept.members);
    // Who is in it as saved: the save deletes a recipe it left with no one
    const saved = await readShapeRecipe(tx, recipeId);
    return saved && saved.members.length > 0
        ? { recipeId, beat: at, left: change.left, box, members: saved.members }
        : null;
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
 * An edit that writes at another count too (the starting spots, count 0, of members Held from
 * them, whose whole hold moves) judges the shapes there as they stand there, at their own count.
 *
 * @param beat the moment the edit writes at
 * @param positionOf where a marcher stands before the edit, at `beat` unless another count is
 *   given (the resolver, which doesn't have the edit yet while it is inside its transaction)
 */
export function boxMembershipEdit({
    moves,
    beat,
    positionOf,
}: {
    moves: readonly { marcherId: number; x: number; y: number }[];
    beat: number;
    positionOf: (marcherId: number, at?: number) => XY | undefined;
}): {
    afterWrite: (
        tx: DbTransaction,
        beat: number,
        written: readonly number[],
        edit?: readonly EditWrite[],
    ) => Promise<boolean>;
    readonly leaves: readonly BoxLeave[];
} {
    const leaves: BoxLeave[] = [];
    const movedAll = new Map(
        moves.map((m) => [m.marcherId, { x: m.x, y: m.y }] as const),
    );
    // Each shape is judged once per count the edit writes at (`shapeKey@count`)
    const judged = new Set<string>();
    return {
        leaves,
        async afterWrite(tx, at, written, edit = [{ beat: at, ids: written }]) {
            const here = new Set(written);
            if (![...movedAll.keys()].some((id) => here.has(id))) return false;
            // Who moved at this count, judged on the whole edit, not on each call (a drag inside
            // a hold writes the Held ones to the move arriving at it, apart from the rest, and
            // those Held from their starting spots to count 0). At the edit's count everyone it
            // wrote stands where they were dragged; at another count, only those written there
            const atEdit = sameCount(at, beat);
            const whole = new Set(
                edit.flatMap((w) =>
                    atEdit || sameCount(w.beat, at) ? w.ids : [],
                ),
            );
            const moved = new Map(
                [...movedAll].filter(([id]) => whole.has(id)),
            );
            const recipes = await recipesAround(tx, [...moved.keys()]);
            if (recipes.length === 0) return false;
            // The shapes as they stand at the count written (`positionOf` before the edit)
            const boxes = boxesAt({
                recipes,
                beat: atEdit ? beat : at,
                positionOf: atEdit ? positionOf : (id) => positionOf(id, at),
            });
            let wrote = false;
            for (const read of boxes) {
                const key = `${read.recipe.shapeKey}@${at}`;
                if (judged.has(key)) continue;
                judged.add(key);
                const own = sameCount(recipeCount(read.recipe), at);
                // At its own count, it changes its own listing, not who stands where later
                const box = own ? atOwnCount(read) : read;
                // Members swapped by hand on a page the shape is carried onto stay in it (§9.3)
                const carried = !own && box.carried === true;
                const change = membershipAfter(box, moved, carried);
                if (change.type === "none") continue;
                const left = await saveChange(tx, at, box, own, change);
                if (left) leaves.push(left);
                wrote = true;
            }
            return wrote;
        },
    };
}

/**
 * The recipes that say which shapes `marcherIds` stand in and who else does: every mark of their
 * shapes (so only the mark in force fills by anyone, §9.3), and every recipe listing a member of
 * those, so a member a later shape took counts as taken
 */
async function recipesAround(
    tx: DbTransaction,
    marcherIds: readonly number[],
): Promise<Awaited<ReturnType<typeof readShapeRecipesWithMarksOf>>> {
    if (marcherIds.length === 0) return [];
    const theirs = await readShapeRecipesWithMarksOf({ db: tx, marcherIds });
    const ids = new Set(marcherIds);
    const others = [
        ...new Set(theirs.flatMap((r) => r.members.map((m) => m.marcherId))),
    ].filter((id) => !ids.has(id));
    if (others.length === 0) return theirs;
    const more = await readShapeRecipesWithMarksOf({
        db: tx,
        marcherIds: others,
    });
    const seen = new Set(theirs.map((r) => r.id));
    return [...theirs, ...more.filter((r) => !seen.has(r.id))];
}
