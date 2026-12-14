// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    exactPointAt,
    frameMotion,
    validateRouteFrame,
    type RouteFrame,
    type XY as FieldXY,
} from "@openmarch/core";
import { boxTool } from "../../box/boxTool";
import { filesBox } from "../../box/boxGeometry";
import { circleTool } from "../../circle/circleTool";
import { outlineCircle } from "../../circle/circleGeometry";
import { arcTool } from "../../arc/arcTool";
import { withBend, withEnds, withStretch } from "../../arc/arcGeometry";
import type { LineParams } from "../../line/lineGeometry";
import { withMode } from "../../distribute/modes";
import { DEFAULT_PIVOT } from "../../frame/frame";
import { flipShape, turnShape } from "../../frame/gestures";
import { withDrawnTurn } from "../../frame/drawnTurn";
import { loopSpot, loopSpots, loopWalkPath } from "../../geometry/loopWalk";
import type { AnyToolKind, ToolEnv } from "../../tool/toolKind";
import { placedOf } from "../placedBox";
import type { TurnMark } from "../turnPairs";
import { carryPath, walkFrameBetween } from "../walkFrame";

/**
 * The bean (#1174, bean council P8), the pure half: the frame a walk round a shape rides from the
 * shape where it starts to the designer's mark where it ends, and a walk's stretch carried into a
 * later pose (a part of a walk cut in two).
 */

const STEP = 10;
const env: ToolEnv = {
    stepPx: STEP,
    snap: false,
    pull: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};
const N = 12;
const QUARTER = Math.PI / 2;
const CENTER = { x: 400, y: 300 };

let nextId = 1;
/** A mark of shape 1 with `params` (stored with its spot count), every member on its slot */
const mark = (
    params: unknown,
    kind: AnyToolKind = circleTool,
    n = N,
): TurnMark => ({
    id: nextId++,
    beat: 8,
    shapeKey: 1,
    kind: kind.shape.id,
    kindVersion: kind.shape.version,
    params: { ...(params as object), spots: n },
    members: Array.from({ length: n }, (_, i) => ({
        marcherId: i + 1,
        slot: i,
    })),
});

/** The spots of `m`'s loop, in slot order */
function spotsOf(m: TurnMark): FieldXY[] {
    const placed = placedOf(m)!;
    const loop = placed.kind.loop!(placed.params, placed.spots)!;
    return Array.from({ length: loopSpots(loop) }, (_, slot) => {
        const p = loopSpot(loop, slot)!;
        return [p.x, p.y];
    });
}

/** The frame from `a` to `b`, which must be one a route can hold */
function frameOf(a: TurnMark, b: TurnMark): RouteFrame {
    const carried = walkFrameBetween(a, b);
    expect("frame" in carried && carried.frame).toBeTruthy();
    const frame = (carried as { frame: RouteFrame }).frame;
    expect(validateRouteFrame(frame).ok).toBe(true);
    return frame;
}

/** The farthest `frame` carries a spot of `a` from the same slot's spot of `b` */
function worstLanding(frame: RouteFrame, a: TurnMark, b: TurnMark): number {
    const motion = frameMotion(frame);
    const to = spotsOf(b);
    return Math.max(
        ...spotsOf(a).map((p, i) => {
            const [x, y] = motion.push(1, p);
            return Math.hypot(x - to[i]![0], y - to[i]![1]);
        }),
    );
}

const circle = outlineCircle(CENTER, 24, 0);

