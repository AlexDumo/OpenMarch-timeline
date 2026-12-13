import {
    readShapeRecipe,
    readShapeRecipesAround,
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
 * The whole edit is judged once, at `afterWrite`'s first call, when every position is written
 * (a drag inside holds writes the Held ones to the moves arriving at them, apart from the rest,
 * and those Held from their starting spots to count 0, each in a call of its own), from the
 * recipes as they were before it. At the drag's count everyone the edit wrote stands where they
 * were dragged, even when nothing was written at it (all of them Held from their starting spots).
 * A count other than the drag's (count 0) is judged against the shapes as they stand there, at
 * their own count. A shape carried to the drag's count from that other count, none of whose moved
 * members was written at the drag's count, is changed only there, at its own count (as a Held
 * shape's edit is, #485).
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
    let judged = false;
    return {
        leaves,
        async afterWrite(tx, at, written, edit = [{ beat: at, ids: written }]) {
            if (judged) return false;
            const writtenAt = (count: number) =>
                new Set(
                    edit.flatMap((w) =>
                        sameCount(w.beat, count) ? w.ids : [],
                    ),
                );
            const movedOf = (ids: ReadonlySet<number>) =>
                new Map([...movedAll].filter(([id]) => ids.has(id)));
            const moved = movedOf(new Set(edit.flatMap((w) => w.ids)));
            if (moved.size === 0) return false;
            judged = true;
            const recipes = await readShapeRecipesAround({
                db: tx,
                marcherIds: [...moved.keys()],
            });
            if (recipes.length === 0) return false;
            const others = [
                ...new Set(
                    edit.map((w) => w.beat).filter((b) => !sameCount(b, beat)),
                ),
            ];
            const atDrag = writtenAt(beat);
            const drag = await judgeAt(tx, {
                // As the moves store the drag's count, when anything was written at it
                at: edit.find((w) => sameCount(w.beat, beat))?.beat ?? beat,
                boxes: boxesAt({ recipes, beat, positionOf }),
                moved,
                leaves,
                elsewhere: (box) =>
                    others.some((c) => sameCount(recipeCount(box.recipe), c)) &&
                    !box.recipe.members.some(
                        (m) =>
                            moved.has(m.marcherId) && atDrag.has(m.marcherId),
                    ),
            });
            let wrote = drag;
            for (const count of others) {
                const there = await judgeAt(tx, {
                    at: count,
                    boxes: boxesAt({
                        recipes,
                        beat: count,
                        positionOf: (id) => positionOf(id, count),
                    }),
                    moved: movedOf(writtenAt(count)),
                    leaves,
                });
                wrote ||= there;
            }
            return wrote;
        },
    };
}

/**
 * Judges `boxes` (the shapes at a count, as they stood before the edit) on `moved`, saving each
 * change at `at` and adding who left to `leaves`; a carried shape `elsewhere` says is changed at
 * another count is left alone. Whether anything was saved.
 */
async function judgeAt(
    tx: DbTransaction,
    {
        at,
        boxes,
        moved,
        leaves,
        elsewhere,
    }: {
        at: number;
        boxes: readonly PlacedBox[];
        moved: ReadonlyMap<number, XY>;
        leaves: BoxLeave[];
        elsewhere?: (box: PlacedBox) => boolean;
    },
): Promise<boolean> {
    if (moved.size === 0) return false;
    let wrote = false;
    for (const shown of boxes) {
        const own = sameCount(recipeCount(shown.recipe), at);
        if (!own && elsewhere?.(shown)) continue;
        // At its own count, it changes its own listing, not who stands where later
        const box = own ? atOwnCount(shown) : shown;
        // Members swapped by hand on a page the shape is carried onto stay in it (§9.3)
        const carried = !own && box.carried === true;
        const change = membershipAfter(box, moved, carried);
        if (change.type === "none") continue;
        const left = await saveChange(tx, at, box, own, change);
        if (left) leaves.push(left);
        wrote = true;
    }
    return wrote;
}
