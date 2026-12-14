// @vitest-environment node
import { describe, expect, it } from "vitest";
import { arcPoint } from "@openmarch/core";
import { circleTool } from "../../circle/circleTool";
import { outlineCircle, radiusOf } from "../../circle/circleGeometry";
import { boxTool } from "../../box/boxTool";
import { filesBox } from "../../box/boxGeometry";
import { lineTool, curveTool } from "../../line/lineTool";
import { arcTool } from "../../arc/arcTool";
import { withBend } from "../../arc/arcGeometry";
import { linePath, type LineParams } from "../../line/lineGeometry";
import { withMode } from "../../distribute/modes";
import type { ShapeContext, XY } from "../../types";
import type { ToolEnv } from "../../tool/toolKind";
import type { KindLoop } from "../loop";
import { formSpots, formWay, type FormPoint } from "../formWay";

/**
 * Onto a shape (bean council P10, #1208 K16 and K22), the pure half: an open line, arc or curve's
 * own line through its spots (`ToolKind.openLine`), and the way along a shape's line from one spot
 * to another, either way round (`formWay`): what a line rippling onto the shape walks, true arcs
 * and corners, never chords.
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
const xy = (p: readonly number[]): XY => ({ x: p[0]!, y: p[1]! });

/** Points along every leg of a way as core plays it (R-8), `each` to a leg, its ends in */
function walkedWay(way: readonly FormPoint[], each = 16): XY[] {
    const out: XY[] = [xy(way[0]!.at)];
    for (let i = 1; i < way.length; i++) {
        const a = way[i - 1]!.at;
        const b = way[i]!.at;
        for (let k = 1; k <= each; k++)
            out.push(xy(arcPoint(a, b, way[i]!.bulge ?? 0, k / each)));
    }
    return out;
}

/** Points along every leg of an open line as core plays it */
function walkedLine(line: KindLoop, each = 16): XY[] {
    const out: XY[] = [line.start];
    let from = line.start;
    for (const leg of line.legs) {
        for (let k = 1; k <= each; k++)
            out.push(
                xy(
                    arcPoint(
                        [from.x, from.y],
                        [leg.at.x, leg.at.y],
                        leg.bulge ?? 0,
                        k / each,
                    ),
                ),
            );
        from = leg.at;
    }
    return out;
}

/** The distance from `p` to a line's own path, found by its nearest point */
const toLine = (p: LineParams) => {
    const path = linePath(p);
    return (q: XY) => {
        let s = path.project(q);
        let best = dist(path.at(s), q);
        for (let step = path.length / 512; step > 1e-9; step /= 2)
            for (const t of [s - step, s + step]) {
                const d = dist(path.at(t), q);
                if (d < best) {
                    best = d;
                    s = t;
                }
            }
        return best;
    };
};

/** How far along a path a point is: its index among `walked` */
const along = (walked: readonly XY[], p: XY) =>
    walked.reduce(
        (best, q, i) => (dist(q, p) < dist(walked[best]!, p) ? i : best),
        0,
    );

describe("an open line's own line (ToolKind.openLine)", () => {
    const open = (points: readonly XY[], tension = 0): LineParams => ({
        points: points.map((q) => ({ ...q, tension })),
        spacing: { mode: "fit" },
    });

    it.each([2, 4, 7])(
        "a Line with corners, %i marchers: from slot 0's spot through every spot in slot order, corners kept",
        (n) => {
            const p = open([
                { x: 0, y: 0 },
                { x: 60, y: 0 },
                { x: 60, y: 40 },
            ]);
            const line = lineTool.openLine!(p, n)!;
            const spots = lineTool.shape.generate(p, n, ctx);
            expect(line.start).toEqual({ x: spots[0]!.x, y: spots[0]!.y });
            const landed = line.legs.filter((l) => l.slot !== undefined);
            expect(landed.map((l) => l.slot)).toEqual(
                Array.from({ length: n - 1 }, (_, i) => i + 1),
            );
            for (const l of landed)
                expect(dist(l.at, spots[l.slot!]!)).toBeLessThan(1e-9);
            expect(formSpots(line, false)).toBe(n);
            // Along the line as drawn, through its corner
            for (const q of walkedLine(line))
                expect(toLine(p)(q)).toBeLessThan(1e-9);
            expect(
                [line.start, ...line.legs.map((l) => l.at)].some(
                    (q) => dist(q, { x: 60, y: 0 }) < 1e-9,
                ),
            ).toBe(true);
        },
    );

    it("an Arc: its own arc exactly, no chords", () => {
        const p = withBend(
            open([
                { x: 0, y: 0 },
                { x: 60, y: 0 },
            ]),
            120,
        );
        for (const n of [3, 6]) {
            const line = arcTool.openLine!(p, n)!;
            expect(line.legs.every((l) => l.bulge !== undefined)).toBe(true);
            for (const q of walkedLine(line))
                expect(toLine(p)(q)).toBeLessThan(1e-9);
        }
    });

    it("a smooth Curve: near it, within a hundredth of a step", () => {
        const p = open(
            [
                { x: 0, y: 0 },
                { x: 50, y: -20 },
                { x: 90, y: 10 },
            ],
            1,
        );
        const line = curveTool.openLine!(p, 8)!;
        expect(line.legs.some((l) => l.bulge !== undefined)).toBe(true);
        for (const q of walkedLine(line))
            expect(toLine(p)(q)).toBeLessThan(STEP / 100);
    });

    it("has none closed, in rows, or for one marcher", () => {
        const square: LineParams = {
            points: [
                { x: 0, y: 0, tension: 0 },
                { x: 60, y: 0, tension: 0 },
                { x: 60, y: 40, tension: 0 },
            ],
            closed: true,
            spacing: { mode: "fit" },
        };
        expect(lineTool.openLine!(square, 6)).toBeNull();
        expect(
            lineTool.openLine!(
                open([
                    { x: 0, y: 0 },
                    { x: 60, y: 0 },
                ]),
                1,
            ),
        ).toBeNull();
        const rows = withMode(
            lineTool,
            open([
                { x: 0, y: 0 },
                { x: 60, y: 0 },
            ]),
            6,
            "files",
            env,
        );
        if (rows !== null && (rows as LineParams).rows)
            expect(lineTool.openLine!(rows, 6)).toBeNull();
    });
});

