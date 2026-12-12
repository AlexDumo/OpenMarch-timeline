import {
    displayedBeat,
    isMarcherDimmed,
    isolatedTimeline,
    useTimelineSelectionStore,
    type TimelineSelectionState,
} from "@/stores/TimelineSelectionStore";
import type { XY } from "../types";
import { useBoxSelectionStore } from "./boxSelectionStore";
import type { PlacedBox } from "./placedBox";
import { placedBoxesAt } from "./placedBoxStore";
import { drawnPlacedBoxes } from "./PlacedBoxesOverlay";
import { shapeLock } from "./shapeLock";

/**
 * Selecting a locked shape whole while a move is isolated (owner, 2026-12-11, ADR 0006 §3
 * "Isolates"). A placed shape with members faded outside the isolated move can't be edited
 * (`shapeLock`), but a click on its outline or on any member, faded ones included, selects it
 * whole, so its greyed-out floating editor and menu entries say why. Faded marchers in no shape
 * stay out of reach, as before. Only such a shape lets faded marchers into the selection, and no
 * edit takes them (`lockedSelectionReason`).
 */

type DimState = Pick<
    TimelineSelectionState,
    "selection" | "storedTimelines" | "isolation"
>;

/** `box`'s members, when it's locked with members faded outside the isolated move; else null */
function fadedLockedMembers(
    box: PlacedBox,
    state: DimState,
): readonly number[] | null {
    const members = box.recipe.members.map((m) => m.marcherId);
    if (!members.some((id) => isMarcherDimmed(state, id))) return null;
    return shapeLock(box, isolatedTimeline(state)) !== null ? members : null;
}

/**
 * The members of the locked shape marcher `marcherId` is in at the displayed beat, or null
 * (`FieldEditorPorts.lockedShapeOf`): only while box selection is on (the View tab's Shapes
 * setting isn't Off, nothing plays, the Shape tool is closed) and a move is isolated. Inside the
 * shape, after a double-click on a member in the move, a press on another member in the move
 * picks that one, as inside any shape; a faded one still selects the shape.
 */
export function lockedShapeOf(
    marcherId: number,
    state: TimelineSelectionState = useTimelineSelectionStore.getState(),
): readonly number[] | null {
    const found = lockedBoxOf(marcherId, state);
    if (!found) return null;
    const { inside } = useBoxSelectionStore.getState();
    if (found.box.recipe.id === inside && !isMarcherDimmed(state, marcherId))
        return null;
    return found.members;
}

/** The locked shape with faded members that `marcherId` is in, shown now, with its members */
function lockedBoxOf(
    marcherId: number,
    state: TimelineSelectionState,
): { box: PlacedBox; members: readonly number[] } | null {
    if (!useBoxSelectionStore.getState().enabled || state.isolation === null)
        return null;
    const box = placedBoxesAt(displayedBeat(state)).find((b) =>
        b.recipe.members.some((m) => m.marcherId === marcherId),
    );
    const members = box ? fadedLockedMembers(box, state) : null;
    return box && members ? { box, members } : null;
}

/** How far `p` is from the segment `a`–`b` */
function toSegment(p: XY, a: XY, b: XY): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t =
        length === 0
            ? 0
            : Math.max(
                  0,
                  Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length),
              );
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** How far `p` is from the line through `points`, closed back to its first point unless `open` */
function toLine(p: XY, points: readonly XY[], open: boolean): number {
    if (points.length === 0) return Infinity;
    if (points.length === 1)
        return Math.hypot(p.x - points[0].x, p.y - points[0].y);
    let best = Infinity;
    const n = open ? points.length - 1 : points.length;
    for (let i = 0; i < n; i++)
        best = Math.min(
            best,
            toSegment(p, points[i], points[(i + 1) % points.length]),
        );
    return best;
}

/**
 * The members of a locked shape whose outline, as the field draws it now, passes within `reach`
 * field units of `point`, or null (`FieldEditorPorts.lockedShapeAt`). Only an outline drawn
 * counts: by the View tab's Shapes setting, or while a member is selected.
 */
export function lockedShapeAt(
    point: XY,
    reach: number,
    state: TimelineSelectionState = useTimelineSelectionStore.getState(),
): readonly number[] | null {
    if (!useBoxSelectionStore.getState().enabled || state.isolation === null)
        return null;
    const near = drawnPlacedBoxes().find(
        (d) =>
            d.outlined &&
            (toLine(point, d.corners, d.open) <= reach ||
                d.rows.some((row) => toLine(point, row, true) <= reach)),
    );
    if (!near) return null;
    const box = placedBoxesAt(displayedBeat(state)).find(
        (b) => b.recipe.id === near.id,
    );
    return box ? fadedLockedMembers(box, state) : null;
}

/**
 * Whether `ids` is exactly the members of a locked shape shown now, faded members included: the
 * one selection that may hold faded marchers (`useDeselectDimmedMarchers` keeps it)
 */
export function isLockedShapeSelection(
    ids: readonly number[],
    state: TimelineSelectionState = useTimelineSelectionStore.getState(),
): boolean {
    if (ids.length === 0) return false;
    const members = lockedBoxOf(ids[0], state)?.members;
    if (!members || members.length !== ids.length) return false;
    const set = new Set(ids);
    return members.every((id) => set.has(id));
}
