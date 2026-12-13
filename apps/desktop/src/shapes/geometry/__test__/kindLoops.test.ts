// @vitest-environment node
import { describe, expect, it } from "vitest";
import { arcPoint } from "@openmarch/core";
import { boxTool } from "../../box/boxTool";
import { filesBox } from "../../box/boxGeometry";
import { circleTool } from "../../circle/circleTool";
import { outlineCircle, radiusOf } from "../../circle/circleGeometry";
import { lineTool, curveTool } from "../../line/lineTool";
import { arcTool } from "../../arc/arcTool";
import { withBend, withEnds, withStretch } from "../../arc/arcGeometry";
import {
    isLineParams,
    linePath,
    type LineParams,
} from "../../line/lineGeometry";
import { groupTool } from "../../group/groupTool";
import { groupAt } from "../../group/groupGeometry";
import { withMode } from "../../distribute/modes";
import { flipShape, turnShape } from "../../frame/gestures";
import { DEFAULT_PIVOT } from "../../frame/frame";
import { SHAPE_TOOLS } from "../../tool/shapeTools";
import type { AnyToolKind, ToolEnv } from "../../tool/toolKind";
import type { ShapeContext, XY } from "../../types";
import { arcBulge, bulgeThrough, pathLoop, type KindLoop } from "../loop";

/**
 * Kind loops (bean council D3, P3): each kind with a loop through its spots gives it as corners
 * and arcs, from slot 0's spot through every spot in slot order and back. A circle's legs are its
 * own arcs exactly; an ellipse's and a smooth curve's are the nearest arcs. Filled forms and open
 * lines have none.
 */

const STEP = 10;
const half = STEP / 2;
const snapHalf = (v: number) => Math.round(v / half) * half;
const env: ToolEnv = {
    stepPx: STEP,
    snap: true,
    pull: true,
    constrain: false,
    gridSnap: (p) => ({ x: snapHalf(p.x), y: snapHalf(p.y) }),
    hitRadius: 3,
};
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };

const dist = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const tuple = (p: XY): [number, number] => [p.x, p.y];

/** Points along every leg as core plays an arc leg (R-8), `each` to a leg, its ends left out */
function walked(loop: KindLoop, each = 16): XY[] {
    const out: XY[] = [];
    let from = loop.start;
    for (const leg of loop.legs) {
        for (let i = 1; i < each; i++) {
            const [x, y] = arcPoint(
                tuple(from),
                tuple(leg.at),
                leg.bulge ?? 0,
                i / each,
            );
            out.push({ x, y });
        }
        from = leg.at;
    }
    return out;
}

/** What every loop is: slot 0's spot, every spot in slot order exactly, legs that bend at most a half circle */
function expectLoopThrough(
    kind: AnyToolKind,
    params: unknown,
    n: number,
): KindLoop {
    const loop = kind.loop?.(params, n) ?? null;
    expect(loop).not.toBeNull();
    const spots = kind.shape.generate(params, n, ctx);
    expect(loop!.start).toEqual({ x: spots[0]!.x, y: spots[0]!.y });
    const landed = loop!.legs.filter((l) => l.slot !== undefined);
    expect(landed.map((l) => l.slot)).toEqual([
        ...Array.from({ length: n - 1 }, (_, i) => i + 1),
        0,
    ]);
    for (const l of landed)
        expect(l.at).toEqual({ x: spots[l.slot!]!.x, y: spots[l.slot!]!.y });
    expect(loop!.legs.at(-1)!.slot).toBe(0);
    for (const l of loop!.legs) {
        if (l.bulge === undefined) continue;
        expect(l.bulge).not.toBe(0);
        expect(Math.abs(l.bulge)).toBeLessThanOrEqual(0.5);
    }
    return loop!;
}

/** How far the loop strays from `path` (a closed path drawn round the same outline) at its worst */
function worstOff(loop: KindLoop, onPath: (p: XY) => number): number {
    return Math.max(...walked(loop).map(onPath));
}

