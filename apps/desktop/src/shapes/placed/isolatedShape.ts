import type { PlacedBox } from "./placedBox";
import { recipeCount, sameCount } from "./recipeCount";

/** What isolation knows of the isolated move: where it ends and who is in it */
export interface IsolatedMove {
    readonly end: number;
    readonly marcherIds: ReadonlySet<number>;
}

/**
 * Whether the isolated move holds `box`: it stands at the move's end and every member is in the
 * move (ADR 0006 revision of 2026-11-22, §3). Only then can the shape be edited, ungrouped or
 * have a member removed while the move is isolated: isolation promises edits stay in one move.
 */
export const shapeInIsolatedMove = (
    box: PlacedBox,
    move: IsolatedMove,
): boolean =>
    sameCount(recipeCount(box.recipe), move.end) &&
    box.recipe.members.every((m) => move.marcherIds.has(m.marcherId));
