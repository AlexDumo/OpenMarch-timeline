/**
 * R-21 frames (spec Appendix N, ADR 0016 amendment of 2026-12-13): a walk rides its route's frame,
 * `push(p, walk(A, pull(B), p))`. The math against independent forms (R-8's arc, a gate turn, a
 * plain line), the ends, splitFrame, validation, the follow-the-leader trail branch, and the
 * cached resolver against the oracle (whose frame math is written separately) on hand-made and
 * random shows, through edits.
 */
import { describe, expect, it } from "vitest";
import { arcPoint, lerp } from "../geom";
import { frameCircle, frameMotion, splitFrame } from "../frame";
import { createOracle } from "../oracle";
import { createCachedResolver } from "../resolver";
import type {
    ChangeBatch,
    RouteFrame,
    RouteGeometry,
    TimelineSnapshot,
    TransitionRow,
    XY,
} from "../types";
import {
    MAX_FRAME_TURN,
    validateRouteFrame,
    validateRouteGeometry,
} from "../validate";
import { arcCentreForm } from "./independentGeometry";
import { beatsOf, clone, expectClosed } from "./resolverHarness";
import { coverageOf, framedShow, randomFrame } from "./frameShows";
import { mulberry32, walkedPathShow } from "./walkedPathShows";

const d2 = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** `x` turned by `a` about `c`, written out by hand */
const turned = (c: XY, x: XY, a: number): XY => [
    c[0] + Math.cos(a) * (x[0] - c[0]) - Math.sin(a) * (x[1] - c[1]),
    c[1] + Math.sin(a) * (x[0] - c[0]) + Math.cos(a) * (x[1] - c[1]),
];

/**
 * One move over beats 0 to 8 (or `end`): marcher `i + 1` walks from `homes[i]` to `spots[i]` on its
 * own lane, whose route has `frame` (none when null), as bean council D1 stores a rider.
 */
