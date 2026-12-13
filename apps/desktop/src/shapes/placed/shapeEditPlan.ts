import {
    displayedBeat,
    useTimelineSelectionStore,
    type TimelineSelectionState,
} from "@/stores/TimelineSelectionStore";
import { isBasicMode } from "@/stores/EditorModeStore";
import {
    planCanvasEdit,
    type CanvasEditPlan,
} from "@/timeline/timelineCoordinateWrites";
import { sameCount } from "./recipeCount";

/**
 * Where an edit of a placed shape standing at count `count` writes (ADR 0006 §3, "Edits"). In
 * Expert, an edit made at the shape's own count is a drag at that count of every member, whichever
 * move holds its arrival: the **count target** (`{ kind: "count" }`, the Expert form of Basic's
 * point target). A member whose row ends at the count is edited in that row, a Held one walks out of
 * its hold (#1460: the rest of the hold continues from the new spot), and a Not defined one gets its move in
 * the selected window, or the page's window when none is selected.
 *
 * Everything else keeps `plan`, the canvas edit (`planCanvasEdit`): Basic's point target, an
 * isolated move's end, the starting spots (count 0), and an edit at a later count the shape is
 * only carried onto, which saves a new mark there (`commitBox`'s `carriedOnto`).
 */
export function shapeEditPlan(
    count: number,
    plan: CanvasEditPlan = planCanvasEdit(),
    state: Pick<
        TimelineSelectionState,
        "selection" | "isolation" | "pageBoxes" | "windowTimelineId"
    > = useTimelineSelectionStore.getState(),
    basic: boolean = isBasicMode(),
    /** The count the edit is made at: the displayed beat */
    beat: number = displayedBeat(useTimelineSelectionStore.getState()),
): CanvasEditPlan {
    if (basic || state.isolation || count <= 0) return plan;
    const { selection } = state;
    if (selection.kind === "range") {
        if (!plan.ok || plan.target.kind !== "range") return plan;
        if (!sameCount(plan.target.end, count)) return plan;
        const { start, timelineId } = plan.target;
        return countPlan(count, start, timelineId);
    }
    if (selection.kind !== "none" || !sameCount(beat, count)) return plan;
    // No window selected: the page's window, from the flag before the count
    const box = state.pageBoxes.find((b) => b.start < count && count <= b.end);
    return box ? countPlan(count, box.start) : plan;
}

const countPlan = (
    beat: number,
    start: number,
    timelineId?: number,
): CanvasEditPlan => ({
    ok: true,
    target: {
        kind: "count",
        beat,
        window: { start, ...(timelineId === undefined ? {} : { timelineId }) },
    },
    beat,
});