/** The distance from `p` to the polygon `corners`, closed */
function toPolygon(corners: readonly XY[], p: XY): number {
    let best = Infinity;
    corners.forEach((a, i) => {
        const b = corners[(i + 1) % corners.length]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l2 = dx * dx + dy * dy;
        const t =
            l2 > 0
                ? Math.max(
                      0,
                      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2),
                  )
                : 0;
        best = Math.min(
            best,
            Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y),
        );
    });
    return best;
}

describe("the bulge of an arc", () => {
    it("bows the way the shape geometry's arcs turn, as core plays it", () => {
        // A quarter of the circle round (0, 0), r 10, from the back (0, -10) toward +x
        const a = { x: 0, y: -10 };
        const b = { x: 10, y: 0 };
        const k = arcBulge(Math.PI / 2);
        const [x, y] = arcPoint(tuple(a), tuple(b), k, 0.5);
        expect(x).toBeCloseTo(10 * Math.SQRT1_2, 9);
        expect(y).toBeCloseTo(-10 * Math.SQRT1_2, 9);
        expect(bulgeThrough(a, { x, y }, b)).toBeCloseTo(k, 12);
    });

    it("is none for three points in line, and a half circle at most", () => {
        expect(
            bulgeThrough({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 3, y: 0 }),
        ).toBe(0);
        expect(Math.abs(arcBulge(Math.PI))).toBeCloseTo(0.5, 12);
        expect(
            Math.abs(
                bulgeThrough({ x: -1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 }),
            ),
        ).toBeCloseTo(0.5, 12);
    });
});

describe("a circle's loop", () => {
    const circle = outlineCircle({ x: 200, y: 150 }, 20, 0);

    it.each([2, 3, 5, 8, 13])(
        "with %i marchers is its own arcs, exactly, round from the first",
        (n) => {
            const loop = expectLoopThrough(circleTool, circle, n);
            const r = radiusOf(circle, n);
            expect(loop.legs).toHaveLength(n);
            for (const p of walked(loop))
                expect(Math.abs(dist(p, circle.center) - r)).toBeLessThan(1e-9);
            // Once round, the way the spots go: the middle of the first leg is between the first
            // spot (front-center) and the second, toward the left
            const [mx] = arcPoint(
                tuple(loop.start),
                tuple(loop.legs[0]!.at),
                loop.legs[0]!.bulge!,
                0.5,
            );
            expect(mx).toBeLessThan(circle.center.x);
        },
    );

    it("goes round the other way flipped, and turns with the circle", () => {
        const n = 6;
        const turned = turnShape(circleTool, circle, n, 0.7, DEFAULT_PIVOT, {
            ...env,
            snap: false,
        });
        const flipped = flipShape(
            circleTool,
            turned,
            n,
            "across",
            DEFAULT_PIVOT,
            {
                ...env,
                snap: false,
            },
        );
        for (const p of [turned, flipped]) {
            const loop = expectLoopThrough(circleTool, p, n);
            const { center } = circleTool.frameOf(p, n);
            for (const q of walked(loop))
                expect(
                    Math.abs(dist(q, center) - radiusOf(circle, n)),
                ).toBeLessThan(1e-9);
        }
        expect(Math.sign(circleTool.loop!(flipped, n)!.legs[0]!.bulge!)).toBe(
            -Math.sign(circleTool.loop!(turned, n)!.legs[0]!.bulge!),
        );
    });

    it("has none spread, or for one marcher on the center", () => {
        const spread = withMode(circleTool, circle, 12, "spread", env);
        expect(circleTool.loop!(spread, 12)).toBeNull();
        expect(circleTool.loop!(circle, 1)).toBeNull();
    });
});

