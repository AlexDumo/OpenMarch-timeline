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
 * A Held marcher stands on its new spot over its whole hold (`EditWrite.holds`), so every mark of
 * its shapes inside the hold (count 0 for one Held from its starting spot) is judged too, at its
 * own count, on the members that stand there. A shape carried to the drag's count from such a
 * mark, all of whose moved members stand on their new spots there, is changed only at that mark
 * (as a Held shape's edit is, #485), unless it moved whole at the drag's count and some of them
 * leave that mark (a member not in the drag still stands on its spot there): then it's saved at
 * the drag's count too, so it still shows there.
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
            const standsAt = newSpotsOf(edit);
            const writtenIds = new Set(edit.flatMap((w) => w.ids));
            const moved = new Map(
                [...movedAll].filter(([id]) => writtenIds.has(id)),
            );
            if (moved.size === 0) return false;
            judged = true;
            const recipes = await readShapeRecipesAround({
                db: tx,
                marcherIds: [...moved.keys()],
            });
            if (recipes.length === 0) return false;
            const marks = judgeMarks(recipes, beat, (count) => ({
                moved: new Map(
                    [...moved].filter(([id]) => standsAt(id, count)),
                ),
                positionOf: (id) => positionOf(id, count),
            }));
            const atMark = new Map(marks.map((j) => [j.box.recipe.id, j]));
            const drag = judge(
                // As the moves store the drag's count, when anything was written at it
                edit.find((w) => sameCount(w.beat, beat))?.beat ?? beat,
                boxesAt({ recipes, beat, positionOf }),
                moved,
            ).filter(
                (j) =>
                    j.own ||
                    savedAtDrag(j, atMark.get(j.box.recipe.id), (id, count) =>
                        moved.has(id) ? standsAt(id, count) : true,
                    ),
            );
            for (const j of [...drag, ...marks]) {
                const left = await saveChange(tx, j.at, j.box, j.own, j.change);
                if (left) leaves.push(left);
            }
            return drag.length + marks.length > 0;
        },
    };
}

/**
 * Where each marcher an edit wrote stands on its new spot: over its hold (`EditWrite.holds`), else
 * at the count it was written at. Whether `id` stands on its new spot at `count`.
 */
function newSpotsOf(
    edit: readonly EditWrite[],
): (id: number, count: number) => boolean {
    const spans = new Map<number, { start: number; end: number }[]>();
    for (const w of edit) {
        const holds = new Map(
            (w.holds ?? []).map((h) => [h.marcherId, h] as const),
        );
        for (const id of w.ids)
            spans.set(id, [
                ...(spans.get(id) ?? []),
                holds.get(id) ?? { start: w.beat, end: w.beat },
            ]);
    }
    return (id, count) =>
        (spans.get(id) ?? []).some(
            (s) =>
                sameCount(s.start, count) ||
                sameCount(s.end, count) ||
                (s.start < count && count < s.end),
        );
}

/**
 * Whether a shape carried to the drag's count (`j`) is saved there: not when every dragged member
 * of it stands on its new spot at the mark it's carried from (`standsThere`), which is judged on
 * its own (`mark`, its change there), unless it moved whole here and leaves that mark (someone not
 * dragged still stands on a spot there), so it still shows here.
 */
function savedAtDrag(
    j: Judged,
    mark: Judged | undefined,
    standsThere: (id: number, count: number) => boolean,
): boolean {
    const count = recipeCount(j.box.recipe);
    if (!j.box.recipe.members.every((m) => standsThere(m.marcherId, count)))
        return true;
    return j.change.type === "move" && mark?.change.type === "leave";
}

/**
 * What an edit does to every mark of `recipes` but those at the drag's count (`beat`): each judged
 * at its own count on the members standing on their new spots there (`at`, with where everyone
 * stood there before the edit)
 */
function judgeMarks(
    recipes: Parameters<typeof boxesAt>[0]["recipes"],
    beat: number,
    at: (count: number) => {
        moved: ReadonlyMap<number, XY>;
        positionOf: (id: number) => XY | undefined;
    },
): Judged[] {
    const out: Judged[] = [];
    const counts = [...new Set(recipes.map((r) => recipeCount(r)))].filter(
        (c) => !sameCount(c, beat),
    );
    for (const count of counts) {
        const { moved, positionOf } = at(count);
        if (moved.size === 0) continue;
        const own = boxesAt({ recipes, beat: count, positionOf }).filter(
            (box) => sameCount(recipeCount(box.recipe), count),
        );
        out.push(...judge(count, own, moved));
    }
    return out;
}

/** What an edit does to one box at one count, before it's saved */
interface Judged {
    readonly at: number;
    readonly box: PlacedBox;
    readonly own: boolean;
    readonly change: Exclude<MembershipChange, { type: "none" }>;
}

/** What moving `moved` does to `boxes` (the shapes at count `at`, as they stood before the edit) */
function judge(
    at: number,
    boxes: readonly PlacedBox[],
    moved: ReadonlyMap<number, XY>,
): Judged[] {
    const out: Judged[] = [];
    for (const shown of boxes) {
        const own = sameCount(recipeCount(shown.recipe), at);
        // At its own count, it changes its own listing, not who stands where later
        const box = own ? atOwnCount(shown) : shown;
        // Members swapped by hand on a page the shape is carried onto stay in it (§9.3)
        const carried = !own && box.carried === true;
        const change = membershipAfter(box, moved, carried);
        if (change.type !== "none") out.push({ at, box, own, change });
    }
    return out;
}
