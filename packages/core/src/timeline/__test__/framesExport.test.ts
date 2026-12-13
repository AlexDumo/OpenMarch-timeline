/**
 * R-21 frames in exports: R-20's walked pieces and the exact-path converter (EP-C). A marcher
 * that stands still in a form turning about a pivot that stays put rides true arcs, so its exact
 * path is arcs, exactly; any other walk in a frame is points within R-20's tolerance, and its exact
 * path stays within EP-C4's tolerance at every tick.
 */
import { describe, expect, it } from "vitest";
import { exactPlayer, TICKS_PER_BEAT } from "../exactPath";
import {
    EXACT_DEFAULT_TOLERANCE,
    exactPathsOf,
    type ExactMove,
} from "../exactPathConvert";
import { createResolver } from "../resolver";
import type { Resolver, RouteFrame, TimelineSnapshot, XY } from "../types";
import {
    WALKED_SAMPLE_TOLERANCE,
    walkedPath,
    walkedPathOfMove,
    walkedPathPointAt,
    type WalkedPath,
} from "../walkedPath";
import { framedShow } from "./frameShows";

const d2 = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const turned = (c: XY, x: XY, a: number): XY => [
    c[0] + Math.cos(a) * (x[0] - c[0]) - Math.sin(a) * (x[1] - c[1]),
    c[1] + Math.sin(a) * (x[0] - c[0]) + Math.cos(a) * (x[1] - c[1]),
];

/** Marcher `i + 1` rides from `homes[i]` to `spots[i]` over beats 0 to 8 on its own framed lane. */
function riders(
    homes: readonly XY[],
    spots: readonly XY[],
    frame: RouteFrame,
): TimelineSnapshot {
    return {
        marchers: homes.map((home, i) => ({ id: i + 1, home })),
        transitions: {
            1: {
                id: 1,
                start: 0,
                end: 8,
                points: [...spots],
                slots: spots.length,
                style: "direct",
                order: "inherit",
                params: null,
            },
        },
        assignments: homes.map((_, i) => ({
            id: i + 1,
            marcher: i + 1,
            transition: 1,
            slot: i,
            start: 0,
            end: 8,
            layer: 0,
        })),
        routes: Object.fromEntries(
            homes.map((home, i) => [
                i + 1,
                {
                    geometry: {
                        v: 1 as const,
                        from: home,
                        to: spots[i]!,
                        points: [],
                        frame,
                    },
                },
            ]),
        ),
        lanes: Object.fromEntries(
            homes.map((_, i) => [
                i + 1,
                { transition: 1, slot: i, route: i + 1, offset: null },
            ]),
        ),
    };
}

/** The worst gap between a walked path and the resolver over its range, densely. */
function worstWalkedGap(path: WalkedPath, resolver: Resolver): number {
    let worst = 0;
    const { from, to } = path;
    for (let i = 0; i <= 400; i++) {
        const beat = from + ((to - from) * i) / 400;
        const drawn = walkedPathPointAt(path, beat);
        if (drawn)
            worst = Math.max(
                worst,
                d2(drawn, resolver.positionAt(path.marcherId, beat)),
            );
    }
    return worst;
}

/** The worst gap between an exact path and the resolver, at every tick of its move. */
function worstExactGap(move: ExactMove, resolver: Resolver): number {
    const player = exactPlayer(move.path);
    const last = move.path.keys[move.path.keys.length - 1]!.tick;
    let worst = 0;
    for (let tick = 0; tick <= last; tick++) {
        const beat = Math.min(move.end, move.start + tick / TICKS_PER_BEAT);
        worst = Math.max(
            worst,
            d2(player.pointAt(tick), resolver.positionAt(move.marcherId, beat)),
        );
    }
    return worst;
}

