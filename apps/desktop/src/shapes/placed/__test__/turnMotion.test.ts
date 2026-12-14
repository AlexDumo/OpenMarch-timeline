// @vitest-environment node
import { describe, expect, it } from "vitest";
import { exactPointAt, frameMotion, type SpanInfo } from "@openmarch/core";
import { circleLoop, type KindLoop } from "../../geometry/loop";
import { loopSpot, loopWalkPath } from "../../geometry/loopWalk";
import { boxTool } from "../../box/boxTool";
import { filesBox, type BoxParams } from "../../box/boxGeometry";
import { circleTool } from "../../circle/circleTool";
import { outlineCircle } from "../../circle/circleGeometry";
import { DEFAULT_PIVOT } from "../../frame/frame";
import { turnShape } from "../../frame/gestures";
import { withPivot } from "../../frame/pivot";
import { withDrawnTurn } from "../../frame/drawnTurn";
import type { ToolEnv } from "../../tool/toolKind";
import type { ShapeContext, XY } from "../../types";
import { turnFrameBetween, type TurnMark } from "../turnPairs";
import {
    lerpParams,
    loopLegLines,
    loopWalkVia,
    moveRun,
    riderAt,
    riderLine,
    runProgress,
    shapeBetween,
    spotsBetween,
} from "../turnMotion";

/**
 * Seeing a turning shape (#355, bean council P9), the pure half: the shape part way through a turn
 * is where its riders are, and a rider's walk is the resolver's (R-21).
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
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };
const N = 8;
const QUARTER = Math.PI / 2;
const EXACT = 1e-9;

const box = filesBox(4, 2 * STEP, 2 * STEP, { x: 100, y: 100 }, 0);

let nextId = 1;
const members = Array.from({ length: N }, (_, i) => ({
    marcherId: i + 1,
    slot: i,
}));
/** A mark of shape 1 at `beat` with `params` (stored with its spot count) */
const mark = (
    beat: number,
    params: unknown,
    kind = boxTool.shape,
): TurnMark => ({
    id: nextId++,
    beat,
    shapeKey: 1,
    kind: kind.id,
    kindVersion: kind.version,
    params: { ...(params as object), spots: N },
    members,
});

const spotsOf = (kind: typeof boxTool | typeof circleTool, params: unknown) =>
    kind.shape
        .generate(params as never, N, ctx)
        .map((s) => ({ x: s.x, y: s.y }));

/** Where the resolver's lane walk puts a rider from `A` to `B` in `a`→`b`'s turn at `p` (geom.ts) */
function resolverRider(a: TurnMark, b: TurnMark, A: XY, B: XY, p: number): XY {
    const motion = frameMotion(turnFrameBetween(a, b)!);
    const pulled = motion.pull([B.x, B.y]);
    const [x, y] = motion.push(p, [
        A.x + (pulled[0] - A.x) * p,
        A.y + (pulled[1] - A.y) * p,
    ]);
    return { x, y };
}

function expectNear(
    got: readonly XY[],
    want: readonly XY[],
    tolerance = EXACT,
) {
    expect(got).toHaveLength(want.length);
    got.forEach((p, i) => {
        expect(Math.abs(p.x - want[i]!.x)).toBeLessThan(tolerance);
        expect(Math.abs(p.y - want[i]!.y)).toBeLessThan(tolerance);
    });
}

/** The shape between `a` and `b` stands where every rider of the move stands, at every progress */
function expectOnRiders(
    a: TurnMark,
    b: TurnMark,
    kind: typeof boxTool | typeof circleTool = boxTool,
) {
    const from = spotsOf(kind, a.params as object as never);
    const to = spotsOf(kind, b.params as object as never);
    for (const p of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
        const between = shapeBetween(a, b, p)!;
        expect(between).not.toBeNull();
        expectNear(
            spotsBetween(between, ctx),
            from.map((A, i) => resolverRider(a, b, A, to[i]!, p)),
        );
    }
}

const turned = (p: unknown, rotation: number, pivot = DEFAULT_PIVOT) =>
    turnShape(boxTool, p, N, rotation, pivot, env);