describe("the way along a shape (formWay)", () => {
    const circle = outlineCircle({ x: 200, y: 150 }, 20, 0);
    const n = 6;
    const loop = circleTool.loop!(circle, n)!;
    const r = radiusOf(circle, n);
    const spots = circleTool.shape.generate(circle, n, ctx);

    it("round a circle: from one spot to another on its own arcs, legs joined up to a half turn", () => {
        const way = formWay(loop, true, 1, 4, 1)!;
        expect(xy(way[0]!.at)).toEqual({ x: spots[1]!.x, y: spots[1]!.y });
        expect(dist(xy(way.at(-1)!.at), spots[4]!)).toBeLessThan(1e-9);
        // Three spots on is half round: one arc
        expect(way).toHaveLength(2);
        expect(Math.abs(way[1]!.bulge!)).toBeCloseTo(0.5, 9);
        // Sampled at thirds of the arc, where its spots are
        const walked = walkedWay(way, 48);
        for (const q of walked)
            expect(Math.abs(dist(q, circle.center) - r)).toBeLessThan(1e-9);
        // Through spots 2 and 3, in order
        const at = [1, 2, 3, 4].map((s) => along(walked, spots[s]!));
        expect(at).toEqual([...at].sort((a, b) => a - b));
        for (const s of [2, 3])
            expect(
                Math.min(...walked.map((q) => dist(q, spots[s]!))),
            ).toBeLessThan(1e-6);
    });

    it("the other way round bends the other way, through the other spots", () => {
        const fwd = formWay(loop, true, 1, 4, 1)!;
        const back = formWay(loop, true, 1, 4, -1)!;
        expect(Math.sign(back[1]!.bulge!)).toBe(-Math.sign(fwd[1]!.bulge!));
        const walked = walkedWay(back, 48);
        for (const s of [0, 5])
            expect(
                Math.min(...walked.map((q) => dist(q, spots[s]!))),
            ).toBeLessThan(1e-6);
        expect(
            Math.min(...walked.map((q) => dist(q, spots[2]!))),
        ).toBeGreaterThan(1);
    });

    it("round past slot 0 on a loop, nearly a whole lap", () => {
        const way = formWay(loop, true, 4, 3, 1)!;
        expect(xy(way[0]!.at)).toEqual({ x: spots[4]!.x, y: spots[4]!.y });
        expect(dist(xy(way.at(-1)!.at), spots[3]!)).toBeLessThan(1e-9);
        const walked = walkedWay(way);
        for (const q of walked)
            expect(Math.abs(dist(q, circle.center) - r)).toBeLessThan(1e-9);
        const at = [4, 5, 0, 1, 2, 3].map((s) => along(walked, spots[s]!));
        expect(at).toEqual([...at].sort((a, b) => a - b));
    });

    it("round a box in Outline: straight, every corner a point", () => {
        const box = withMode(
            boxTool,
            filesBox(4, 2 * STEP, 2 * STEP, { x: 100, y: 100 }, 0),
            12,
            "outline",
            env,
        );
        const boxLoop = boxTool.loop!(box, 12)!;
        const edge = boxTool.shape.outline(box, 12, ctx)[0]!.slice(0, -1);
        const way = formWay(boxLoop, true, 0, 11, 1)!;
        expect(way.every((p) => p.bulge === undefined)).toBe(true);
        // Every corner it passes is a point of the way, nothing cut across
        for (const c of edge)
            expect(way.some((p) => dist(xy(p.at), c) < 1e-9)).toBe(true);
    });

    it("on an open line: only the way that runs to it, and never off its ends", () => {
        const p: LineParams = {
            points: [
                { x: 0, y: 0, tension: 0 },
                { x: 60, y: 0, tension: 0 },
                { x: 60, y: 40, tension: 0 },
            ],
            spacing: { mode: "fit" },
        };
        const line = lineTool.openLine!(p, 5)!;
        const lineSpots = lineTool.shape.generate(p, 5, ctx);
        expect(formWay(line, false, 3, 1, 1)).toBeNull();
        const back = formWay(line, false, 3, 1, -1)!;
        expect(dist(xy(back[0]!.at), lineSpots[3]!)).toBeLessThan(1e-9);
        expect(dist(xy(back.at(-1)!.at), lineSpots[1]!)).toBeLessThan(1e-9);
        const fwd = formWay(line, false, 0, 4, 1)!;
        // Round the corner, not across it
        expect(fwd.some((q) => dist(xy(q.at), { x: 60, y: 0 }) < 1e-9)).toBe(
            true,
        );
        for (const q of walkedWay(fwd)) expect(toLine(p)(q)).toBeLessThan(1e-9);
    });

    it("is none from a slot to itself, or for a slot the line hasn't", () => {
        expect(formWay(loop, true, 2, 2, 1)).toBeNull();
        expect(formWay(loop, true, 2, 9, 1)).toBeNull();
    });
});
