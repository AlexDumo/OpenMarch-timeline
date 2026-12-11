import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { actionDisabledReason, isActionEnabled } from "@/shortcuts/registry";
import { NUDGE_ACTION_IDS } from "@/shortcuts/definitions";
import { lineTool } from "../../line/lineTool";
import type { PlacedBox } from "../placedBox";
import { useBoxSelectionStore } from "../boxSelectionStore";
import { PlacedBoxKeys } from "../PlacedBoxKeys";
import { shapeSplitRefusal } from "../splitShape";
import { isolatedShapeReason, shapeLock, shapeLockReason } from "../shapeLock";

/**
 * While one move is isolated, a placed shape can be edited or ungrouped only when every member
 * arrives in that move (ADR 0006 §3, "Isolates"). Otherwise its edits are greyed out and say why:
 * the nudges, Ungroup and Split, with the words Remove from shape uses.
 */

const REASON =
    "This shape has marchers in other moves. Edit it outside isolation.";

/** A line at count 17 over marchers 1 and 2 */
const box = {
    recipe: {
        id: 5,
        beat: 17,
        shapeKey: 5,
        kind: "line",
        kindVersion: 1,
        params: {},
        orderMode: "keep",
        reverse: false,
        members: [
            { marcherId: 1, slot: 0, x: 0, y: 0 },
            { marcherId: 2, slot: 1, x: 10, y: 0 },
        ],
    },
    kind: lineTool,
    params: {
        points: [
            { x: 0, y: 0, tension: 0 },
            { x: 10, y: 0, tension: 0 },
        ],
        spacing: { mode: "fit" },
    },
    spots: 2,
    endBeat: 17,
    open: [],
} as unknown as PlacedBox;

/** Isolating move 7 over `[9, 17)`, with `members` in it */
const isolate = (members: number[]) =>
    useTimelineSelectionStore.setState({
        isolation: {
            timelineId: 7,
            start: 9,
            end: 17,
            restore: { startBeat: 9, playheadBeat: 17 },
        },
        storedTimelines: [
            { id: 7, start: 9, end: 17, marcherIds: new Set(members) },
        ],
    });

beforeEach(() =>
    useTimelineSelectionStore.setState({
        isolation: null,
        storedTimelines: [],
    }),
);
afterEach(() => {
    cleanup();
    useBoxSelectionStore.setState({ selected: null });
    useTimelineSelectionStore.setState({ isolation: null });
});

describe("a placed shape locked while a move is isolated", () => {
    it("is locked when a member arrives outside the isolated move, and says why", () => {
        expect(shapeLock(box, null)).toBe(null);
        expect(shapeLock(box, { end: 17, marcherIds: new Set([1]) })).toBe(
            "isolated",
        );
        expect(shapeLock(box, { end: 17, marcherIds: new Set([1, 2]) })).toBe(
            null,
        );
        // A shape at another count than the isolated move's end
        expect(shapeLock(box, { end: 25, marcherIds: new Set([1, 2]) })).toBe(
            "isolated",
        );
        expect(isolatedShapeReason()).toBe(REASON);
        isolate([1]);
        expect(shapeLockReason(box)).toBe(REASON);
        isolate([1, 2]);
        expect(shapeLockReason(box)).toBeUndefined();
    });

    it("greys out Ungroup, the nudges and Split with the reason, and gives them back in the move", () => {
        isolate([1]);
        useBoxSelectionStore.setState({ selected: box });
        const { rerender } = render(
            <QueryClientProvider client={new QueryClient()}>
                <PlacedBoxKeys />
            </QueryClientProvider>,
        );
        expect(isActionEnabled("shapeUngroup")).toBe(false);
        expect(actionDisabledReason("shapeUngroup")).toBe(REASON);
        const nudge = NUDGE_ACTION_IDS[0]!;
        expect(isActionEnabled(nudge)).toBe(false);
        expect(actionDisabledReason(nudge)).toBe(REASON);
        expect(shapeSplitRefusal(box)).toBe(REASON);
        expect(actionDisabledReason("shapeSplit")).toBe(REASON);

        isolate([1, 2]);
        rerender(
            <QueryClientProvider client={new QueryClient()}>
                <PlacedBoxKeys />
            </QueryClientProvider>,
        );
        expect(isActionEnabled("shapeUngroup")).toBe(true);
        expect(isActionEnabled(nudge)).toBe(true);
        expect(shapeSplitRefusal(box)).not.toBe(REASON);
    });
});
