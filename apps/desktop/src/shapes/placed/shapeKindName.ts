import tolgee from "@/global/singletons/Tolgee";
import { lineSegments, type LineParams } from "../line/lineGeometry";
import { lineTool } from "../line/lineTool";
import type { AnyToolKind } from "../tool/toolKind";
import { placedOf, type PlacedRecipe } from "./placedBox";

/**
 * A placed shape's kind as the field names it: the kind's own name ("Box", "Circle", "Arc"), and
 * "Curve" for a Line drawn with curves (the Curve tool saves a Line recipe, so the name is read
 * from its geometry). One name for every place that says which kind a shape is.
 */
export function shapeKindName(kind: AnyToolKind, params: unknown): string {
    return kind === lineTool &&
        lineSegments(params as LineParams).some(({ type }) => type !== "line")
        ? tolgee.t("shapes.kinds.curve.label", "Curve")
        : kind.shape.label;
}

/** `shapeKindName` for a stored mark, or null when it isn't a kind this app reads */
export function recipeKindName(
    recipe: Pick<PlacedRecipe, "id" | "kind" | "kindVersion" | "params"> & {
        readonly members: readonly unknown[];
    },
): string | null {
    const box = placedOf(recipe);
    return box ? shapeKindName(box.kind, box.params) : null;
}