describe("R-21 riders as walked pieces (R-20)", () => {
    const c: XY = [10, 10];

    it("a quarter turn about a fixed pivot draws one true arc about it", () => {
        const A: XY = [16, 10];
        const B = turned(c, A, Math.PI / 2);
        const host = riders([A], [B], { at: c, to: c, turn: Math.PI / 2 });
        const resolver = createResolver(host);
        const path = walkedPathOfMove(host, resolver, 1, 1);
        expect(path.segments).toHaveLength(1);
        const arc = path.segments[0]!;
        if (arc.kind !== "arc") throw new Error(`got a ${arc.kind}`);
        expect(arc.center).toEqual(c);
        expect(arc.radius).toBeCloseTo(6, 12);
        expect(arc.startAngle).toBeCloseTo(0, 12);
        expect(arc.sweep).toBeCloseTo(Math.PI / 2, 12);
        expect(arc.from).toEqual(A);
        expect(arc.to).toEqual(B);
        expect(worstWalkedGap(path, resolver)).toBeLessThan(1e-9);
    });

    it("a turn too small to move the rider exports as standing still, not a zero arc", () => {
        const A: XY = [110, 10];
        const host = riders([A], [A], { at: c, to: c, turn: 1e-17 });
        const resolver = createResolver(host);
        const path = walkedPathOfMove(host, resolver, 1, 1);
        expect(path.segments.every((s) => s.kind !== "arc")).toBe(true);
        expect(() => exactPathsOf(host, resolver)).not.toThrow();
    });

    it("450° draws five quarter-turn arcs, going round once and a quarter", () => {
        const A: XY = [10, 4];
        const turn = (5 * Math.PI) / 2;
        const host = riders([A], [turned(c, A, turn)], { at: c, to: c, turn });
        const resolver = createResolver(host);
        const path = walkedPathOfMove(host, resolver, 1, 1);
        expect(path.segments.map((s) => s.kind)).toEqual(Array(5).fill("arc"));
        const sweep = path.segments.reduce(
            (sum, s) => sum + (s.kind === "arc" ? s.sweep : 0),
            0,
        );
        expect(sweep).toBeCloseTo(turn, 12);
        expect(worstWalkedGap(path, resolver)).toBeLessThan(1e-9);
    });

    it("a gate turn's pivot member stands still: no segment", () => {
        const homes: XY[] = [c, [14, 10]];
        const spots: XY[] = [c, turned(c, homes[1]!, -Math.PI / 2)];
        const host = riders(homes, spots, { at: c, to: c, turn: -Math.PI / 2 });
        const resolver = createResolver(host);
        expect(walkedPathOfMove(host, resolver, 1, 1).segments).toEqual([]);
        expect(walkedPathOfMove(host, resolver, 2, 1).segments[0]?.kind).toBe(
            "arc",
        );
    });

    it("a rider in a form that drifts and stretches without turning draws a line", () => {
        const frame: RouteFrame = {
            at: [0, 0],
            to: [5, 2],
            turn: 0,
            scale: [2, 3],
            axis: 0.5,
        };
        // the rider's spot is its home carried to the end, so it stands still in the form
        const A: XY = [3, 1];
        const ca = Math.cos(0.5);
        const sa = Math.sin(0.5);
        const u = (ca * A[0] + sa * A[1]) * 2;
        const w = (-sa * A[0] + ca * A[1]) * 3;
        const B: XY = [5 + ca * u - sa * w, 2 + sa * u + ca * w];
        const host = riders([A], [B], frame);
        const resolver = createResolver(host);
        const path = walkedPathOfMove(host, resolver, 1, 1);
        expect(path.segments.map((s) => s.kind)).toEqual(["line"]);
        expect(worstWalkedGap(path, resolver)).toBeLessThan(1e-9);
    });

    it("any other walk in a frame is points within the tolerance", () => {
        // the pivot drifts while the form turns, and the marcher walks inside it too
        const host = riders([[0, 0]], [[20, 5]], {
            at: [5, 5],
            to: [12, -3],
            turn: 2.4,
            scale: [1.5, 0.5],
            axis: 0.2,
        });
        const resolver = createResolver(host);
        const path = walkedPathOfMove(host, resolver, 1, 1);
        expect(path.segments.map((s) => s.kind)).toEqual(["polyline"]);
        expect(worstWalkedGap(path, resolver)).toBeLessThan(
            WALKED_SAMPLE_TOLERANCE,
        );
    });
});

