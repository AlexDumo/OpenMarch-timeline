import {
    frameMotion,
    type LaneRow,
    type RouteFrame,
    type RouteRow,
    type TimelineSnapshot,
    type TransitionRow,
    type XY,
} from "@openmarch/core";
import { rowBuilder, tr, type TimelineFixture } from "./fixtureTypes";

/**
 * Developer-console samples of frames (R-21, spec Appendix N): moves whose marchers ride a turning
 * form. Each marcher of a move walks its own lane, whose route holds the move's frame, as bean
 * council D1 stores a rider (`{from: A, to: B, points: [], frame}`). Nothing in the app writes
 * frames yet; these show what the resolver does with them.
 */

/** One 8-to-5 step in field units. */
const STEP = 11.25;

/** A 4 x 4 block two steps apart, its front-left corner at `corner` (y points down, to the front). */
const block = (corner: XY): XY[] =>
    Array.from(
        { length: 16 },
        (_, i): XY => [
            corner[0] + 2 * STEP * (i % 4),
            corner[1] - 2 * STEP * Math.floor(i / 4),
        ],
    );

/**
 * "Turning box": 16 marchers in a 4 x 4 block.
 *
 * - Counts 0 to 8: it wheels a quarter turn about its front-left corner, which stays planted.
 * - Counts 8 to 16: it turns half way round about its center while drifting four steps forward.
 * - Counts 16 to 24: it turns a quarter back about its center while stretching to half again its
 *   width.
 */
export function turningBox(): TimelineFixture {
    const row = rowBuilder();
    const homes = block([900, 520]);
    const n = homes.length;
    const center = (pts: readonly XY[]): XY => [
        pts.reduce((s, p) => s + p[0], 0) / pts.length,
        pts.reduce((s, p) => s + p[1], 0) / pts.length,
    ];
    const moves: Array<{
        start: number;
        end: number;
        frame: (from: XY[]) => RouteFrame;
    }> = [
        {
            start: 0,
            end: 8,
            frame: (from) => ({
                at: from[0]!,
                to: from[0]!,
                turn: Math.PI / 2,
            }),
        },
        {
            start: 8,
            end: 16,
            frame: (from) => {
                const c = center(from);
                return { at: c, to: [c[0], c[1] + 4 * STEP], turn: -Math.PI };
            },
        },
        {
            start: 16,
            end: 24,
            frame: (from) => {
                const c = center(from);
                return {
                    at: c,
                    to: c,
                    turn: Math.PI / 2,
                    scale: [1.5, 1],
                    axis: 0,
                };
            },
        },
    ];

    const transitions: Record<number, TransitionRow> = {};
    const routes: Record<number, RouteRow> = {};
    const lanes: Record<number, LaneRow> = {};
    const assignments: TimelineSnapshot["assignments"] = [];
    let from = homes;
    moves.forEach((m, k) => {
        const id = k + 1;
        const frame = m.frame(from);
        const motion = frameMotion(frame);
        // each marcher keeps its place in the form: its spot is its start carried to the end
        const spots = from.map((xy) => motion.push(1, xy));
        transitions[id] = tr(id, m.start, m.end, spots, { slots: n });
        from.forEach((A, i) => {
            const rid = k * n + i + 1;
            routes[rid] = {
                geometry: { v: 1, from: A, to: spots[i]!, points: [], frame },
            };
            lanes[rid] = { transition: id, slot: i, route: rid, offset: null };
            assignments.push(row(i + 1, id, i, m.start, m.end));
        });
        from = spots;
    });

    return {
        name: "Turning box",
        description:
            "frames (R-21): a 4 x 4 block wheels about a planted corner, turns about its center while drifting, then turns back while stretching",
        show: {
            marchers: homes.map((home, i) => ({ id: i + 1, home })),
            transitions,
            assignments,
            routes,
            lanes,
        },
    };
}
