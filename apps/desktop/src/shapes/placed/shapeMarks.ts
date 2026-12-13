import { isOrderMarkKind } from "@/db-functions/shapeRecipes";
import { isUngrouped, PLACED_KINDS, type PlacedRecipe } from "./placedBox";
import { recipeCount, recipeShapeKey, sameCount } from "./recipeCount";

/**
 * Shape marks on the timeline (ADR 0006 §8, §9.2): a diamond at the count of every recipe that
 * describes a shape, carrying the shape kind's glyph. Every mark of one shape shares its
 * `shapeKey`. Diamonds follow the selection (owner, 2026-12-11): only the shapes that list a
 * selected marcher in one of their marks, plus the selected shape, show; the selected shape's
 * marks light up and join. Marks of several shapes at one count draw as one diamond with a number.
 * Ungroup marks and order marks are no shapes and get no diamond. Everything here is pure.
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
    /** Who the recipe lists, in slot order: names the shape where several share a diamond */
    readonly marcherIds: readonly number[];
}

/** How a diamond is drawn: as usual, or lit (the selected shape has a mark there) */
export type ShapeMarkState = "normal" | "lit";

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

/** Whether `recipe` is a shape mark: a shape of a kind the app draws, not an ungroup or order mark */
const isShapeMarkRecipe = (recipe: Pick<PlacedRecipe, "kind">): boolean =>
    !isUngrouped(recipe) &&
    !isOrderMarkKind(recipe.kind) &&
    DRAWN_KINDS.has(recipe.kind);

/**
 * The shape marks among `recipes`, by count and then by shape: one per recipe that describes a
 * shape of a kind the app draws. Ungroup marks, order marks and kinds from a newer app (which the
 * field doesn't draw either) have none.
 */
export function shapeMarksOf(
    recipes: readonly Pick<
        PlacedRecipe,
        "id" | "beat" | "shapeKey" | "kind" | "members"
    >[],
): ShapeMark[] {
    return recipes
        .filter(isShapeMarkRecipe)
        .map((recipe) => ({
            id: recipe.id,
            beat: recipeCount(recipe),
            shapeKey: recipeShapeKey(recipe),
            kind: recipe.kind,
            glyph: shapeMarkGlyph(recipe.kind),
            marcherIds: recipe.members.map((m) => m.marcherId),
        }))
        .sort((a, b) => a.beat - b.beat || a.shapeKey - b.shapeKey);
}

/**
 * Which shapes list each marcher, by marcher id: every shape (`recipeShapeKey`) with a shape mark
 * (`shapeMarksOf`) whose members include them, in shape order. Read from the members each mark stores, not from where
 * anyone stands; built once per read of the recipes, so a selection change only looks marchers up.
 */
export function shapesByMarcher(
    recipes: readonly Pick<PlacedRecipe, "shapeKey" | "kind" | "members">[],
): ReadonlyMap<number, readonly number[]> {
    const sets = new Map<number, Set<number>>();
    for (const recipe of recipes) {
        if (!isShapeMarkRecipe(recipe)) continue;
        const key = recipeShapeKey(recipe);
        for (const { marcherId } of recipe.members) {
            let keys = sets.get(marcherId);
            if (!keys) sets.set(marcherId, (keys = new Set()));
            keys.add(key);
        }
    }
    const out = new Map<number, readonly number[]>();
    for (const [id, keys] of sets)
        out.set(
            id,
            [...keys].sort((a, b) => a - b),
        );
    return out;
}

/**
 * The shapes whose diamonds show (owner, 2026-12-11): every shape that lists one of
 * `selectedMarcherIds` (`shapesByMarcher`), on any page, plus the selected shape `selectedKey`.
 * Nothing selected: none.
 */
export function shownShapeKeys(
    byMarcher: ReadonlyMap<number, readonly number[]>,
    selectedMarcherIds: Iterable<number>,
    selectedKey: number | null,
): ReadonlySet<number> {
    const out = new Set<number>();
    if (selectedKey !== null) out.add(selectedKey);
    for (const id of selectedMarcherIds)
        for (const key of byMarcher.get(id) ?? []) out.add(key);
    return out;
}

/**
 * The shape whose marks are joined by a line: the selected one, or with no shape selected the only
 * shape shown (its marchers are selected), or null
 */
export function joinedShapeKey(
    shown: ReadonlySet<number>,
    selectedKey: number | null,
): number | null {
    if (selectedKey !== null) return selectedKey;
    if (shown.size !== 1) return null;
    const [only] = shown;
    return only ?? null;
}

/**
 * The line joining shape `joinedKey`'s marks (`joinedShapeKey`), from its first count to its last,
 * or null when no shape is joined or it has one mark (it doesn't change)
 */
export function joinedSpan(
    marks: readonly ShapeMark[],
    joinedKey: number | null,
): { readonly start: number; readonly end: number } | null {
    if (joinedKey === null) return null;
    const beats = marks
        .filter((m) => m.shapeKey === joinedKey)
        .map((m) => m.beat);
    if (beats.length < 2) return null;
    const start = Math.min(...beats);
    const end = Math.max(...beats);
    return end > start ? { start, end } : null;
}

/** The marks at one count, drawn as one diamond (`stackShapeMarks`) */
export interface ShapeMarkStack {
    /** The count, in spec beats (or view beats, as the marks are) */
    readonly beat: number;
    /**
     * Its marks, never empty: the selected shape's first when it has one here, then the rest in
     * shape order. The first gives the diamond its glyph.
     */
    readonly marks: readonly ShapeMark[];
    /** Lit when the selected shape has a mark here */
    readonly state: ShapeMarkState;
}

/**
 * The diamonds to draw for `marks` (sorted by count, as `shapeMarksOf` gives them): one per count,
 * holding every mark there, so several shapes at one count are one diamond with a number rather
 * than diamonds side by side. Its glyph is the first shape's, or the selected shape's (lit) when
 * it is among them.
 */
export function stackShapeMarks(
    marks: readonly ShapeMark[],
    selectedKey: number | null = null,
): ShapeMarkStack[] {
    const out: ShapeMarkStack[] = [];
    let i = 0;
    while (i < marks.length) {
        let j = i;
        while (j < marks.length && sameCount(marks[j]!.beat, marks[i]!.beat))
            j++;
        const here = marks.slice(i, j);
        const selected = here.findIndex((m) => m.shapeKey === selectedKey);
        if (selected > 0) here.unshift(...here.splice(selected, 1));
        out.push({
            beat: marks[i]!.beat,
            marks: here,
            state: selected >= 0 ? "lit" : "normal",
        });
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