function riders(
    homes: readonly XY[],
    spots: readonly XY[],
    frame: RouteFrame | null,
    end = 8,
): TimelineSnapshot {
    return {
        marchers: homes.map((home, i) => ({ id: i + 1, home })),
        transitions: {
            1: {
                id: 1,
                start: 0,
                end,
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
            end,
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
                        ...(frame ? { frame } : {}),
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

/** The resolver and the oracle over `show`, each from its own copy. */
const both = (show: TimelineSnapshot) => ({
    resolver: createCachedResolver(clone(show)),
    oracle: createOracle(clone(show)),
});

/** Progress values across a move, ends and near-ends included. */
const PROGRESS = [
    0,
    1e-12,
    0.01,
    0.1,
    0.125,
    0.25,
    1 / 3,
    0.5,
    0.6,
    0.75,
    0.8,
    0.9,
    0.99,
    1 - 1e-12,
    1,
];

describe("R-21 frame math", () => {
    const frames: RouteFrame[] = [
        { at: [3, 4], to: [3, 4], turn: Math.PI / 2 },
        { at: [-2, 7], to: [10, -1], turn: -2.5 },
        { at: [0, 0], to: [5, 5], turn: 0, scale: [2, 0.5] },
        { at: [1, 2], to: [-3, 6], turn: 5 * (Math.PI / 2), scale: [3, 3] },
        {
            at: [8, -8],
            to: [0, 1],
            turn: -4 * Math.PI,
            scale: [1 / 64, 64],
            axis: 0.7,
        },
    ];

    it("push(p <= 0, x) is x itself, and push(1, ·) and pull undo each other", () => {
        for (const f of frames) {
            const m = frameMotion(f);
            const x: XY = [12.5, -3.25];
            expect(m.push(0, x)).toBe(x);
            expect(m.push(-1, x)).toBe(x);
            for (const y of [
                [0, 0],
                [7, -11],
                [-30, 2.5],
            ] as XY[]) {
                expect(d2(m.push(1, m.pull(y)), y)).toBeLessThan(1e-9);
                expect(d2(m.pull(m.push(1, y)), y)).toBeLessThan(1e-9);
            }
        }
    });

    it("the pivot rides straight from `at` to `to`", () => {
        for (const f of frames) {
            const m = frameMotion(f);
            for (const p of PROGRESS)
                expect(d2(m.push(p, f.at), lerp(f.at, f.to, p))).toBeLessThan(
                    1e-12,
                );
        }
    });

    it("frameCircle names the circle only for a turn about a pivot that stays put", () => {
        expect(frameCircle(frames[0]!, [5, 4], 1e-9)).toEqual({
            center: [3, 4],
            radius: 2,
            startAngle: 0,
        });
        expect(frameCircle(frames[0]!, [3, 4], 1e-9)).toBeNull(); // the pivot itself
        expect(frameCircle(frames[1]!, [5, 4], 1e-9)).toBeNull(); // the pivot moves
        expect(
            frameCircle({ ...frames[0]!, scale: [2, 2] }, [5, 4], 1e-9),
        ).toBeNull(); // it stretches
    });
});

describe("R-21 riders against independent forms", () => {
    it("a quarter turn about a fixed pivot is R-8's arc within 1e-9", () => {
        const c: XY = [10, 5];
        for (const turn of [Math.PI / 2, -Math.PI / 2, 1, -2.2, Math.PI]) {
            const homes: XY[] = [
                [14, 5],
                [10, 1],
                [7, 9],
            ];
            const spots = homes.map((h) => turned(c, h, turn));
            const { resolver, oracle } = both(
                riders(homes, spots, { at: c, to: c, turn }),
            );
            // R-8's bulge for an arc that turns `turn` at its centre (sagitta over chord)
            const k = -Math.tan(turn / 4) / 2;
            homes.forEach((A, i) => {
                const B = spots[i]!;
                for (const p of PROGRESS) {
                    const want = arcPoint(A, B, k, p);
                    expect(
                        d2(resolver.positionAt(i + 1, 8 * p), want),
                        `turn ${turn}, M${i + 1} at p = ${p}`,
                    ).toBeLessThan(1e-9);
                    expect(
                        d2(oracle.positionAt(i + 1, 8 * p), want),
                    ).toBeLessThan(1e-9);
                    // and the textbook centre-and-radius arc
                    expect(
                        d2(
                            resolver.positionAt(i + 1, 8 * p),
                            arcCentreForm(A, B, k, p),
                        ),
                    ).toBeLessThan(1e-9);
                }
            });
        }
    });

    it("a gate turn keeps its pivot member exactly still; the others ride arcs about it", () => {
        // a line of five turned a quarter about its first member's spot
        const homes: XY[] = [0, 2, 4, 6, 8].map((x): XY => [x, 0]);
        const pivot = homes[0]!;
        const turn = Math.PI / 2;
        const spots = homes.map((h) => turned(pivot, h, turn));
        spots[0] = pivot;
        const { resolver, oracle } = both(
            riders(homes, spots, { at: pivot, to: pivot, turn }),
        );
        for (let b = -1; b <= 9; b += 0.125) {
            expect(resolver.positionAt(1, b)).toEqual(pivot);
            expect(oracle.positionAt(1, b)).toEqual(pivot);
            for (let i = 1; i < homes.length; i++)
                expect(
                    Math.abs(d2(resolver.positionAt(i + 1, b), pivot) - 2 * i),
                ).toBeLessThan(1e-9);
        }
    });

    it("scale and drift with no turn walk a rider in a straight line", () => {
        const f: RouteFrame = {
            at: [1, 1],
            to: [6, -3],
            turn: 0,
            scale: [2.5, 0.4],
            axis: 0.3,
        };
        const m = frameMotion(f);
        const homes: XY[] = [
            [4, 4],
            [-3, 0],
            [1, 1],
        ];
        // each rider keeps its place in the form: its spot is its home carried to the end
        const spots = homes.map((h) => m.push(1, h));
        const { resolver, oracle } = both(riders(homes, spots, f));
        homes.forEach((A, i) => {
            for (const p of PROGRESS) {
                const want = lerp(A, spots[i]!, p);
                expect(
                    d2(resolver.positionAt(i + 1, 8 * p), want),
                ).toBeLessThan(1e-9);
                expect(d2(oracle.positionAt(i + 1, 8 * p), want)).toBeLessThan(
                    1e-9,
                );
            }
        });
    });

    it("450° goes round once and a quarter at an even rate", () => {
        const c: XY = [0, 0];
        const turn = (5 * Math.PI) / 2;
        const A: XY = [6, 0];
        const B = turned(c, A, turn);
        const { resolver, oracle } = both(
            riders([A], [B], { at: c, to: c, turn }),
        );
        for (const p of PROGRESS) {
            const want = turned(c, A, turn * p);
            expect(d2(resolver.positionAt(1, 8 * p), want)).toBeLessThan(1e-9);
            expect(d2(oracle.positionAt(1, 8 * p), want)).toBeLessThan(1e-9);
        }
        // once round at p = 0.8: back where it started
        expect(d2(resolver.positionAt(1, 6.4), A)).toBeLessThan(1e-9);
        expect(validateRouteFrame({ at: c, to: c, turn }).ok).toBe(true);
    });

    it("both ends are the stored spots exactly, whatever the frame", () => {
        const homes: XY[] = [
            [3.1, -7.7],
            [0.1, 0.2],
        ];
        const spots: XY[] = [
            [-9.3, 4.4],
            [12.25, 1 / 3],
        ];
        for (const frame of [
            { at: [1, 1], to: [-4, 9], turn: 3.3 },
            {
                at: [0, 0],
                to: [0.5, 0.25],
                turn: -MAX_FRAME_TURN,
                scale: [0.2, 7],
                axis: -1.1,
            },
        ] as RouteFrame[]) {
            const show = riders(homes, spots, frame);
            const { resolver, oracle } = both(show);
            for (const r of [resolver, oracle])
                homes.forEach((A, i) => {
                    expect(r.positionAt(i + 1, 0)).toEqual(A);
                    expect(r.positionAt(i + 1, -3)).toEqual(A);
                    expect(r.positionAt(i + 1, 8)).toEqual(spots[i]);
                    expect(r.positionAt(i + 1, 30)).toEqual(spots[i]);
                    // and the walk closes on them
                    expect(
                        d2(r.positionAt(i + 1, 8 - 1e-9), spots[i]!),
                    ).toBeLessThan(1e-6);
                    expect(d2(r.positionAt(i + 1, 1e-9), A)).toBeLessThan(1e-6);
                });
        }
    });

    it("an exact-path lane walks inside the frame: push(p, exact.at(A, pull(B), p))", () => {
        const frame: RouteFrame = {
            at: [5, 5],
            to: [8, 2],
            turn: 1.2,
            scale: [1.5, 1.5],
        };
        const m = frameMotion(frame);
        const show = riders([[0, 0]], [[20, 5]], frame);
        const pulled = m.pull([20, 5]);
        show.routes![1] = {
            geometry: {
                v: 1,
                from: [0, 0],
                to: pulled,
                points: [],
                frame,
            },
            exact: {
                v: 1,
                from: [0, 0],
                shapes: [{ kind: "arc", to: pulled, bend: 0.4 }],
                keys: [
                    { tick: 0, u: 0 },
                    { tick: 3840, u: 1 },
                ],
            },
        };
        const plain = riders([[0, 0]], [pulled], null);
        plain.routes![1] = {
            ...show.routes![1]!,
            geometry: { v: 1, from: [0, 0], to: pulled, points: [] },
        };
        const { resolver, oracle } = both(show);
        const unframed = createCachedResolver(plain);
        for (const p of PROGRESS.slice(1, -1)) {
            const want = m.push(p, unframed.positionAt(1, 8 * p));
            expect(d2(resolver.positionAt(1, 8 * p), want)).toBeLessThan(1e-9);
            expect(d2(oracle.positionAt(1, 8 * p), want)).toBeLessThan(1e-9);
        }
    });

    it("a join or resume on a frame lane walks straight, as on any lane", () => {
        const f: RouteFrame = { at: [0, 0], to: [0, 0], turn: Math.PI };
        const show = riders([[4, 0]], [[-4, 0]], f);
        // marcher 2 joins the move at beat 4 on the same slot from a higher layer's row
        show.marchers.push({ id: 2, home: [0, 10] });
        show.assignments.push({
            id: 2,
            marcher: 2,
            transition: 1,
            slot: 0,
            start: 4,
            end: 8,
            layer: 1,
        });
        const { resolver, oracle } = both(show);
        for (const r of [resolver, oracle])
            for (const b of [4, 5, 6, 7, 8])
                expect(
                    d2(r.positionAt(2, b), lerp([0, 10], [-4, 0], (b - 4) / 4)),
                ).toBeLessThan(1e-12);
    });
});

describe("splitFrame", () => {
    const cases: RouteFrame[] = [
        { at: [2, 3], to: [2, 3], turn: Math.PI / 2 },
        { at: [0, 0], to: [10, 4], turn: -1.7 },
        { at: [1, -1], to: [-6, 2], turn: 2.9, scale: [2, 2] },
        {
            at: [4, 4],
            to: [1, 9],
            turn: 5 * (Math.PI / 2),
            scale: [3, 0.25],
            axis: 0.4,
        },
        {
            at: [-3, 2],
            to: [6, 6],
            turn: -MAX_FRAME_TURN,
            scale: [1 / 64, 64],
            axis: -2.9,
        },
        { at: [0, 0], to: [3, 3], turn: 0, scale: [0.5, 1.5] },
    ];

    it("its halves are valid frames, and refuses a share outside (0, 1)", () => {
        for (const f of cases)
            for (const s of [0.01, 0.3, 0.5, 0.99]) {
                const [a, b] = splitFrame(f, s);
                expect(validateRouteFrame(a)).toEqual({ ok: true });
                expect(validateRouteFrame(b)).toEqual({ ok: true });
            }
        for (const s of [0, 1, -0.5, 2, Number.NaN])
            expect(() => splitFrame(cases[0]!, s)).toThrow(RangeError);
    });

    it("the first half's push(u) is the whole frame's push(s·u)", () => {
        for (const f of cases)
            for (const s of [0.25, 0.5, 0.8]) {
                const whole = frameMotion(f);
                const first = frameMotion(splitFrame(f, s)[0]);
                for (const u of [0.1, 0.5, 0.9, 1])
                    for (const x of [
                        [7, -2],
                        [0, 0],
                        [-5, 11],
                    ] as XY[])
                        expect(
                            d2(first.push(u, x), whole.push(s * u, x)),
                        ).toBeLessThan(1e-9);
            }
    });

    it("cut at a count, the two halves replay the whole move", () => {
        // homes and spots that are NOT riders, so the walk inside the frame is a real line
        const homes: XY[] = [
            [0, 0],
            [5, -2],
            [9, 9],
        ];
        const spots: XY[] = [
            [12, 3],
            [-4, 6],
            [9, 9],
        ];
        for (const f of cases)
            for (const cut of [1, 3, 4, 6, 7]) {
                const s = cut / 8;
                const whole = createCachedResolver(riders(homes, spots, f));
                const [f1, f2] = splitFrame(f, s);
                const mid = homes.map((_, i) => whole.positionAt(i + 1, cut));
                const n = homes.length;
                // the move split at `cut`: the first half ends where the whole is then
                const parts: TimelineSnapshot = {
                    marchers: homes.map((home, i) => ({ id: i + 1, home })),
                    transitions: {
                        1: { ...move(1, 0, cut, mid), slots: n },
                        2: { ...move(2, cut, 8, spots), slots: n },
                    },
                    assignments: homes.flatMap((_, i) => [
                        {
                            id: 2 * i + 1,
                            marcher: i + 1,
                            transition: 1,
                            slot: i,
                            start: 0,
                            end: cut,
                            layer: 0,
                        },
                        {
                            id: 2 * i + 2,
                            marcher: i + 1,
                            transition: 2,
                            slot: i,
                            start: cut,
                            end: 8,
                            layer: 0,
                        },
                    ]),
                    routes: Object.fromEntries(
                        homes.flatMap((h, i) => [
                            [10 + i, { geometry: geometry(h, mid[i]!, f1) }],
                            [
                                20 + i,
                                { geometry: geometry(mid[i]!, spots[i]!, f2) },
                            ],
                        ]),
                    ),
                    lanes: Object.fromEntries(
                        homes.flatMap((_, i) => [
                            [
                                10 + i,
                                {
                                    transition: 1,
                                    slot: i,
                                    route: 10 + i,
                                    offset: null,
                                },
                            ],
                            [
                                20 + i,
                                {
                                    transition: 2,
                                    slot: i,
                                    route: 20 + i,
                                    offset: null,
                                },
                            ],
                        ]),
                    ),
                };
                const { resolver, oracle } = both(parts);
                for (let b = 0; b <= 8; b += 0.125)
                    homes.forEach((_, i) => {
                        const want = whole.positionAt(i + 1, b);
                        const what = `${JSON.stringify(f)} cut at ${cut}, M${i + 1} at ${b}`;
                        expect(
                            d2(resolver.positionAt(i + 1, b), want),
                            what,
                        ).toBeLessThan(1e-9);
                        expect(
                            d2(oracle.positionAt(i + 1, b), want),
                            what,
                        ).toBeLessThan(1e-9);
                    });
            }
    });
});

function move(
    id: number,
    start: number,
    end: number,
    points: XY[],
): TransitionRow {
    return {
        id,
        start,
        end,
        points,
        slots: points.length,
        style: "direct",
        order: "inherit",
        params: null,
    };
}

function geometry(from: XY, to: XY, frame?: RouteFrame): RouteGeometry {
    return { v: 1, from, to, points: [], ...(frame ? { frame } : {}) };
}

describe("validation (R-21)", () => {
    const good: RouteFrame = {
        at: [0, 0],
        to: [1, 2],
        turn: 1,
        scale: [2, 0.5],
        axis: 0.3,
    };
    const codes = (v: unknown) => {
        const r = validateRouteFrame(v);
        return r.ok ? [] : r.errors.map((e) => e.path);
    };

    it("accepts frames within the limits, at the limits too", () => {
        expect(codes(good)).toEqual([]);
        expect(codes({ at: [0, 0], to: [0, 0], turn: 0 })).toEqual([]);
        expect(codes({ ...good, turn: 4 * Math.PI })).toEqual([]);
        expect(codes({ ...good, turn: -4 * Math.PI })).toEqual([]);
        expect(codes({ ...good, scale: [1 / 64, 64] })).toEqual([]);
        expect(codes({ ...good, axis: -2 * Math.PI })).toEqual([]);
        expect(
            validateRouteGeometry({
                v: 1,
                from: [0, 0],
                to: [1, 1],
                points: [],
                frame: good,
            }),
        ).toEqual({ ok: true });
    });

    it("refuses turns past 720°, stretches outside [1/64, 64] and anything malformed", () => {
        expect(codes({ ...good, turn: 4 * Math.PI + 1e-9 })).toEqual([
            "frame.turn",
        ]);
        expect(codes({ ...good, turn: Number.POSITIVE_INFINITY })).toEqual([
            "frame.turn",
        ]);
        expect(codes({ ...good, turn: "1" })).toEqual(["frame.turn"]);
        expect(codes({ ...good, scale: [0, 1] })).toEqual(["frame.scale[0]"]);
        expect(codes({ ...good, scale: [1, -2] })).toEqual(["frame.scale[1]"]);
        expect(codes({ ...good, scale: [65, 1] })).toEqual(["frame.scale[0]"]);
        expect(codes({ ...good, scale: [1, 1 / 65] })).toEqual([
            "frame.scale[1]",
        ]);
        expect(codes({ ...good, scale: [2] })).toEqual(["frame.scale"]);
        expect(codes({ ...good, axis: 7 })).toEqual(["frame.axis"]);
        expect(codes({ ...good, at: [Number.NaN, 0] })).toEqual([
            "frame.at[0]",
        ]);
        expect(codes({ ...good, to: [0, 2e6] })).toEqual(["frame.to[1]"]);
        expect(codes({ ...good, pivot: [0, 0] })).toEqual(["frame.pivot"]);
        expect(codes([0, 0])).toEqual(["frame"]);
        const bad = validateRouteGeometry({
            v: 1,
            from: [0, 0],
            to: [1, 1],
            points: [],
            frame: { ...good, turn: 20 },
        });
        expect(bad.ok ? [] : bad.errors.map((e) => [e.code, e.path])).toEqual([
            ["E-R1", "frame.turn"],
        ]);
    });
});

describe("the follow-the-leader trail branch (R-21)", () => {
    /** A line of three follows its trail route to three spots; the route has `frame`. */
    function ftlShow(frame: RouteFrame | null, spots: XY[]): TimelineSnapshot {
        return {
            marchers: [0, 2, 4].map((x, i) => ({
                id: i + 1,
                home: [x, 0] as XY,
            })),
            transitions: {
                1: {
                    ...move(1, 0, 8, spots),
                    style: "follow_the_leader",
                    params: { waypoints: [] },
                    route: 1,
                },
            },
            assignments: [0, 1, 2].map((i) => ({
                id: i + 1,
                marcher: i + 1,
                transition: 1,
                slot: i,
                start: 0,
                end: 8,
                layer: 0,
            })),
            routes: {
                1: {
                    geometry: {
                        v: 1,
                        from: [4, 0],
                        to: spots[0]!,
                        points: [{ id: "a", at: [6, 5] }],
                        ...(frame ? { frame } : {}),
                    },
                },
            },
        };
    }
    const spots: XY[] = [
        [10, 10],
        [10, 13],
        [10, 16],
    ];

    it("a trail that only drifts is the trail to the spots less the drift, plus its share of it", () => {
        const drift: XY = [3, -2];
        const frame: RouteFrame = { at: [0, 0], to: drift, turn: 0 };
        const { resolver, oracle } = both(ftlShow(frame, spots));
        const pulled = spots.map((s): XY => [s[0] - drift[0], s[1] - drift[1]]);
        const plain = createCachedResolver(ftlShow(null, pulled));
        for (const m of [1, 2, 3])
            for (const p of PROGRESS.slice(1, -1)) {
                const q = plain.positionAt(m, 8 * p);
                const want: XY = [q[0] + drift[0] * p, q[1] + drift[1] * p];
                expect(d2(resolver.positionAt(m, 8 * p), want)).toBeLessThan(
                    1e-9,
                );
                expect(d2(oracle.positionAt(m, 8 * p), want)).toBeLessThan(
                    1e-9,
                );
            }
    });

    it("a turning trail agrees with the oracle and ends exactly on the spots", () => {
        for (const frame of [
            { at: [5, 5], to: [5, 5], turn: Math.PI / 2 },
            { at: [0, 0], to: [4, 4], turn: -2, scale: [1.5, 0.75], axis: 1 },
        ] as RouteFrame[]) {
            const show = ftlShow(frame, spots);
            const { resolver, oracle } = both(show);
            expectClosed(resolver);
            for (const m of [1, 2, 3]) {
                expect(resolver.positionAt(m, 8)).toEqual(spots[m - 1]);
                expect(resolver.positionAt(m, 0)).toEqual(
                    show.marchers[m - 1]!.home,
                );
                for (let b = 0; b <= 8; b += 0.25)
                    expect(
                        d2(resolver.positionAt(m, b), oracle.positionAt(m, b)),
                    ).toBeLessThan(1e-9);
            }
            expect(resolver.ftlEntry(1).targets).toEqual(
                createCachedResolver(ftlShow(null, spots)).ftlEntry(1).targets,
            );
        }
    });
});

// ---------------------------------------------------------------------------
// Random shows with frames: the cached resolver, a fresh build and the oracle agree, through edits
// ---------------------------------------------------------------------------

/** Positions agree with the oracle to 1e-9 of the coordinates' size. */
function expectOracleAgrees(
    resolver: ReturnType<typeof createCachedResolver>,
    host: TimelineSnapshot,
    label: string,
) {
    const oracle = createOracle(clone(host));
    for (const b of beatsOf(host))
        for (const m of resolver.marcherIds()) {
            const p = resolver.positionAt(m, b);
            const q = oracle.positionAt(m, b);
            const size = Math.max(1, Math.abs(q[0]), Math.abs(q[1]));
            expect(
                d2(p, q) / size,
                `${label}: M${m} at ${b}: ${p} vs oracle ${q}`,
            ).toBeLessThan(1e-9);
        }
}

describe("random shows with frames (R-21)", () => {
    const SEEDS = 40;

    it(`${SEEDS} shows: the resolver agrees with the oracle and a fresh build, and stays closed`, () => {
        let checked = 0;
        const covered = { own: 0, group: 0, exact: 0, trail: 0, along: 0 };
        for (let seed = 1; seed <= SEEDS; seed++) {
            const host = framedShow(seed);
            let resolver;
            try {
                resolver = createCachedResolver(clone(host));
                resolver.warmAll();
            } catch {
                continue; // a show the resolver itself rejects (walkedPathShow says some are)
            }
            checked++;
            const c = coverageOf(host);
            for (const k of Object.keys(covered) as (keyof typeof c)[])
                covered[k] += c[k];
            expectClosed(resolver);
            expectOracleAgrees(resolver, host, `show ${seed}`);
        }
        expect(checked).toBeGreaterThan(SEEDS / 2);
        // frames on own paths, group paths, exact paths and trails (ends along too) were walked
        for (const [k, n] of Object.entries(covered))
            expect(n, `framed ${k} walks`).toBeGreaterThan(0);
    });

    it("adding, changing and removing frames through notify() matches a fresh build bit for bit", () => {
        for (let seed = 1; seed <= SEEDS; seed++) {
            const host = walkedPathShow(seed, 100);
            let resolver;
            try {
                // over `host` itself: the resolver reads routes from the host's mirror (10.2)
                resolver = createCachedResolver(host);
                resolver.warmAll();
            } catch {
                continue;
            }
            const R = mulberry32(seed + 1000);
            const ids = Object.keys(host.routes ?? {}).map(Number);
            for (let step = 0; step < 6 && ids.length; step++) {
                const rid = ids[Math.floor(R() * ids.length)]!;
                const before = clone(host.routes![rid]!.geometry);
                const frame = randomFrame(R, 100);
                const after: RouteGeometry = { ...before };
                if (frame) after.frame = frame;
                else delete after.frame;
                host.routes![rid] = { ...host.routes![rid]!, geometry: after };
                const batch: ChangeBatch = {
                    changes: [
                        {
                            table: "routes",
                            rowId: rid,
                            before: { id: rid, geometry: before },
                            after: { id: rid, geometry: clone(after) },
                        },
                    ],
                };
                resolver.notify(batch);
                expectClosed(resolver);
                const fresh = createCachedResolver(clone(host));
                for (const b of beatsOf(host))
                    for (const m of fresh.marcherIds())
                        expect(
                            resolver.positionAt(m, b),
                            `seed ${seed} step ${step}: M${m} at ${b}`,
                        ).toEqual(fresh.positionAt(m, b));
            }
            expectOracleAgrees(resolver, host, `seed ${seed} after edits`);
        }
    }, 60_000); // 40 shows with a fresh build per edit: about 9 s on a CI runner, past the default 5 s
});