describe("the shape part way through a turn", () => {
    it("is the start shape turned about the pivot, as far as the move has gone", () => {
        const a = mark(8, box);
        const b = mark(16, turned(box, QUARTER));
        expectOnRiders(a, b);
        // Halfway, an eighth of a turn about the center
        const half = spotsBetween(shapeBetween(a, b, 0.5)!, ctx);
        const c = Math.cos(QUARTER / 2);
        const s = Math.sin(QUARTER / 2);
        expectNear(
            half,
            spotsOf(boxTool, box).map(({ x, y }) => ({
                x: 100 + c * (x - 100) - s * (y - 100),
                y: 100 + s * (x - 100) + c * (y - 100),
            })),
        );
        // Its ends are the marks' shapes
        expectNear(
            spotsBetween(shapeBetween(a, b, 1)!, ctx),
            spotsOf(boxTool, b.params),
        );
    });

    it("about a corner, moved across the field, and more than a whole turn round", () => {
        const corner = withPivot(box, "nw");
        const gate = turned(corner, QUARTER, "nw") as BoxParams;
        expectOnRiders(mark(8, corner), mark(16, gate));
        const moved = { ...gate, center: { x: 160, y: 70 } } as BoxParams;
        expectOnRiders(mark(8, corner), mark(16, moved));
        const spun = withDrawnTurn(turned(box, QUARTER), 2 * Math.PI + QUARTER);
        expectOnRiders(mark(8, box), mark(16, spun));
    });

    it("grows toward the end mark as it turns, as its riders do", () => {
        const wider = filesBox(4, 3 * STEP, 2.5 * STEP, { x: 120, y: 90 }, 0);
        const b = mark(16, turned(wider, QUARTER));
        expect(turnFrameBetween(mark(8, box), b)).not.toBeNull();
        expectOnRiders(mark(8, box), b);
    });

    it("a circle turned and grown", () => {
        const circle = outlineCircle({ x: 50, y: 60 }, 2 * STEP, 0);
        const bigger = outlineCircle({ x: 70, y: 40 }, 3 * STEP, 1);
        const a = mark(8, circle, circleTool.shape);
        const b = mark(16, bigger, circleTool.shape);
        expect(turnFrameBetween(a, b)).not.toBeNull();
        expectOnRiders(a, b, circleTool);
    });

    it("is null when the pair doesn't turn", () => {
        expect(shapeBetween(mark(8, box), mark(16, box), 0.5)).toBeNull();
    });
});

describe("blending params", () => {
    it("blends numbers, keeps the rest, and the pivot and turn as drawn are the start's", () => {
        expect(
            lerpParams(
                { a: 0, b: [1, { c: 10 }], d: "x", pivot: "nw", drawnTurn: 1 },
                { a: 10, b: [3, { c: 20 }], d: "x", pivot: "c" },
                0.25,
            ),
        ).toEqual({
            a: 2.5,
            b: [1.5, { c: 12.5 }],
            d: "x",
            pivot: "nw",
            drawnTurn: 1,
        });
    });

    it("can't blend another layout: a key, a list's length or a word", () => {
        expect(lerpParams({ a: 1 }, { b: 1 }, 0.5)).toBeNull();
        expect(lerpParams({ a: [1, 2] }, { a: [1] }, 0.5)).toBeNull();
        expect(lerpParams({ a: "x" }, { a: "y" }, 0.5)).toBeNull();
    });
});

describe("a rider's walk", () => {
    const a = mark(8, box);
    const b = mark(16, turned(box, QUARTER));
    const motion = frameMotion(turnFrameBetween(a, b)!);
    const A = { x: 70, y: 70 };
    const B = { x: 130, y: 70 };

    it("is the resolver's, with its ends exactly", () => {
        for (const p of [0.2, 0.5, 0.8]) {
            const got = riderAt(motion, A, B, p);
            const want = resolverRider(a, b, A, B, p);
            expect(Math.abs(got.x - want.x)).toBeLessThan(EXACT);
            expect(Math.abs(got.y - want.y)).toBeLessThan(EXACT);
        }
        expect(riderAt(motion, A, B, 0)).toBe(A);
        expect(riderAt(motion, A, B, 1)).toBe(B);
    });

    it("is drawn through a point every 7.5° of turn at most", () => {
        const line = riderLine(motion, A, B);
        expect(line[0]).toBe(A);
        expect(line.at(-1)).toBe(B);
        expect(line).toHaveLength(13);
        // Every point is as far from the pivot as its ends: round the turn, not across it
        for (const p of line)
            expect(Math.hypot(p.x - 100, p.y - 100)).toBeCloseTo(
                Math.hypot(30, 30),
                9,
            );
    });
});

