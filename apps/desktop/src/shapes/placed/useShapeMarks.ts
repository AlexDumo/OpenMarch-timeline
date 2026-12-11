import { useMemo } from "react";
import { useSelectedMarchers } from "@/context/SelectedMarchersContext";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import { useBoxSelectionStore } from "./boxSelectionStore";
import { usePlacedBoxStore } from "./placedBoxStore";
import {
    joinedShapeKey,
    shapeMarksOf,
    shapesByMarcher,
    shownShapeKeys,
    type ShapeMark,
} from "./shapeMarks";

/** No marchers selected */
const NONE: readonly number[] = [];

/**
 * The shape marks the timeline's diamonds show (ADR 0006 §8.7), in spec beats: those of every
 * shape that lists a selected marcher in one of its marks, plus the selected shape's (owner,
 * 2026-12-11); none with nothing selected. With the shape selected whole on the field (§9.2),
 * whose marks light up, and the shape whose marks are joined. None while the View tab's Shapes
 * setting is Off, as the field then draws no shapes either.
 */
export function useShapeMarks(): {
    readonly marks: readonly ShapeMark[];
    readonly selectedKey: number | null;
    readonly joinedKey: number | null;
} {
    const recipes = usePlacedBoxStore((s) => s.recipes);
    const off = useUiSettingsStore((s) => s.uiSettings.shapes === "off");
    const selectedKey = useBoxSelectionStore(
        (s) => s.selected?.recipe.shapeKey ?? null,
    );
    const selectedMarchers = useSelectedMarchers()?.selectedMarchers;
    const selectedIds = useMemo(
        () => selectedMarchers?.map((m) => m.id) ?? NONE,
        [selectedMarchers],
    );
    // Rebuilt when the recipes are read back; a selection change only looks marchers up in it
    const all = useMemo(
        () => ({
            marks: off ? [] : shapeMarksOf(recipes),
            byMarcher: shapesByMarcher(off ? [] : recipes),
        }),
        [off, recipes],
    );
    return useMemo(() => {
        const shown = shownShapeKeys(all.byMarcher, selectedIds, selectedKey);
        return {
            marks:
                shown.size === 0
                    ? []
                    : all.marks.filter((m) => shown.has(m.shapeKey)),
            selectedKey,
            joinedKey: joinedShapeKey(shown, selectedKey),
        };
    }, [all, selectedIds, selectedKey]);
}