describe("a box's loop", () => {
    const files = filesBox(4, 2 * STEP, 2 * STEP, { x: 100, y: 100 }, 0);
    const outline = (n: number) => withMode(boxTool, files, n, "outline", env);

    it.each([4, 10, 12, 11, 15])(
        "in Outline with %i marchers runs straight round its edge, a spot on every corner",
        (n) => {
            const p = outline(n);
            const loop = expectLoopThrough(boxTool, p, n);
            expect(loop.legs.every((l) => l.bulge === undefined)).toBe(true);
            // The rectangle through its edge marchers, as the field draws it
            const edge = boxTool.shape.outline(p, n, ctx)[0]!.slice(0, -1);
            expect(edge).toHaveLength(4);
            for (const q of walked(loop))
                expect(toPolygon(edge, q)).toBeLessThan(1e-9);
            // Every corner of the edge holds a spot
            const spots = boxTool.shape.generate(p, n, ctx);
            for (const c of edge)
                expect(spots.some((s) => dist(s, c) < 1e-9)).toBe(true);
        },
    );

    it("keeps its gap or spreads its odd side, turned and flipped", () => {
        const n = 13;
        const p = outline(n);
        const gap = {
            ...p,
            distribution: {
                mode: "outline" as const,
                oddGap: {
                    side: "front" as const,
                    at: null,
                    style: "gap" as const,
                },
            },
        };
        const turned = turnShape(boxTool, gap, n, Math.PI / 3, DEFAULT_PIVOT, {
            ...env,
            snap: false,
        });
        const flipped = flipShape(boxTool, turned, n, "deep", DEFAULT_PIVOT, {
            ...env,
            snap: false,
        });
        for (const q of [p, gap, turned, flipped])
            expectLoopThrough(boxTool, q, n);
    });

    it("has none filled as Files or Spread, or as a line of fewer than four", () => {
        expect(boxTool.loop!(files, 12)).toBeNull();
        expect(
            boxTool.loop!(withMode(boxTool, files, 12, "spread", env), 12),
        ).toBeNull();
        expect(boxTool.loop!(outline(3), 3)).toBeNull();
    });
});

/** A closed line through `points`, filled as its outline (corners when `tension` is 0) */
const closedLine = (points: readonly XY[], tension = 0): LineParams => ({
    points: points.map((q) => ({ ...q, tension })),
    closed: true,
    spacing: { mode: "fit" },
});

/** The distance from `p` to a line's own path, found by its nearest point */
const toLine = (p: LineParams) => {
    const path = linePath(p);
    return (q: XY) => {
        // The coarse projection, then a fine search around it
        let s = path.project(q);
        let best = dist(path.at(s), q);
        for (let step = path.length / 512; step > 1e-9; step /= 2) {
            for (const t of [s - step, s + step]) {
                const d = dist(path.at(t), q);
                if (d < best) {
                    best = d;
                    s = t;
                }
            }
        }
        return best;
    };
};

describe("a closed line's loop", () => {
    const square = closedLine([
        { x: 0, y: 0 },
        { x: 60, y: 0 },
        { x: 60, y: 40 },
        { x: 0, y: 40 },
    ]);

    it.each([1, 4, 7, 10])(
        "with %i marchers runs along the line as drawn, its corners kept",
        (n) => {
            expect(isLineParams(square)).toBe(true);
            const loop = expectLoopThrough(lineTool, square, n);
            expect(loop.legs.every((l) => l.bulge === undefined)).toBe(true);
            expect(worstOff(loop, toLine(square))).toBeLessThan(1e-9);
            // Every corner is a leg's end
            for (const c of square.points)
                expect(
                    [loop.start, ...loop.legs.map((l) => l.at)].some(
                        (q) => dist(q, c) < 1e-9,
                    ),
                ).toBe(true);
        },
    );

    it("follows a smooth curve with arcs, near it", () => {
        const blob = closedLine(
            [
                { x: 0, y: 0 },
                { x: 50, y: -10 },
                { x: 80, y: 30 },
                { x: 20, y: 50 },
            ],
            1,
        );
        for (const n of [3, 8, 16]) {
            const loop = expectLoopThrough(curveTool, blob, n);
            expect(loop.legs.some((l) => l.bulge !== undefined)).toBe(true);
            // Within a hundredth of a step of the curve
            expect(worstOff(loop, toLine(blob))).toBeLessThan(STEP / 100);
        }
    });

    it.each([16, 48, 80])(
        "follows a smooth curve %i steps across within a hundredth of a step",
        (steps) => {
            const k = (steps * STEP) / 80;
            // A tight bend at the near point, where arcs a set length apart strayed most
            const blob = closedLine(
                [
                    { x: 0, y: 0 },
                    { x: 80 * k, y: 0 },
                    { x: 40 * k, y: 10 * k },
                ],
                1,
            );
            for (const n of [4, 12]) {
                const loop = expectLoopThrough(curveTool, blob, n);
                expect(worstOff(loop, toLine(blob))).toBeLessThan(STEP / 100);
            }
        },
    );

    it("has none open, or filled", () => {
        const { closed: _closed, ...open } = square;
        expect(lineTool.loop!(open, 6)).toBeNull();
        const grid = withMode(lineTool, square, 6, "files", env);
        expect(lineTool.loop!(grid, 6)).toBeNull();
    });
});

