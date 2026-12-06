import { activeFieldEditor } from "@/field/editor/activeFieldEditor";
import { DOT_RADIUS } from "@/field/editor/hitTest";
import { frameView } from "@/field/editor/view";
import { fieldEditMode } from "@/field/editMode/fieldEditModeStore";
import { useFieldViewStore } from "./three/fieldView";
import { glideTo, glideToFit } from "./three/fieldNavigation";

/**
 * How far past the base zoom (100%) Zoom to selection goes, so one marcher or a tight group is
 * framed close but not at the field's greatest zoom.
 */
export const MAX_FRAME_ZOOM = 4;

/** Room around the selected dots for their outlines and drill numbers, in field units */
const DOT_ROOM = DOT_RADIUS * 3;

/**
 * Zoom to selection (#443): glides the field to frame the selected marchers, with a margin, as
 * they're drawn now. With nothing selected it glides to the fit, as clicking the zoom percentage
 * does. Never on its own: only the button, its key and the palette move the view. The Edit field
 * mode holds the view still, so it does nothing there.
 */
export function zoomToSelection(): void {
    if (fieldEditMode.isActive()) return;
    const box = activeFieldEditor()?.selectionBounds() ?? null;
    if (!box) {
        glideToFit();
        return;
    }
    const { width, height, zoom, panX, panY, baseZoom } =
        useFieldViewStore.getState();
    glideTo(
        frameView(
            { width, height, zoom, panX, panY },
            {
                left: box.left - DOT_ROOM,
                top: box.top - DOT_ROOM,
                right: box.right + DOT_ROOM,
                bottom: box.bottom + DOT_ROOM,
            },
            baseZoom * MAX_FRAME_ZOOM,
        ),
    );
}
