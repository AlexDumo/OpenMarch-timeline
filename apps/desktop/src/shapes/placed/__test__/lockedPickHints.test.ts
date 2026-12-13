import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import FieldPropertiesTemplates from "@/global/classes/FieldProperties.templates";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { useTimelineResolverStore } from "@/timeline/timelineStore";
import type { Resolver } from "@openmarch/core";
import { setShapeField } from "../../field/shapeField";
import { lineShape } from "../../line/lineShape";
import { lineSpots, type LineParams } from "../../line/lineGeometry";
import { useBoxSelectionStore } from "../boxSelectionStore";
import { LiveBoxMode, setActiveLiveBox } from "../liveBoxMode";
import { boxesAt, type PlacedBox, type PlacedRecipe } from "../placedBox";

/**
 * A placed shape selected whole on a move into it shows, faintly, where its marchers start and
 * their walks, so a press on a start picks by hand (09-who-goes-where.md). Locked while a move is
 * isolated (`shapeLock`), it can't be picked on, so those hints aren't drawn either.
 */

const fieldProperties =
    FieldPropertiesTemplates.COLLEGE_FOOTBALL_FIELD_NO_END_ZONES;
const STEP = fieldProperties.pixelsPerStep;
const FROM = { x: 30 * STEP + 1, y: 20 * STEP + 1 };
const TO = { x: FROM.x + 16 * STEP, y: FROM.y };

/** A line of 3 at count 17, marchers 1 to 3 */
function placedLine(): PlacedBox<LineParams> {
    const params: LineParams = {
        points: [
            { x: FROM.x, y: FROM.y, tension: 0 },
            { x: TO.x, y: TO.y, tension: 0 },
        ],
        spacing: { mode: "fit" },
    };
    const recipe: PlacedRecipe = {
        id: 1,
        beat: 17,
        shapeKey: 1,
        kind: lineShape.id,
        kindVersion: lineShape.version,
        params: { ...params, spots: 3 },
        orderMode: "nearest",
        reverse: false,
        members: lineSpots(params, 3).map((s, slot) => ({
            marcherId: slot + 1,
            slot,
            x: s.x,
            y: s.y,
        })),
    };
    const at = new Map(recipe.members.map((m) => [m.marcherId, m]));
    return boxesAt({
        recipes: [recipe],
        beat: 17,
        positionOf: (id) => at.get(id),
    })[0] as PlacedBox<LineParams>;
}

/** Every marcher stands 8 steps behind the line at the move's start */
const resolver = {
    marcherIds: () => [1, 2, 3],
    positionAt: (id: number) => [FROM.x + 8 * STEP * (id - 1), FROM.y + 80],
} as unknown as Resolver;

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

beforeEach(() => {
    setShapeField({
        fieldProperties: () => fieldProperties,
        zoom: () => 1,
        marchers: () => [],
        drawn: () => new Map(),
    });
    useTimelineResolverStore.setState({ resolver });
    useBoxSelectionStore.setState({ inside: null });
});

afterEach(() => {
    setActiveLiveBox(null);
    setShapeField(null);
    useTimelineResolverStore.setState({ resolver: null });
    useTimelineSelectionStore.setState({
        isolation: null,
        storedTimelines: [],
    });
});

describe("the faint pick hints on a selected placed shape", () => {
    it("are drawn when every member arrives in the isolated move", () => {
        isolate([1, 2, 3]);
        const mode = new LiveBoxMode(placedLine(), new QueryClient());
        setActiveLiveBox(mode);
        const drawing = mode.drawing() as { rings?: unknown[]; walks?: [] };
        expect(drawing.rings).toHaveLength(3);
        expect(drawing.walks).toHaveLength(3);
    });

    it("aren't drawn while the shape is locked: a member arrives outside the isolated move", () => {
        isolate([1]);
        const mode = new LiveBoxMode(placedLine(), new QueryClient());
        setActiveLiveBox(mode);
        const drawing = mode.drawing() as { rings?: unknown[]; walks?: [] };
        expect(drawing.rings ?? []).toHaveLength(0);
        expect(drawing.walks ?? []).toHaveLength(0);
    });
});
