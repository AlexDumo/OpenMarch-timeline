import {
    CLEAR_PX,
    stackedPlacement,
    type BarRect,
    type Placement,
    type PlacementInput,
} from "@/shapes/editor/editorPlacement";
import { clearSpot, type Rect } from "@/components/canvas/fieldLayers";

/** How far the drawing bar sits in from the field's edge: as far as the pen's banner at the top */
export const EDGE_GAP_PX = 12;

export interface PathBarInput extends PlacementInput {
    /**
     * Other layers on the field the bar keeps off, in the field element's px: the pen's banner,
     * the field's controls (the zoom box, the Inspector's tab) and the touch toolbar's panel
     */
    readonly layers?: readonly Rect[];
}

/** The line's extent (its outline and its handles inside the field) as one box, CLEAR_PX out */
function lineBox(input: PathBarInput): Rect | null {
    const { fieldWidth, fieldHeight } = input;
    const points = [
        ...input.outline,
        ...(input.handles ?? []).filter(
            (h) =>
                h.x >= 0 && h.x <= fieldWidth && h.y >= 0 && h.y <= fieldHeight,
        ),
    ];
    if (points.length === 0) return null;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const left = Math.min(...xs) - CLEAR_PX;
    const top = Math.min(...ys) - CLEAR_PX;
    return {
        left,
        top,
        width: Math.max(...xs) + CLEAR_PX - left,
        height: Math.max(...ys) + CLEAR_PX - top,
    };
}

/**
 * Where the path pen's floating bar goes, in the field element's px.
 *
 * Once a path is drawn (open or closed) it sits beside the line, as the shape editor sits beside a
 * shape, stacked clear of a placed shape's bar (`stackedPlacement`).
 *
 * While the pen draws, the next corner goes anywhere around the marchers, so a bar beside them sat
 * where a person clicks (#1374). It keeps to the field's edge instead, centered: the bottom edge, or
 * the top edge under the pen's banner when the line is in the field's lower half, off the line,
 * the shape's bar and the field's layers (slid along the edge to clear them), the other edge when
 * that one has no room. `PathEditorBar` pins it there while the
 * line grows, so Finish never moves under the pointer.
 */
export function pathBarPlacement(
    input: PathBarInput,
    shapeBar: BarRect | null,
    drawing: boolean,
): Placement {
    const { width, height, fieldWidth, fieldHeight } = input;
    const bounds = { left: 0, top: 0, width: fieldWidth, height: fieldHeight };
    const line = lineBox(input);
    const keepOff: Rect[] = [
        ...(line ? [line] : []),
        ...(shapeBar && shapeBar.width > 0 && shapeBar.height > 0
            ? [shapeBar]
            : []),
        ...(input.layers ?? []),
    ];
    const clearAt = (at: Placement): Placement | null => {
        const spot = clearSpot({ ...at, width, height }, keepOff, bounds);
        return spot.clear
            ? { left: spot.left, top: spot.top, above: at.above }
            : null;
    };
    if (!drawing) return stackedPlacement(input, shapeBar);
    const left = Math.max(0, (fieldWidth - width) / 2);
    const bottom: Placement = {
        left,
        top: fieldHeight - height - EDGE_GAP_PX,
        above: false,
    };
    const top: Placement = { left, top: EDGE_GAP_PX, above: true };
    // The edge farther from the line first
    const low = line !== null && line.top + line.height / 2 > fieldHeight / 2;
    const [first, second] = low ? [top, bottom] : [bottom, top];
    return clearAt(first) ?? clearAt(second) ?? first;
}