describe("R-21 riders as exact paths (EP-C)", () => {
    const c: XY = [0, 0];

    it("a fixed-pivot rider's exact path is a true arc, on the resolver at every tick", () => {
        const homes: XY[] = [
            [8, 0],
            [0, 3],
            [-5, -5],
        ];
        for (const turn of [Math.PI / 2, -Math.PI / 2, Math.PI / 3]) {
            const host = riders(
                homes,
                homes.map((h) => turned(c, h, turn)),
                { at: c, to: c, turn },
            );
            const resolver = createResolver(host);
            const moves = exactPathsOf(host, resolver);
            expect(moves).toHaveLength(3);
            for (const move of moves) {
                // one arc, timed by its two ends: the bend of an arc that turns `turn`
                expect(move.path.shapes).toHaveLength(1);
                const shape = move.path.shapes[0]!;
                if (shape.kind !== "arc") throw new Error(`got ${shape.kind}`);
                expect(shape.bend).toBeCloseTo(-Math.tan(turn / 4) / 2, 9);
                expect(move.path.keys).toEqual([
                    { tick: 0, u: 0 },
                    { tick: 8 * TICKS_PER_BEAT, u: 1 },
                ]);
                expect(worstExactGap(move, resolver)).toBeLessThan(1e-9);
            }
        }
    });

    it("450° about a fixed pivot is five arcs", () => {
        const turn = (5 * Math.PI) / 2;
        const A: XY = [0, 7];
        const host = riders([A], [turned(c, A, turn)], { at: c, to: c, turn });
        const resolver = createResolver(host);
        const [move] = exactPathsOf(host, resolver);
        expect(move!.path.shapes.map((s) => s.kind)).toEqual(
            Array(5).fill("arc"),
        );
        expect(worstExactGap(move!, resolver)).toBeLessThan(1e-9);
    });

    it("a walk in a moving frame stays within the tolerance at every tick", () => {
        const host = riders(
            [
                [0, 0],
                [4, 9],
            ],
            [
                [20, 5],
                [-6, 3],
            ],
            { at: [5, 5], to: [12, -3], turn: -3.5, scale: [2, 2] },
        );
        const resolver = createResolver(host);
        const moves = exactPathsOf(host, resolver);
        expect(moves).toHaveLength(2);
        for (const move of moves)
            expect(worstExactGap(move, resolver)).toBeLessThan(
                EXACT_DEFAULT_TOLERANCE,
            );
    });
});

describe("random shows with frames, exported (R-20, EP-C)", () => {
    const SEEDS = 24;

    it(`${SEEDS} shows: walked paths and exact paths stay on the resolver`, () => {
        let shows = 0;
        let moves = 0;
        for (let seed = 1; seed <= SEEDS; seed++) {
            const host = framedShow(seed);
            let resolver: Resolver;
            try {
                resolver = createResolver(host);
                resolver.warmAll();
            } catch {
                continue;
            }
            shows++;
            const edges = Object.values(host.transitions).flatMap((t) => [
                t.start,
                t.end,
            ]);
            const lo = Math.min(...edges) - 1;
            const hi = Math.max(...edges) + 1;
            for (const id of resolver.marcherIds()) {
                const path = walkedPath(host, resolver, id, lo, hi);
                path.segments.forEach((s, i) => {
                    if (s.kind === "arc")
                        expect(Math.abs(s.sweep)).toBeLessThanOrEqual(
                            Math.PI / 2 + 1e-9,
                        );
                    if (i > 0)
                        expect(
                            d2(path.segments[i - 1]!.to, s.from),
                            `show ${seed} M${id}: segment ${i} joins the last`,
                        ).toBeLessThan(1e-6);
                });
                expect(
                    worstWalkedGap(path, resolver),
                    `show ${seed} M${id}`,
                ).toBeLessThan(WALKED_SAMPLE_TOLERANCE);
            }
            for (const move of exactPathsOf(host, resolver)) {
                moves++;
                expect(
                    worstExactGap(move, resolver),
                    `show ${seed} M${move.marcherId} in ${move.transitionId}`,
                ).toBeLessThan(EXACT_DEFAULT_TOLERANCE);
            }
        }
        expect(shows).toBeGreaterThan(SEEDS / 2);
        expect(moves).toBeGreaterThan(SEEDS);
    }, 300_000);
});