describe("the frame a walk rides to the designer's mark where it ends", () => {
    it("a circle turned a quarter about its center: the quarter, the center staying put, every spot landing exactly", () => {
        const start = mark(circle);
        const end = mark(
            withDrawnTurn(outlineCircle(CENTER, 24, QUARTER), QUARTER),
        );
        const frame = frameOf(start, end);
        expect(frame.turn).toBeCloseTo(QUARTER, 9);
        expect(frame.at).toEqual(frame.to);
        expect(frame.at[0]).toBeCloseTo(CENTER.x, 9);
        expect(frame.at[1]).toBeCloseTo(CENTER.y, 9);
        expect(frame.scale).toBeUndefined();
        expect(worstLanding(frame, start, end)).toBeLessThan(1e-9);
    });

    it("turned three quarters as drawn: the long way round, as the turning shapes do", () => {
        const end = mark(
            withDrawnTurn(outlineCircle(CENTER, 24, -QUARTER), 3 * QUARTER),
        );
        const frame = frameOf(mark(circle), end);
        expect(frame.turn).toBeCloseTo(3 * QUARTER, 9);
        expect(worstLanding(frame, mark(circle), end)).toBeLessThan(1e-9);
    });

    it("with no turn as drawn, the shortest way", () => {
        const end = mark(outlineCircle(CENTER, 24, -QUARTER));
        expect(frameOf(mark(circle), end).turn).toBeCloseTo(-QUARTER, 9);
    });

    it("a circle moved and made bigger: a drift and an even scale, no turn", () => {
        const start = mark(circle);
        const end = mark(outlineCircle({ x: 430, y: 280 }, 36, 0));
        const frame = frameOf(start, end);
        expect(frame.turn).toBe(0);
        expect(frame.scale![0]).toBeCloseTo(1.5, 9);
        expect(frame.scale![1]).toBeCloseTo(1.5, 9);
        expect(frame.to[0] - frame.at[0]).toBeCloseTo(30, 9);
        expect(frame.to[1] - frame.at[1]).toBeCloseTo(-20, 9);
        expect(worstLanding(frame, start, end)).toBeLessThan(1e-9);
    });

    it("a box in Outline turned a quarter and moved: every corner and side spot lands exactly", () => {
        const box = withMode(
            boxTool,
            filesBox(4, 2 * STEP, 2 * STEP, { x: 100, y: 100 }, 0),
            N,
            "outline",
            env,
        );
        const start = mark(box, boxTool);
        const turned = turnShape(boxTool, box, N, QUARTER, DEFAULT_PIVOT, env);
        const moved = {
            ...(turned as object),
            center: { x: 140, y: 90 },
        };
        const end = mark(withDrawnTurn(moved, QUARTER), boxTool);
        const frame = frameOf(start, end);
        expect(frame.turn).toBeCloseTo(QUARTER, 9);
        expect(worstLanding(frame, start, end)).toBeLessThan(1e-9);
    });

    it("a closed round arc stretched into an oval: a stretch along an axis, each spot landing near its own", () => {
        const round = withEnds(
            withBend(
                {
                    points: [
                        { x: 0, y: 0, tension: 0 },
                        { x: 40 * STEP, y: 0, tension: 0 },
                    ],
                    spacing: { mode: "fit" },
                } satisfies LineParams,
                200,
            ),
            "circle",
        );
        const oval = withStretch(round, 1.6);
        const start = mark(round, arcTool);
        const end = mark(oval, arcTool);
        const frame = frameOf(start, end);
        expect(frame.scale).toBeDefined();
        expect(Math.abs(frame.scale![0] - frame.scale![1])).toBeGreaterThan(
            0.3,
        );
        expect(frame.axis).toBeDefined();
        // An oval's spots are even round it, not round the circle stretched, so they land near:
        // within a fifth of the gap between two (the walk's last leg ends on them exactly, as
        // the upkeep pulls each end spot into the pose the walk is worked out in)
        const [s0, s1] = spotsOf(end);
        const gap = Math.hypot(s1![0] - s0![0], s1![1] - s0![1]);
        expect(worstLanding(frame, start, end)).toBeLessThan(gap / 5);
    });

    it("no change of pose is no frame", () => {
        expect(walkFrameBetween(mark(circle), mark(circle))).toEqual({
            frame: null,
        });
    });

    it("an end mark listing two members on one spot is still the same pose", () => {
        // The walk's own end mark keeps a member who left the shape where the walk starts on its
        // spot, and a walker lands there too: one more member than spots
        const end = mark(circle);
        const crowded: TurnMark = {
            ...end,
            members: [...end.members, { marcherId: N + 1, slot: 3 }],
        };
        expect(walkFrameBetween(mark(circle), crowded)).toEqual({
            frame: null,
        });
    });

    it("another kind, a flip or another layout is another form", () => {
        const box = filesBox(4, 2 * STEP, 2 * STEP, CENTER, 0);
        expect(walkFrameBetween(mark(circle), mark(box, boxTool))).toEqual({
            anotherForm: true,
        });
        const flipped = flipShape(
            circleTool,
            circle,
            N,
            "x",
            DEFAULT_PIVOT,
            env,
        );
        expect(walkFrameBetween(mark(circle), mark(flipped))).toEqual({
            anotherForm: true,
        });
        const outline = withMode(boxTool, box, N, "outline", env);
        const wider = withMode(
            boxTool,
            filesBox(6, 2 * STEP, 2 * STEP, CENTER, 0),
            N,
            "outline",
            env,
        );
        expect(
            walkFrameBetween(mark(outline, boxTool), mark(wider, boxTool)),
        ).toEqual({ anotherForm: true });
    });
});

describe("a walk's stretch carried into a later pose", () => {
    const start = mark(circle);
    const placed = placedOf(start)!;
    const loop = placed.kind.loop!(placed.params, placed.spots)!;
    const ticks = 96;
    const path = loopWalkPath(loop, 0, 3, ticks)!;

    /** The farthest the carried path is from the static one pushed, over its ticks */
    function worstCarry(frame: RouteFrame, share: number): number {
        const carried = carryPath(path, frame, share);
        const motion = frameMotion(frame);
        let worst = 0;
        for (let tick = 0; tick <= ticks; tick++) {
            const [x, y] = motion.push(share, exactPointAt(path, tick));
            const [cx, cy] = exactPointAt(carried, tick);
            worst = Math.max(worst, Math.hypot(x - cx, y - cy));
        }
        return worst;
    }

    it("turned, moved and scaled evenly: exactly, the arcs kept as arcs", () => {
        const frame: RouteFrame = {
            at: [CENTER.x, CENTER.y],
            to: [CENTER.x + 30, CENTER.y - 20],
            turn: QUARTER,
            scale: [1.5, 1.5],
        };
        const carried = carryPath(path, frame, 0.4);
        expect(carried.shapes.map((s) => s.kind)).toEqual(
            path.shapes.map((s) => s.kind),
        );
        expect(carried.keys).toEqual(path.keys);
        expect(worstCarry(frame, 0.4)).toBeLessThan(1e-9);
    });

    it("stretched along an axis: followed by points at most 2 apart, within a hundredth of a unit at every tick", () => {
        const frame: RouteFrame = {
            at: [CENTER.x, CENTER.y],
            to: [CENTER.x, CENTER.y],
            turn: QUARTER,
            scale: [1.6, 0.8],
            axis: 0.3,
        };
        expect(worstCarry(frame, 0.5)).toBeLessThan(0.01);
    });

    it("at the walk's start, the path itself", () => {
        const frame: RouteFrame = { at: [0, 0], to: [10, 0], turn: 1 };
        expect(carryPath(path, frame, 0)).toBe(path);
    });
});
