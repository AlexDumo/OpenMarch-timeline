import { isOrderMarkKind } from "@/db-functions/shapeRecipes";
import { isUngrouped, PLACED_KINDS, type PlacedRecipe } from "./placedBox";
import { recipeCount, recipeShapeKey, sameCount } from "./recipeCount";

/**
 * Shape marks on the timeline (ADR 0006 §8, §9.2): a diamond at the count of every recipe that
 * describes a shape, carrying the shape kind's glyph. Every mark of one shape shares its
 * `shapeKey`, so selecting the shape lights all of its marks and joins them; the other shapes'
 * marks dim. Ungroup marks and order marks are no shapes and get no diamond. Everything here is
 * pure.
 */

/** The recipe kinds the field draws: every placed kind (a Curve saves Line recipes) */
const DRAWN_KINDS: ReadonlySet<string> = new Set(
    PLACED_KINDS.map((kind) => kind.shape.id),
);

/** The small picture inside a shape mark's diamond */
export type ShapeMarkGlyph = "box" | "ring" | "line";

/** One shape mark: a recipe at a count */
export interface ShapeMark {
    /** The recipe's id */
    readonly id: number;
    /** The count it stands at, in spec beats */
    readonly beat: number;
    /** Which shape it is a mark of (`recipeShapeKey`) */
    readonly shapeKey: number;
    /** The recipe's kind (`ShapeRecipeRecord.kind`) */
    readonly kind: string;
    readonly glyph: ShapeMarkGlyph;
}

/** How a mark is drawn: as usual, lit (its shape is selected) or dimmed (another one is) */
export type ShapeMarkState = "normal" | "lit" | "dim";

/**
 * The glyph for a recipe kind: a box for boxes and grids (groups of marchers kept where they
 * stand), a ring for circles and arcs, a line for lines and curves (a Curve saves Line recipes)
 */
export function shapeMarkGlyph(kind: string): ShapeMarkGlyph {
    switch (kind) {
        case "circle":
        case "arc":
            return "ring";
        case "line":
            return "line";
        default:
            return "box";
    }
}

/**
 * The shape marks among `recipes`, by count and then by shape: one per recipe that describes a
 * shape of a kind the app draws. Ungroup marks, order marks and kinds from a newer app (which the
 * field doesn't draw either) have none.
 */
export function shapeMarksOf(
    recipes: readonly Pick<PlacedRecipe, "id" | "beat" | "shapeKey" | "kind">[],
): ShapeMark[] {
    return recipes
        .filter(
            (recipe) =>
                !isUngrouped(recipe) &&
                !isOrderMarkKind(recipe.kind) &&
                DRAWN_KINDS.has(recipe.kind),
        )
        .map((recipe) => ({
            id: recipe.id,
            beat: recipeCount(recipe),
            shapeKey: recipeShapeKey(recipe),
            kind: recipe.kind,
            glyph: shapeMarkGlyph(recipe.kind),
        }))
        .sort((a, b) => a.beat - b.beat || a.shapeKey - b.shapeKey);
}

/** How `mark` is drawn while the shape `selectedKey` is selected (null: none is) */
export function shapeMarkState(
    mark: Pick<ShapeMark, "shapeKey">,
    selectedKey: number | null,
): ShapeMarkState {
    if (selectedKey === null) return "normal";
    return mark.shapeKey === selectedKey ? "lit" : "dim";
}

/**
 * The line joining the selected shape's marks, from its first count to its last, or null when
 * nothing is selected or the shape has one mark (it doesn't change)
 */
export function joinedSpan(
    marks: readonly ShapeMark[],
    selectedKey: number | null,
): { readonly start: number; readonly end: number } | null {
    if (selectedKey === null) return null;
    const beats = marks
        .filter((m) => m.shapeKey === selectedKey)
        .map((m) => m.beat);
    if (beats.length < 2) return null;
    const start = Math.min(...beats);
    const end = Math.max(...beats);
    return end > start ? { start, end } : null;
}

/**
 * Where each mark sits beside the others at its count, in diamonds right of the count (0 for the
 * first, 1 for the next…), by mark id: two shapes marked on one page sit side by side rather than
 * on top of each other, in the order of their shapes. The first stays on the count and the rest go
 * right, into the next page's box, so none reaches back over the page's name before its flag.
 */
export function markOffsets(
    marks: readonly ShapeMark[],
): ReadonlyMap<number, number> {
    const out = new Map<number, number>();
    let i = 0;
    while (i < marks.length) {
        let j = i;
        while (j < marks.length && sameCount(marks[j]!.beat, marks[i]!.beat))
            j++;
        for (let k = i; k < j; k++) out.set(marks[k]!.id, k - i);
        i = j;
    }
    return out;
}

/** The mark of shape `shapeKey` at count `beat`, if it has one there */
export function shapeMarkAt<R extends Pick<PlacedRecipe, "beat" | "shapeKey">>(
    recipes: readonly R[],
    shapeKey: number,
    beat: number,
): R | null {
    return (
        recipes.find(
            (r) =>
                recipeShapeKey(r) === shapeKey &&
                sameCount(recipeCount(r), beat),
        ) ?? null
    );
}

/** Shape `shapeKey`'s last mark before count `beat` (§9.2: the previous mark of the same key) */
export function previousShapeMark<
    R extends Pick<PlacedRecipe, "beat" | "shapeKey">,
>(recipes: readonly R[], shapeKey: number, beat: number): R | null {
    let best: R | null = null;
    for (const r of recipes) {
        if (recipeShapeKey(r) !== shapeKey) continue;
        const count = recipeCount(r);
        if (count >= beat || sameCount(count, beat)) continue;
        if (!best || count > recipeCount(best)) best = r;
    }
    return best;
}

/**
 * Why **Make shape match previous page** can't run for shape `shapeKey` at count `beat`, or null
 * when it can (§8.5): no shape is selected, the shape has no mark of its own at the count (the
 * page carries it), or that mark is the shape's first.
 */
export type MatchPreviousRefusal = "noShape" | "noMarkHere" | "firstMark";

export function matchPreviousRefusal(
    recipes: readonly Pick<PlacedRecipe, "beat" | "shapeKey">[],
    shapeKey: number | null,
    beat: number,
): MatchPreviousRefusal | null {
    if (shapeKey === null) return "noShape";
    if (!shapeMarkAt(recipes, shapeKey, beat)) return "noMarkHere";
    if (!previousShapeMark(recipes, shapeKey, beat)) return "firstMark";
    return null;
}
