import tolgee from "@/global/singletons/Tolgee";
import {
    isolatedTimeline,
    useTimelineSelectionStore,
    type TimelineSelectionState,
} from "@/stores/TimelineSelectionStore";
import { shapeInIsolatedMove, type IsolatedMove } from "./isolatedShape";
import type { PlacedBox } from "./placedBox";

/**
 * Why placed shape `box` can't be edited or ungrouped now, or null when it can (ADR 0006 §3,
 * "Isolates"): while one move is isolated, only a shape whose every member arrives in that move
 * (`shapeInIsolatedMove`). Isolation promises edits stay in one move.
 */
export function shapeLock(
    box: PlacedBox,
    isolated: IsolatedMove | null = isolatedTimeline(
        useTimelineSelectionStore.getState(),
    ),
): "isolated" | null {
    return isolated && !shapeInIsolatedMove(box, isolated) ? "isolated" : null;
}

/**
 * What a locked shape says: its handles, its floating editor, its menu items and a refused key
 * (owner's rule of 2026-11-16: no dead clicks, no refusal by toast alone). Remove from shape says
 * the same.
 */
export const isolatedShapeReason = (): string =>
    tolgee.t(
        "shapes.placed.removeFromShape.isolated",
        "This shape has marchers in other moves. Edit it outside isolation.",
    );

/** {@link shapeLock}'s reason as the user reads it, or undefined when `box` can be edited */
export const shapeLockReason = (
    box: PlacedBox | null,
    isolated?: IsolatedMove | null,
): string | undefined =>
    box && shapeLock(box, isolated) !== null
        ? isolatedShapeReason()
        : undefined;

/** The isolated move as the selection store has it, for a hook to follow */
export const isolatedMoveOf = (
    s: Pick<TimelineSelectionState, "isolation" | "storedTimelines">,
): IsolatedMove | null => isolatedTimeline(s);

/** The reason the selected placed shape `box` is locked now, following isolation */
export function useShapeLockReason(box: PlacedBox | null): string | undefined {
    const isolated = useTimelineSelectionStore(isolatedMoveOf);
    return shapeLockReason(box, isolated);
}