describe("a member's run between two marks", () => {
    const span = (
        start: number,
        end: number,
        kind: SpanInfo["kind"] = "founding",
    ): SpanInfo => ({
        marcherId: 1,
        start,
        end,
        kind,
        assignmentId: kind === "hold" ? null : 1,
        assignmentEnd: kind === "hold" ? null : end,
        transitionId: kind === "hold" ? null : 1,
        slot: kind === "hold" ? null : 0,
    });

    it("is its moves between them, holds before or after aside", () => {
        expect(
            moveRun(
                [span(-Infinity, 8, "hold"), span(8, 12), span(12, 16)],
                8,
                16,
            ),
        ).toEqual({ start: 8, end: 16 });
        expect(
            moveRun(
                [span(8, 10, "hold"), span(10, 14), span(14, 16, "hold")],
                8,
                16,
            ),
        ).toEqual({ start: 10, end: 14 });
        expect(runProgress({ start: 10, end: 14 }, 11)).toBe(0.25);
    });

    it("isn't one with a hold between two moves, a join, or a move past a mark", () => {
        expect(
            moveRun([span(8, 10), span(10, 12, "hold"), span(12, 16)], 8, 16),
        ).toBeNull();
        expect(moveRun([span(8, 16, "join")], 8, 16)).toBeNull();
        expect(moveRun([span(8, 20)], 8, 16)).toBeNull();
        expect(moveRun([span(8, 16, "hold")], 8, 16)).toBeNull();
    });
});

describe("a walk round a loop, as drawn", () => {
    const C = { x: 400, y: 300 };
    const R = 50;
    /** `n` spots round a circle, slot 0 at the top, the way a circle's loop runs */
    const circle = (n: number): KindLoop =>
        circleLoop(
            Array.from({ length: n }, (_, i) => {
                const a = (2 * Math.PI * i) / n;
                return { x: C.x + R * Math.sin(a), y: C.y + R * Math.cos(a) };
            }),
            (-2 * Math.PI) / n,
        )!;
    const box: KindLoop = {
        start: { x: 0, y: 0 },
        legs: [
            { at: { x: 10, y: 0 }, slot: 1 },
            { at: { x: 20, y: 0 }, slot: 2 },
            { at: { x: 20, y: 10 } },
            { at: { x: 10, y: 10 }, slot: 3 },
            { at: { x: 0, y: 10 }, slot: 4 },
            { at: { x: 0, y: 0 }, slot: 0 },
        ],
    };

    it("draws round the circle the exact walk goes, either way and over a lap", () => {
        const loop = circle(12);
        const lines = loopLegLines(loop);
        for (const [slot, spots] of [
            [0, 3],
            [5, 12],
            [7, -4],
            [11, 17],
            [2, -30],
        ] as const) {
            const via = loopWalkVia(loop, lines, slot, spots)!;
            expect(via.length).toBeGreaterThan(Math.min(Math.abs(spots), 12));
            for (const p of via)
                expect(
                    Math.abs(Math.hypot(p.x - C.x, p.y - C.y) - R),
                ).toBeLessThan(1e-9);
            // It leaves its spot toward where the exact walk goes, and arrives from where it comes
            const path = loopWalkPath(loop, slot, spots, 4800)!;
            const early = exactPointAt(path, 4800 * 0.001);
            const from = loopSpot(loop, slot)!;
            const first = via[0]!;
            const dot =
                (first.x - from.x) * (early[0] - from.x) +
                (first.y - from.y) * (early[1] - from.y);
            expect(dot).toBeGreaterThan(0);
            const end = loopSpot(loop, (((slot + spots) % 12) + 12) % 12)!;
            const late = exactPointAt(path, 4800 * 0.999);
            const last = via.at(-1)!;
            expect(
                (last.x - end.x) * (late[0] - end.x) +
                    (last.y - end.y) * (late[1] - end.y),
            ).toBeGreaterThan(0);
        }
    });

    it("goes through a box's corners and spots in turn, the end left out", () => {
        const lines = loopLegLines(box);
        expect(loopWalkVia(box, lines, 1, 2)).toEqual([
            { x: 20, y: 0 },
            { x: 20, y: 10 },
        ]);
        expect(loopWalkVia(box, lines, 1, -2)).toEqual([{ x: 0, y: 0 }]);
        expect(loopWalkVia(box, lines, 0, 1)).toEqual([]);
        expect(loopWalkVia(box, lines, 9, 1)).toBeNull();
    });
});
