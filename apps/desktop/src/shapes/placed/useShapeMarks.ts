import { useMemo } from "react";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import { useBoxSelectionStore } from "./boxSelectionStore";
import { usePlacedBoxStore } from "./placedBoxStore";
import { shapeMarksOf, type ShapeMark } from "./shapeMarks";

/**
 * The show's shape marks for the timeline's diamonds (ADR 0006 §8.7), in spec beats, with the
 * shape selected whole on the field (§9.2), whose marks light up. None while the View tab's Shapes
 * setting is Off, as the field then draws no shapes either.
 */
export function useShapeMarks(): {
    readonly marks: readonly ShapeMark[];
    readonly selectedKey: number | null;
} {
    const recipes = usePlacedBoxStore((s) => s.recipes);
    const off = useUiSettingsStore((s) => s.uiSettings.shapes === "off");
    const selectedKey = useBoxSelectionStore(
        (s) => s.selected?.recipe.shapeKey ?? null,
    );
    const marks = useMemo(
        () => (off ? [] : shapeMarksOf(recipes)),
        [off, recipes],
    );
    return useMemo(() => ({ marks, selectedKey }), [marks, selectedKey]);
}