describe("a closed arc's loop", () => {
    const arc = (bend: number): LineParams =>
        withBend(
            {
                points: [
                    { x: 0, y: 0, tension: 0 },
                    { x: 40, y: 0, tension: 0 },
                ],
                spacing: { mode: "fit" },
            },
            bend,
        );

    it.each([2, 5, 9])(
        "closed by its chord with %i marchers is its arc exactly and the chord",
        (n) => {
            const p = withEnds(arc(120), "chord");
            const loop = expectLoopThrough(arcTool, p, n);
            expect(worstOff(loop, toLine(p))).toBeLessThan(1e-9);
        },
    );

    it.each([2, 6, 11])(
        "closed round to a circle with %i marchers is its circle's arcs, exactly",
        (n) => {
            const p = withEnds(arc(90), "circle");
            const loop = expectLoopThrough(arcTool, p, n);
            expect(worstOff(loop, toLine(p))).toBeLessThan(1e-9);
        },
    );

    it("follows an ellipse near it", () => {
        const p = withEnds(withStretch(withBend(arc(90), 200), 1.6), "circle");
        for (const n of [3, 8]) {
            const loop = expectLoopThrough(arcTool, p, n);
            expect(worstOff(loop, toLine(p))).toBeLessThan(STEP / 100);
        }
    });

    it.each([16, 48, 80])(
        "follows an ellipse %i steps across within a hundredth of a step",
        (steps) => {
            const wide = withBend(
                {
                    points: [
                        { x: 0, y: 0, tension: 0 },
                        { x: steps * STEP, y: 0, tension: 0 },
                    ],
                    spacing: { mode: "fit" },
                },
                200,
            );
            // Stretched four times as deep as round: its ends bend sharpest
            const p = withEnds(withStretch(wide, 4), "circle");
            for (const n of [4, 12]) {
                const loop = expectLoopThrough(arcTool, p, n);
                expect(worstOff(loop, toLine(p))).toBeLessThan(STEP / 100);
            }
        },
    );

    it("has none open", () => {
        expect(arcTool.loop!(arc(120), 6)).toBeNull();
    });
});

describe("kinds without a loop", () => {
    it("a group has none, and every drawn kind declares one", () => {
        const g = groupAt([
            { x: 0, y: 0 },
            { x: 20, y: 0 },
            { x: 40, y: 10 },
        ]);
        expect(groupTool.loop?.(g, 3) ?? null).toBeNull();
        for (const { kind } of SHAPE_TOOLS)
            expect(kind.loop).toBeTypeOf("function");
    });

    it("a path with spots out of order round it has none", () => {
        const p = closedLine([
            { x: 0, y: 0 },
            { x: 60, y: 0 },
            { x: 60, y: 40 },
        ]);
        const spots = lineTool.shape.generate(p, 3, ctx);
        const swapped = [spots[0]!, spots[2]!, spots[1]!];
        expect(
            pathLoop(
                [
                    { type: "line", a: p.points[0]!, b: p.points[1]! },
                    { type: "line", a: p.points[1]!, b: p.points[2]! },
                    { type: "line", a: p.points[2]!, b: p.points[0]! },
                ],
                swapped.map(({ x, y }) => ({ x, y })),
            ),
        ).toBeNull();
    });
});
