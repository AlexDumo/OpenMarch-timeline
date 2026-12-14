import {
    readShapeRecipe,
    readShapeRecipesAround,
    refitShapeMarkInTransaction,
    saveShapeRecipeInTransaction,
    type ShapeRecipeMember,
} from "@/db-functions/shapeRecipes";
import type { DbTransaction } from "@/db-functions/types";
import type { EditWrite } from "@/db-functions/timelineMoves";
import type { XY } from "../types";
import {
    movedBox,
    placedOf,
    withoutMembers,
    type MembershipChange,
    type PlacedBox,
    type PlacedRecipe,
    type StoredParams,
} from "./placedBox";
import { recipeCount, sameCount } from "./recipeCount";
import { withDrawnTurn } from "../frame/drawnTurn";
import {
    MARK_MOVES_WITH,
    judgeDrag,
    standsUntil,
    type DragJudgement,
    type Landing,
    type MarkRide,
    type StandingSpan,
} from "./dragJudge";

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
 * Saves what an edit at count `at` did to `box` (`change`, not "none"): at its own count (`own`)
 * over its recipe, else as a new mark of its shape; moved whole, without the members Basic didn't
 * move (`refused`). The members who left and the box as saved, unless it moved whole or the save
 * left no one in it.
 */
async function saveChange(
    tx: DbTransaction,
    at: number,
    box: PlacedBox,
    own: boolean,
    change: Exclude<MembershipChange, { type: "none" }>,
    refused: readonly number[] = [],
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
        const stays = new Set(refused);
        await save(
            out.params,
            out.members.filter((m) => !stays.has(m.marcherId)),
        );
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
 * Keeps placed shapes true to the field through a coordinate edit
 * (docs/timeline/research/shapes/07-placed-boxes.md, ADR 0006 §9.3): `afterWrite` runs inside the
 * edit, after its positions are written, and saves what the edit did to the shapes its marchers
 * are in, in the same undo step, by one rule (`judgeDrag`):
 *
 * - **One verdict per shape, at the playhead:** every member standing in it moved the same way,
 *   and the shape moved; some were dragged off every spot, and they were pulled out, their spots
 *   kept as holes with no toast (ADR 0006 §4); or some traded spots.
 * - **Every mark the drag reached is re-fitted at its own count:** a pulled marcher leaves it; it
 *   moves with its marchers when more than half of those standing in it traveled with their
 *   shape (`MARK_MOVES_WITH`); otherwise marchers that traded spots are listed where they stand.
 *   Nobody leaves a shape because the shape was moved.
 * - **A shape that still doesn't read as its verdict at the playhead is saved there**, a new mark
 *   of the same shape (its `shapeKey`) with no turn copied; the earlier one stays as it was.
 *
 * The whole edit is judged once, at `afterWrite`'s first call, when every position is written (a
 * drag inside holds writes Held marchers to the moves arriving at their holds, and those Held
 * from their starting spots to count 0, each in a call of its own), from the recipes as they were
 * before it. Each dragged marcher lands where its write says (`EditWrite.landings`, else the
 * write's count) and stands there until the end of its standing span at that count before the
 * edit (`standsUntil` over `spansOf`, from the resolver).
 *
 * @param beat the moment the edit writes at: the playhead
 * @param refused moves Basic didn't write (marchers locked on the page): a shape the rest move
 *   whole moves without them
 * @param positionOf where a marcher stands before the edit, at `beat` unless another count is
 *   given (the resolver, which doesn't have the edit yet while it is inside its transaction)
 * @param spansOf a marcher's spans before the edit (the resolver's `spanInfos`); without them,
 *   every dragged marcher stands still from its landing through the playhead
 * @param ride rule 2(b) (`MARK_MOVES_WITH`), for tests of the other option
 */
export function boxMembershipEdit({
    moves,
    beat,
    refused = [],
    positionOf,
    spansOf,
    ride = MARK_MOVES_WITH,
}: {
    moves: readonly { marcherId: number; x: number; y: number }[];
    beat: number;
    refused?: readonly { marcherId: number; x: number; y: number }[];
    positionOf: (marcherId: number, at?: number) => XY | undefined;
    spansOf?: (marcherId: number) => readonly StandingSpan[];
    ride?: MarkRide;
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
            // Where each written marcher's new spot starts
            const landed = new Map<number, { at: number; to: XY }>();
            for (const write of edit) {
                const early = new Map(
                    write.landings?.map((l) => [l.marcherId, l.at] as const),
                );
                for (const id of write.ids) {
                    const to = movedAll.get(id);
                    if (to && !landed.has(id))
                        landed.set(id, { at: early.get(id) ?? write.beat, to });
                }
            }
            if (landed.size === 0) return false;
            judged = true;
            const recipes = await readShapeRecipesAround({
                db: tx,
                marcherIds: [...landed.keys()],
            });
            if (recipes.length === 0) return false;
            // How long each stands on its new spot: read only for marchers some shape lists
            const listed = new Set(
                recipes.flatMap((r) => r.members.map((m) => m.marcherId)),
            );
            const landings = new Map<number, Landing>();
            for (const [id, l] of landed)
                landings.set(id, {
                    ...l,
                    until:
                        spansOf && listed.has(id)
                            ? standsUntil(spansOf(id), l.at)
                            : Math.max(beat, l.at),
                });
            const judgement = judgeDrag({
                recipes,
                beat,
                landings,
                refused: new Map(
                    refused.map((m) => [m.marcherId, { x: m.x, y: m.y }]),
                ),
                before: (id, count) => positionOf(id, count),
                ride,
            });
            // As the moves store the drag's count, when anything was written at it
            const drag =
                edit.find((w) => sameCount(w.beat, beat))?.beat ?? beat;
            leaves.push(...(await writeJudgement(tx, judgement, drag)));
            return judgement.refits.length > 0 || judgement.saves.length > 0;
        },
    };
}

/**
 * Writes a drag's judgement in `tx`: every re-fitted mark in place, then each save at the drag's
 * count `drag`. Who left a shape, and the shape as saved without them.
 */
async function writeJudgement(
    tx: DbTransaction,
    judgement: DragJudgement,
    drag: number,
): Promise<BoxLeave[]> {
    const leaves: BoxLeave[] = [];
    for (const refit of judgement.refits) {
        await refitShapeMarkInTransaction(tx, {
            id: refit.recipe.id,
            ...(!sameParams(refit.recipe.params, refit.after.params) && {
                params: refit.after.params,
            }),
            ...(refit.delta && { shift: refit.delta }),
            left: refit.left,
            relisted: refit.relisted,
        });
        const box = refit.left.length > 0 ? boxOf(refit.after) : null;
        if (box)
            leaves.push({
                recipeId: refit.recipe.id,
                beat: recipeCount(refit.recipe),
                left: refit.left,
                box,
                members: refit.after.members,
            });
    }
    for (const save of judgement.saves) {
        const left = await saveChange(
            tx,
            drag,
            save.box,
            save.own,
            save.change,
            save.refused,
        );
        if (left) leaves.push(left);
    }
    return leaves;
}

/** Two recipes' params the same, as stored */
const sameParams = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);

/** `recipe` read back as a placed shape at its own count, or null when no one is left in it */
function boxOf(recipe: PlacedRecipe): PlacedBox | null {
    if (recipe.members.length === 0) return null;
    const shape = placedOf(recipe);
    return shape
        ? { recipe, ...shape, endBeat: recipeCount(recipe), open: [] }
        : null;
}
