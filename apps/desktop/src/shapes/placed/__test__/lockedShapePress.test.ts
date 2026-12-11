import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import type { PlacedBox } from "../placedBox";
import type { PlacedBoxDrawing } from "../PlacedBoxesOverlay";
import { useBoxSelectionStore } from "../boxSelectionStore";

/**
 * Selecting a locked shape whole while a move is isolated (owner, 2026-12-11, ADR 0006 §3
 * "Isolates"): a press on any member, faded ones included, or on its outline selects it; faded
 * marchers in no shape stay out of reach.
 */

const shown = vi.hoisted(() => ({
    boxes: [] as PlacedBox[],
    drawn: [] as PlacedBoxDrawing[],
}));
vi.mock("../placedBoxStore", () => ({
    placedBoxesAt: () => shown.boxes,
}));
vi.mock("../PlacedBoxesOverlay", () => ({
    drawnPlacedBoxes: () => shown.drawn,
}));

const { lockedShapeOf, lockedShapeAt, isLockedShapeSelection } =
    await import("../lockedShapePress");

/** A shape at count `beat` over `members` */
const shape = (id: number, beat: number, members: number[]) =>
    ({
        recipe: {
            id,
            beat,
            members: members.map((marcherId, slot) => ({
                marcherId,
                slot,
                x: 100 * slot,
                y: 0,
            })),
        },
    }) as unknown as PlacedBox;

/** Shape 1 at count 17 over marchers 1 to 3; shape 2 over 5 and 6, all in the move but at 13 */
const LOCKED = shape(1, 17, [1, 2, 3]);
const REACHABLE = shape(2, 13, [5, 6]);

/** Isolating move 7 over `[9, 17)` with marchers 1, 5 and 6 in it: 2, 3 and 4 are faded */
const isolate = () =>
    useTimelineSelectionStore.setState({
        isolation: {
            timelineId: 7,
            start: 9,
            end: 17,
            restore: { startBeat: 9, playheadBeat: 17 },
        },
        storedTimelines: [
            { id: 7, start: 9, end: 17, marcherIds: new Set([1, 5, 6]) },
        ],
    });

beforeEach(() => {
    shown.boxes = [LOCKED, REACHABLE];
    shown.drawn = [];
    useBoxSelectionStore.setState({ enabled: true, inside: null });
    isolate();
});
afterEach(() => {
    useBoxSelectionStore.setState({ enabled: false, inside: null });
    useTimelineSelectionStore.setState({
        isolation: null,
        storedTimelines: [],
    });
});

describe("lockedShapeOf", () => {
    it("gives the whole locked shape for any member, faded or in the move", () => {
        expect(lockedShapeOf(2)).toEqual([1, 2, 3]);
        expect(lockedShapeOf(1)).toEqual([1, 2, 3]);
    });

    it("gives nothing for a faded marcher in no shape", () => {
        expect(lockedShapeOf(4)).toBeNull();
    });

    it("gives nothing for a locked shape with no member faded: its members are pressed as before", () => {
        expect(lockedShapeOf(5)).toBeNull();
    });

    it("gives nothing outside isolation, with the Shapes setting Off, while playing or with the Shape tool open", () => {
        useBoxSelectionStore.setState({ enabled: false });
        expect(lockedShapeOf(2)).toBeNull();
        useBoxSelectionStore.setState({ enabled: true });
        useTimelineSelectionStore.setState({ isolation: null });
        expect(lockedShapeOf(2)).toBeNull();
    });

    it("inside the shape, leaves a member in the move to be picked alone, and still gives it for a faded one", () => {
        useBoxSelectionStore.setState({ inside: 1 });
        expect(lockedShapeOf(1)).toBeNull();
        expect(lockedShapeOf(3)).toEqual([1, 2, 3]);
    });
});

describe("lockedShapeAt", () => {
    const outline = (id: number, outlined: boolean): PlacedBoxDrawing => ({
        id,
        rect: { left: 0, top: 0, right: 200, bottom: 0 },
        corners: [
            { x: 0, y: 0 },
            { x: 200, y: 0 },
        ],
        open: true,
        rows: [],
        label: "",
        outlined,
        openSpots: [],
    });

    it("gives the locked shape whose drawn outline passes within reach", () => {
        shown.drawn = [outline(1, true)];
        expect(lockedShapeAt({ x: 150, y: 3 }, 4)).toEqual([1, 2, 3]);
        expect(lockedShapeAt({ x: 150, y: 9 }, 4)).toBeNull();
        expect(lockedShapeAt({ x: 260, y: 0 }, 4)).toBeNull();
    });

    it("gives nothing for an outline not drawn, or a shape with no member faded", () => {
        shown.drawn = [outline(1, false)];
        expect(lockedShapeAt({ x: 150, y: 0 }, 4)).toBeNull();
        shown.drawn = [outline(2, true)];
        expect(lockedShapeAt({ x: 150, y: 0 }, 4)).toBeNull();
    });
});

describe("isLockedShapeSelection", () => {
    it("is exactly a locked shape's members, faded ones included, inside it or not", () => {
        expect(isLockedShapeSelection([3, 1, 2])).toBe(true);
        useBoxSelectionStore.setState({ inside: 1 });
        expect(isLockedShapeSelection([1, 2, 3])).toBe(true);
        expect(isLockedShapeSelection([1, 2])).toBe(false);
        expect(isLockedShapeSelection([1, 2, 3, 4])).toBe(false);
        expect(isLockedShapeSelection([4])).toBe(false);
        expect(isLockedShapeSelection([])).toBe(false);
    });
});
