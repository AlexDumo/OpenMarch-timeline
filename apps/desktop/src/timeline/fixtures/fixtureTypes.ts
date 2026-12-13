import type {
    AssignmentRow,
    TimelineSnapshot,
    TransitionRow,
    XY,
} from "@openmarch/core";
import { sampleStoredShape } from "@om-electron/database/storedShapesToSpots";

/**
 * A show to load into a file for development and tests (docs/timeline/phases/05-rendering.md
 * P5.7). Generators build these as plain data; `loadTimelineFixture` writes one through the
 * timeline db-functions. Every id is local to the fixture: the loader maps it to the id the
 * database gives the row.
 */
export interface TimelineFixture {
    /** Short name, such as "G6" or "QA-SC-11 (seed 1)" */
    name: string;
    /** What the fixture shows, for the dev console */
    description: string;
    /** Marchers, transitions and assignments, in the core model's shape */
    show: TimelineSnapshot;
    /**
     * The timelines (tracks) and which one holds each transition. Without it, the loader makes one
     * timeline that spans every transition.
     */
    timelines?: FixtureTimeline[];
}

export interface FixtureTimeline {
    id: number;
    name: string;
    start: number;
    end: number;
    /** Ids of the transitions on this timeline */
    transitions: number[];
}

// ---------------------------------------------------------------------------
// Builders, in the shape of the core golden tests (packages/core/src/timeline/__test__/fixtures.ts)
// ---------------------------------------------------------------------------

/**
 * A shape a fixture samples its spots from: stored shapes are gone (ADR 0012 §8.8), so a fixture
 * keeps the shape it was written with and stores the spots it gives each slot (`spots`), as the
 * migration does with a file's shapes.
 */
export interface FixtureShape {
    kind: "line" | "freehand" | "box" | "circle" | "block";
    geometry: Record<string, unknown>;
}

/** The spots `shape` gives `n` slots, as the resolver sampled stored shapes (R-13). */
export const spots = (shape: FixtureShape, n: number): XY[] =>
    sampleStoredShape(shape, n).map(([x, y]): XY => [x, y]);

/** `P(x, y)`: the spot of a one-slot move to (x, y). */
export const P = (x: number, y: number): XY[] => [[x, y]];

/** A line or freehand shape through `points`. */
export const line = (
    points: XY[],
    kind: "line" | "freehand" = "line",
): FixtureShape => ({ kind, geometry: { points } });

/** A transition; one slot, direct, `inherit` order and no params unless `extra` says otherwise. */
export const tr = (
    id: number,
    start: number,
    end: number,
    points: XY[] | null,
    extra: Partial<TransitionRow> = {},
): TransitionRow => ({
    id,
    start,
    end,
    ...(points ? { points } : {}),
    slots: 1,
    style: "direct",
    order: "inherit",
    params: null,
    ...extra,
});

/** Builds assignment rows with ids counting up from 1 per fixture. */
export const rowBuilder = () => {
    let id = 1;
    return (
        marcher: number,
        transition: number,
        slot: number,
        start: number,
        end: number,
        layer = 0,
    ): AssignmentRow => ({
        id: id++,
        marcher,
        transition,
        slot,
        start,
        end,
        layer,
    });
};
