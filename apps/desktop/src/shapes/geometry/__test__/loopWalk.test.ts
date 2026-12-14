// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    exactPieces,
    exactPointAt,
    type ExactPath,
    type ExactShape,
} from "@openmarch/core";
import { circleLoop, polygonLoop, type KindLoop } from "../loop";
import { loopSpot, loopWalkPath, scaledSpots } from "../loopWalk";

/**
 * A walk round a loop as an exact path (bean council D3, P5; #1208): spots it passes on the way
 * are no corners of it. Legs on round one circle are one arc, up to a half turn; legs on along one
 * straight line are one line. Corners and arcs of other circles stay apart, and the walk plays as
 * one leg per spot would.
 */

const TICKS = 4800;
const CENTER = { x: 400, y: 300 };

/** `n` spots round a circle of radius `r`, slot 0 at the top, the way a circle loop runs */
function circle(n: number, r: number): KindLoop {
    const spots = Array.from({ length: n }, (_, i) => {
        const a = (2 * Math.PI * i) / n;
        return { x: CENTER.x + r * Math.sin(a), y: CENTER.y + r * Math.cos(a) };
    });
    return circleLoop(spots, (-2 * Math.PI) / n)!;
}

/** The same walk with an arc or line for every leg: what the joined path must play as */
function legByLeg(loop: KindLoop, slot: number, spots: number): ExactPath {
    const L = loop.legs.length;
    const shapes: ExactShape[] = [];
    let at = slot === 0 ? L - 1 : loop.legs.findIndex((l) => l.slot === slot);
    for (let passed = 0; passed < spots; ) {
        at = (at + 1) % L;
        const leg = loop.legs[at]!;
        shapes.push(
            leg.bulge
                ? { kind: "arc", to: [leg.at.x, leg.at.y], bend: leg.bulge }
                : { kind: "points", points: [[leg.at.x, leg.at.y]] },
        );
        if (leg.slot !== undefined) passed++;
    }
    const start = loopSpot(loop, slot)!;
    return {
        v: 1,
        from: [start.x, start.y],
        shapes,
        keys: [
            { tick: 0, u: 0 },
            { tick: TICKS, u: shapes.length },
        ],
    };
}

const kinds = (path: ExactPath) => path.shapes.map((s) => s.kind);

describe("loopWalkPath", () => {
    it("a lap of a 200-spot circle is two half-turn arcs, a few hundred bytes, on the circle all the way", () => {
        const loop = circle(200, 120);
        const path = loopWalkPath(loop, 17, 200, TICKS)!;
        expect(kinds(path)).toEqual(["arc", "arc"]);
        expect(JSON.stringify(path).length).toBeLessThan(400);
        for (let t = 0; t <= TICKS; t += 37) {
            const [x, y] = exactPointAt(path, t);
            expect(Math.hypot(x - CENTER.x, y - CENTER.y)).toBeCloseTo(120, 9);
        }
        const start = loopSpot(loop, 17)!;
        const [x, y] = exactPointAt(path, TICKS);
        expect(Math.hypot(x - start.x, y - start.y)).toBeLessThan(1e-9);
    });

    it("plays as one leg per spot would, both ways round and over laps", () => {
        const loop = circle(12, 40);
        for (const [slot, spots, arcs] of [
            [0, 3, 1],
            [5, 6, 1],
            [5, 7, 2],
            [11, 12, 2],
            [2, 25, 5],
        ] as const) {
            const path = loopWalkPath(loop, slot, spots, TICKS)!;
            expect(kinds(path)).toEqual(Array(arcs).fill("arc"));
            const each = legByLeg(loop, slot, spots);
            for (let t = 0; t <= TICKS; t += 53) {
                const [x, y] = exactPointAt(path, t);
                const [ex, ey] = exactPointAt(each, t);
                expect(Math.hypot(x - ex, y - ey)).toBeLessThan(1e-9);
            }
        }
        const back = loopWalkPath(loop, 4, -9, TICKS)!;
        expect(kinds(back)).toEqual(["arc", "arc"]);
        const end = loopSpot(loop, 7)!;
        const [x, y] = exactPointAt(back, TICKS);
        expect(Math.hypot(x - end.x, y - end.y)).toBeLessThan(1e-9);
    });

    it("keeps a box's corners: a lap is its four sides, the spots along them no corners", () => {
        // Four spots a side on a 30 by 30 square, slot 0 at a corner
        const side = (from: number[], to: number[]) =>
            [0, 1, 2].map((i) => ({
                x: from[0]! + ((to[0]! - from[0]!) * i) / 3,
                y: from[1]! + ((to[1]! - from[1]!) * i) / 3,
            }));
        const spots = [
            ...side([0, 0], [30, 0]),
            ...side([30, 0], [30, 30]),
            ...side([30, 30], [0, 30]),
            ...side([0, 30], [0, 0]),
        ];
        const loop = polygonLoop(spots)!;
        const path = loopWalkPath(loop, 0, 12, TICKS)!;
        expect(path.shapes).toEqual([
            {
                kind: "points",
                points: [
                    [30, 0],
                    [30, 30],
                    [0, 30],
                    [0, 0],
                ],
            },
        ]);
        // From a spot mid-side, round a corner
        const two = loopWalkPath(loop, 1, 3, TICKS)!;
        expect(two.shapes).toEqual([
            {
                kind: "points",
                points: [
                    [30, 0],
                    [30, 10],
                ],
            },
        ]);
    });

    it("keeps arcs of different circles apart, and an arc from the line after it", () => {
        const loop: KindLoop = {
            start: { x: 0, y: 0 },
            legs: [
                { at: { x: 10, y: 0 }, bulge: 0.25, slot: 1 },
                { at: { x: 30, y: 0 }, bulge: 0.25, slot: 2 },
                { at: { x: 30, y: -10 }, slot: 3 },
                { at: { x: 0, y: 0 }, slot: 0 },
            ],
        };
        const path = loopWalkPath(loop, 0, 4, TICKS)!;
        expect(kinds(path)).toEqual(["arc", "arc", "points"]);
        expect(exactPieces(path)).toHaveLength(4);
    });
});

describe("scaledSpots", () => {
    it("keeps the walk's slide as a fraction of the loop when its spot count changes", () => {
        // One lap stays one lap
        expect(scaledSpots(12, 12, 13)).toBe(13);
        expect(scaledSpots(-12, 12, 11)).toBe(-11);
        // A part of a lap is rounded to the nearest spot
        expect(scaledSpots(3, 12, 13)).toBe(3);
        expect(scaledSpots(6, 12, 24)).toBe(12);
        // Eight laps stay eight laps
        expect(scaledSpots(96, 12, 11)).toBe(88);
    });

    it("never stops the walk, and never walks it past eight laps", () => {
        expect(scaledSpots(1, 12, 4)).toBe(1);
        expect(scaledSpots(-1, 12, 4)).toBe(-1);
        expect(scaledSpots(96, 12, 13)).toBe(8 * 13);
    });

    it("leaves the count as it is where the loop's count is the same or unknown", () => {
        expect(scaledSpots(5, 12, 12)).toBe(5);
        expect(scaledSpots(5, 0, 12)).toBe(5);
        expect(scaledSpots(5, 12, 0)).toBe(5);
    });
});
