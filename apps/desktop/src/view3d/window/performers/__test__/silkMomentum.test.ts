// @vitest-environment node
/**
 * The silks with momentum (trial; `silkMomentum.ts`), played by the window's
 * own parts over the real clips: `silkStage.ts`. What is asked of them is
 * asked of the drawn surface, frame by frame at 60 a second.
 */
import * as THREE from "three";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildCountClock } from "@/view3d/core/marchers/countClock";
import { SILK_GRID } from "@/view3d/core/instruments/silkWave";
import {
    SilkStage,
    flagLook,
    type StageAssets,
    type StageCue,
    type StageOptions,
} from "./silkStage";
import { stageAssets } from "./silkStageAssets";
import { FRAME, flyWay, gridOf, measure, settle } from "./silkMeasures";

const DEG = 180 / Math.PI;
/** Meters a count at 120 bpm: an 8 to 5 step. */
const STEP = 0.57;
const forward = (k: number) => [0, STEP * k] as const;

let assets: StageAssets;
const stages: SilkStage[] = [];
beforeAll(async () => {
    assets = await stageAssets();
});
afterEach(() => {
    for (const s of stages.splice(0)) s.dispose();
});
function stageOf(o: Omit<StageOptions, "assets">): SilkStage {
    const s = new SilkStage({ assets, ...o });
    stages.push(s);
    return s;
}

const move = (
    value: string,
    to = 12,
    settings: StageCue["settings"] = {},
): StageCue[] => [{ from: 8, to, value, settings }];
const into = (value: string): StageCue[] => [
    { from: 7, to: 8, value, kind: "lasting" },
];
const MOVES: Record<string, StageCue[]> = {
    flatRight: into("flatRight"),
    flatLeft: into("flatLeft"),
    slam: into("slam"),
    dropSpin: move("dropSpin"),
    doubleTime: move("doubleTime"),
    cone: move("cone"),
    carve: move("carve"),
    flutter: move("flutter"),
    pop: move("pop", 10),
    single: move("toss", 11, { turns: 1 }),
    double: move("toss", 12, { turns: 2 }),
    triple: move("toss", 13, { turns: 3 }),
    quad: move("toss", 14, { turns: 4 }),
    toss45: move("toss45"),
    parallel: move("parallelToss", 12, { turns: 2 }),
};
const POSITIONS = [
    "flatRight",
    "flatLeft",
    "slam",
    "leftAngle",
    "rightAngle",
    "frontAngle",
    "backAngle",
    "leftShoulder",
    "overheadFlat",
];

/** The documented turn bars, degrees a frame: through a stop, and elsewhere. */
const STOP = 15;
const AIR = 20;
const OWN_BAR: Record<string, number> = { doubleTime: 22.5, cone: 20.5 };
/**
 * Where the pole itself turns faster than a bar (up to 33 degrees a frame)
 * right over its own silk, and the cloth follows: what it takes there. Out
 * of a slam, marching, the silk lies back along the turf: a drop spin takes
 * its pole away from it at 33 and a flutter at 31, and a pop swings the
 * pole's tip over it at the bar itself (15.2).
 */
const FAST_POLE: Record<string, number> = {
    "slam dropSpin air": 35,
    "slam flutter air": 22,
    "overheadFlat pop prep": 18,
    "slam pop prep": 24,
};

/**
 * A toss comes down over the hand raised to catch it, and the cloth catches
 * on it: for how many frames its fingers are through the cloth.
 */
const ON_ARM: Record<string, number> = { toss45: 9, triple: 1 };

/** Every part of `name` from `start` along `path` that turns faster than its bar, or has cloth in the body. */
function faults(name: string, start: string, path: StageOptions["path"]) {
    const stage = stageOf({ cues: MOVES[name], start, path });
    const e = stage.events.find(
        (x) => ("work" in x && x.work) || ("fromState" in x && x.fromState),
    ) as (typeof stage.events)[number] & { work?: { release?: number } };
    if (!e) return [];
    const release = e.work?.release ?? e.from;
    const out: string[] = [];
    for (const [part, from, to] of [
        ["prep", Math.min(e.from - 0.25, release), release],
        ["air", release, e.to - 0.25],
        ["catch", e.to - 0.25, e.to + 2],
    ] as const) {
        if (to <= from) continue;
        const m = measure(stage, from, to);
        const bar =
            FAST_POLE[`${start} ${name} ${part}`] ??
            (part === "air" && e.work ? (OWN_BAR[name] ?? AIR) : STOP);
        const where = `${start} ${name} ${part}`;
        if (m.turn > bar)
            out.push(`${where}: ${m.turn.toFixed(1)} at ${m.turnAt}`);
        // (a point or two for a frame where the neck meets the shoulders)
        if (m.inside > 3) out.push(`${where}: ${m.inside} in the body`);
        if (m.arm > (ON_ARM[name] ?? 0))
            out.push(`${where}: an arm through it ${m.arm} frames`);
        if (m.longest > 1.12)
            out.push(`${where}: drawn out to ${m.longest.toFixed(2)}`);
        if (m.flips > 0) out.push(`${where}: crosses its pole`);
        if (m.lowest < 0.02) out.push(`${where}: ${m.lowest} over the ground`);
    }
    stage.dispose();
    stages.splice(stages.indexOf(stage), 1);
    return out;
}

const points = (stage: SilkStage, i = 0) =>
    gridOf(stage.silk(i), 4).flatMap((strip) =>
        strip.flatMap((p) => p.toArray()),
    );

describe("a silk with momentum", () => {
    it("is the same at a count however it got there", () => {
        // 120, a push to 150 in the middle of the move, then 90
        const bpm = (k: number) => (k < 10 ? 120 : k < 13 ? 150 : 90);
        let t = 0;
        const clock = buildCountClock(
            Array.from({ length: 24 }, (_, k) => {
                const beat = { timestamp: t, duration: 60 / bpm(k) };
                t += beat.duration;
                return beat;
            }),
        );
        for (const quality of ["high", "low"] as const) {
            const o = {
                quality,
                clock,
                cues: MOVES.double,
                path: (k: number) => [0, k < 11 ? 0 : STEP * (k - 11)] as const,
            };
            const played = stageOf(o);
            const seen = new Map<number, number[]>();
            for (let f = 0; f < 480; f++) {
                const c = f * FRAME;
                played.set(c);
                if (f % 37 === 0) seen.set(c, points(played));
            }
            const jumped = stageOf(o);
            const counts = [...seen.keys()].sort(
                (a, b) => ((a * 7919) % 13) - ((b * 7919) % 13),
            );
            for (const c of counts) {
                jumped.set(c);
                expect(points(jumped), `count ${c}`).toEqual(seen.get(c));
            }
        }
    });

    it("swings past a stop, comes back and settles", () => {
        // a drop spin stops with its silk still sailing up: how far above
        // where it comes to rest it gets
        const sails = (stage: SilkStage) => {
            const rise: number[] = [];
            for (let c = 12; c <= 18; c += FRAME) {
                stage.set(c);
                rise.push(Math.asin(flyWay(stage.silk()).y) * DEG);
            }
            return Math.max(...rise) - rise.at(-1)!;
        };
        const stage = stageOf({ cues: MOVES.dropSpin });
        expect(sails(stage)).toBeGreaterThan(20);
        expect(sails(stage)).toBeLessThan(45);
        const { settled } = settle(stage, 12);
        expect(settled).toBeGreaterThan(0.4);
        expect(settled).toBeLessThan(1.1);
        // today's stops dead
        const today = stageOf({ cues: MOVES.dropSpin, momentum: false });
        expect(sails(today)).toBeLessThan(2);
        // flat right's swing dies in the turf, and is settled as soon
        expect(
            settle(stageOf({ cues: MOVES.flatRight }), 8).settled,
        ).toBeLessThan(1);
    });

    it("lets a change run out from the sleeve to the fly", () => {
        const stage = stageOf({ cues: MOVES.dropSpin });
        // how far up each part of the cloth lies from where it comes to
        // rest, as the spin has stopped: the swing past
        const lift = (c: number, u: number) => {
            stage.set(c);
            const s = stage.silk();
            const way = s.point(u + 0.05, 0.5).sub(s.point(u - 0.1, 0.5));
            return Math.asin(way.normalize().y) * DEG;
        };
        const swings = [0.15, 0.4, 0.7, 0.95].map((u) => {
            const rest = lift(18, u);
            const swing = { most: 0, peak: 0, over: 0 };
            for (let c = 11.8; c < 15; c += FRAME) {
                const past = lift(c, u) - rest;
                if (past > swing.most) {
                    swing.most = past;
                    swing.peak = c;
                }
                if (Math.abs(past) > 10) swing.over = c;
            }
            return swing;
        });
        // the swing reaches its top later the farther out it is (the fly's
        // edge is still up from the spin itself), and dies away later
        for (const i of [1, 2])
            expect(swings[i].peak).toBeGreaterThan(swings[i - 1].peak);
        for (const i of [1, 2, 3])
            expect(swings[i].over).toBeGreaterThan(swings[i - 1].over);
        for (const { most } of swings) expect(most).toBeGreaterThan(20);
    });

    it("keeps its turns under the bars and out of the body from carry, every way of going", () => {
        const out: string[] = [];
        const ways: [number, number][] = [
            [0, 0],
            [0, 0.2],
            [0, 0.4],
            [0, 0.6],
            [0, 0.8],
            [0, 1],
            [0, 1.14],
            [0, -1.14],
            [1.14, 0],
            [-1.14, 0],
        ];
        for (const name of Object.keys(MOVES))
            for (const [x, z] of ways)
                out.push(
                    ...faults(name, "up", (k) => [
                        (x / 2) * (k - 8),
                        (z / 2) * (k - 8),
                    ]).map((f) => `${f} (${x}, ${z} m/s)`),
                );
        expect(out).toEqual([]);
    }, 120000);

    it("and from every other position, standing and marching", () => {
        const out: string[] = [];
        for (const start of POSITIONS)
            for (const name of Object.keys(MOVES))
                for (const z of [0, STEP])
                    out.push(
                        ...faults(name, start, (k) => [0, z * (k - 8)]).map(
                            (f) => `${f} (${z} m a count)`,
                        ),
                    );
        expect(out).toEqual([]);
    }, 120000);

    it("and stepping off and halting in the middle of a move", () => {
        const out: string[] = [];
        for (const name of ["dropSpin", "carve", "flutter", "double"])
            for (const [x, z] of [
                [0, STEP],
                [0, -STEP],
                [STEP, 0],
                [-STEP, 0],
            ])
                for (const k0 of [9, 10])
                    for (const halt of [false, true])
                        out.push(
                            ...faults(name, "up", (k) => {
                                const go = halt
                                    ? Math.min(k - k0, 0)
                                    : Math.max(k - k0, 0);
                                return [x * go, z * go];
                            }),
                        );
        expect(out).toEqual([]);
    }, 60000);

    it("goes around its pole as it turns over, and stays open", () => {
        for (const name of [
            "single",
            "double",
            "triple",
            "quad",
            "toss45",
            "parallel",
            "pop",
            "dropSpin",
            "doubleTime",
        ]) {
            const stage = stageOf({ cues: MOVES[name] });
            const m = measure(stage, 7.5, 14.5);
            expect(m.flips, `${name}: over its pole`).toBe(0);
            expect(m.through, `${name}: its pole through it`).toBe(0);
            // never a strip on the pole: most of its cloth is there to see
            expect(m.area, `${name}: cloth shown`).toBeGreaterThan(0.45);
            expect(m.width, `${name}: off its pole`).toBeGreaterThan(0.15);
        }
        // the release the owner saw flip over: the side changes by going around
        const stage = stageOf({ cues: MOVES.double });
        let side: THREE.Vector3 | null = null;
        for (let c = 8.4; c < 9.4; c += FRAME) {
            stage.set(c);
            const s = stage.silk();
            const pole = s.point(0, 1).sub(s.point(0, 0)).normalize();
            const out = s.point(0.3, 0.5).sub(s.point(0, 0.5));
            out.addScaledVector(pole, -out.dot(pole)).normalize();
            if (side) expect(side.angleTo(out) * DEG).toBeLessThan(25);
            side = out;
        }
    });

    it("shows itself to the front all through a flutter, on both sides of it", () => {
        for (const path of [undefined, forward]) {
            const stage = stageOf({ cues: MOVES.flutter, path });
            expect(measure(stage, 8, 12).front).toBeGreaterThan(0.38);
            // the middle of the cloth from its sleeve, side to side
            const sides: number[] = [];
            for (let c = 9; c < 11.7; c += FRAME) {
                stage.set(c);
                const s = stage.silk();
                sides.push(s.point(0.5, 0.5).x - s.point(0, 0.5).x);
            }
            expect(Math.min(...sides)).toBeLessThan(-0.35);
            expect(Math.max(...sides)).toBeGreaterThan(0.35);
        }
        // out of the front angle the pole points at them: less to see
        expect(
            measure(
                stageOf({ start: "frontAngle", cues: MOVES.flutter }),
                8,
                12,
            ).front,
        ).toBeGreaterThan(0.25);
    });

    it("stays open through a double time", () => {
        for (const path of [undefined, forward]) {
            const m = measure(stageOf({ cues: MOVES.doubleTime, path }), 8, 12);
            expect(m.front).toBeGreaterThan(0.4);
            expect(m.area).toBeGreaterThan(0.6);
        }
    });

    it("falls down its pole in a still carry, its top corner pinned and its print still there to see", () => {
        for (const quality of ["high", "low"] as const) {
            const stage = stageOf({ quality });
            stage.set(16);
            const s = stage.silk();
            const below = (v: number) =>
                -Math.asin(s.point(1, v).sub(s.point(0, v)).normalize().y) *
                DEG;
            for (const v of [0.5, 1]) {
                expect(below(v), quality).toBeGreaterThan(45);
                expect(below(v), quality).toBeLessThan(70);
            }
            expect(measure(stage, 16, 16).front, quality).toBeGreaterThan(0.45);
            // at rest: it doesn't creep
            expect(measure(stage, 14, 18).turn, quality).toBeLessThan(0.5);
        }
    });

    it("hangs down its pole's low side in every flat and angle", () => {
        for (const start of ["flatRight", "flatLeft", "slam", "leftAngle"]) {
            const stage = stageOf({ start });
            stage.set(20);
            expect(flyWay(stage.silk()).y, start).toBeLessThan(-0.6);
        }
    });

    it("doesn't kick up over its pole as a flutter comes back to a flat", () => {
        for (const start of ["flatRight", "slam"]) {
            const stage = stageOf({ start, cues: MOVES.flutter });
            // the pole drops away from under the cloth as it comes down, so
            // the fly is over it for a moment; but it only falls from there
            let lowest = Infinity;
            for (let c = 12; c < 15; c += FRAME) {
                stage.set(c);
                const s = stage.silk();
                const fly = s.point(1, 0.5).y;
                expect(fly - lowest, `${start} at ${c}`).toBeLessThan(0.1);
                if (c > 12.3)
                    expect(fly, `${start} at ${c}`).toBeLessThan(
                        s.point(0, 0.5).y,
                    );
                lowest = Math.min(lowest, fly);
            }
        }
    });

    it("doesn't take an arm through it as a carve comes out of the overhead flat", () => {
        for (const path of [undefined, forward]) {
            const stage = stageOf({
                start: "overheadFlat",
                cues: MOVES.carve,
                path,
            });
            expect(measure(stage, 7, 14).arm).toBe(0);
        }
    });

    it("stays off a performer marching to their right in carry, stepping off and halting", () => {
        for (const path of [
            (k: number) => [-STEP * k, 0] as const,
            (k: number) => [-STEP * Math.max(k - 8, 0), 0] as const,
            (k: number) => [-STEP * Math.min(k - 8, 0), 0] as const,
        ]) {
            const m = measure(stageOf({ path }), 5, 12);
            expect(m.inside).toBe(0);
            expect(m.turn).toBeLessThan(5);
        }
    });

    it("doesn't move for a pause", () => {
        for (const name of ["flatRight", "dropSpin", "double", "carve"])
            for (const path of [undefined, forward]) {
                const stage = stageOf({ cues: MOVES[name], path });
                for (const c of [7.6, 8.9, 10.3, 12.2]) {
                    stage.set(c);
                    const playing = flyWay(stage.silk());
                    stage.set(c, true);
                    const paused = flyWay(stage.silk());
                    expect(playing.angleTo(paused) * DEG).toBeLessThan(3);
                }
            }
    });

    it("starts a show at rest, however it starts", () => {
        const stage = stageOf({ path: forward });
        for (let c = 0; c < 1; c += FRAME) {
            stage.set(c);
            for (const x of points(stage)) expect(x).toBeTypeOf("number");
            expect(points(stage).every(Number.isFinite)).toBe(true);
        }
        expect(measure(stage, 0, 3).turn).toBeLessThan(4);
    });

    it("takes a flag just picked up as held all along", () => {
        const up = stageOf({});
        const hold = up.events[0];
        const flat = stageOf({ start: "flatRight" }).events[0];
        const held = { ...hold, family: "flag", held: 0 } as const;
        const picked = stageOf({
            events: [
                { ...flat, family: "flag", held: 1, from: 0, to: 8 },
                { ...held, from: 8 },
            ] as unknown as StageOptions["events"],
        });
        for (const c of [8.05, 8.5, 9]) {
            up.set(c);
            picked.set(c);
            const was = points(up);
            points(picked).forEach((x, i) => expect(x).toBeCloseTo(was[i], 5));
        }
    });
});

/** A made-up pole: from its hoist's top, the way up it and toward its fly. */
function poleAt(top: number[], up: number[], fly: number[]): THREE.Matrix4 {
    const y = new THREE.Vector3(...up).normalize();
    const x = new THREE.Vector3(...fly);
    x.addScaledVector(y, -x.dot(y)).normalize();
    return new THREE.Matrix4()
        .makeBasis(x, y, x.clone().cross(y))
        .setPosition(new THREE.Vector3(...top));
}
/** A pole going from one place to another and back, `n` counts each way. */
function between(n: number, a: number[][], b: number[][]) {
    const way = (t: number) => THREE.MathUtils.smoothstep(t, 0, n);
    return {
        counts: 20,
        at: (c: number) => {
            const t = way(c - 8) - way(c - 9 - n);
            const [top, up, fly] = a.map((v, i) =>
                v.map((x, k) => x + t * (b[i][k] - x)),
            );
            return poleAt(top, up, fly);
        },
    };
}

describe("a silk with momentum against its performer", () => {
    const forced = (
        n: number,
    ): Record<string, Omit<StageOptions, "assets">> => ({
        "behind the back": {
            pole: between(
                n,
                [
                    [-0.75, 1.35, -0.95],
                    [-1, 0.1, 0],
                    [-0.3, -1, -0.2],
                ],
                [
                    [-0.75, 1.35, -0.26],
                    [-1, 0.1, 0],
                    [-0.3, -1, 0.1],
                ],
            ),
        },
        "tight across the chest": {
            pole: between(
                n,
                [
                    [-0.7, 1.75, 0.3],
                    [0, 1, 0],
                    [-1, 0, 0],
                ],
                [
                    [0.45, 1.75, 0.3],
                    [0.25, 1, 0],
                    [-1, 0, 0],
                ],
            ),
        },
        // overhead and level, let down behind their neck
        "down behind the shoulders": {
            pole: between(
                n,
                [
                    [-0.8, 2.3, -0.1],
                    [-1, 0, 0],
                    [0, -0.2, 1],
                ],
                [
                    [-0.8, 1.62, -0.2],
                    [-1, 0, 0],
                    [0, -0.2, 1],
                ],
            ),
        },
        // level and in front, let down over their left arm and shoulder
        "down over an arm": {
            pole: between(
                n,
                [
                    [0.2, 2.5, 0.45],
                    [-1, 0, 0],
                    [0, -1, -0.4],
                ],
                [
                    [0.2, 1.9, -0.15],
                    [-1, 0, 0],
                    [0, -1, 0.2],
                ],
            ),
        },
        "a turn toward the cloth": {
            heading: (k) => 2 * Math.PI * Math.min(Math.max((k - 8) / n, 0), 1),
        },
        "a turn away from it": {
            heading: (k) =>
                -2 * Math.PI * Math.min(Math.max((k - 8) / n, 0), 1),
        },
        "marching into it": {
            pole: {
                counts: 20,
                at: () => poleAt([0, 1.75, 0.42], [0, 1, 0], [-0.2, 0, -1]),
            },
            path: (k) => [0, (STEP / n) * Math.max(k - 8, 0)],
        },
    });

    it.each([4, 2, 1])(
        "goes around them, and comes away, over %i counts",
        (n) => {
            for (const [name, o] of Object.entries(forced(n))) {
                const m = measure(stageOf(o), 7.5, 17);
                expect(m.inside, `${name}: in the body`).toBe(0);
                expect(m.arm, `${name}: an arm through it`).toBe(0);
                // no jump from one side of them to the other
                expect(
                    m.step,
                    `${name}: a corner's way in a frame`,
                ).toBeLessThan(0.25);
                expect(m.turn, `${name}: turn`).toBeLessThan(15);
                // neither cut short nor drawn out
                expect(m.longest, `${name}: length`).toBeLessThan(1.12);
                // (a still silk falls down its pole, as narrow as it is steep)
                expect(m.area, `${name}: cloth open`).toBeGreaterThan(
                    name === "marching into it" ? 0.5 : 0.6,
                );
            }
        },
    );

    /** How far ahead of its pole the fly is, m, over the counts `from` to `to`: the most. */
    const ahead = (stage: SilkStage, from: number, to: number) => {
        let most = -Infinity;
        for (let c = from; c < to; c += 4 * FRAME) {
            stage.set(c);
            const s = stage.silk();
            most = Math.max(most, s.point(1, 0.5).z - s.point(0, 0.5).z);
        }
        return most;
    };
    /** Stepping off at count 8 and halting at 14, at `pace` m/s at 120. */
    const stepOff = (pace: number) => (k: number) =>
        [0, (pace / 2) * (Math.min(Math.max(k, 8), 14) - 8)] as const;

    it.each([0.3, 0.57, 1.143])(
        "is laid back against them by the air as they march into it at %d m/s, all on one side",
        (pace) => {
            const { pole } = forced(1)["marching into it"];
            const stage = stageOf({ pole, path: stepOff(pace) });
            const rest = ahead(stage, 5, 6);
            const marching = ahead(stage, 10, 13);
            expect(rest).toBeGreaterThan(0.5);
            expect(marching).toBeLessThan(pace > 0.5 ? -0.1 : 0.15);
            // and the swing back as they halt ends where it hung
            expect(ahead(stage, 17, 18)).toBeCloseTo(rest, 1);
            const m = measure(stage, 6, 18);
            expect(m.inside).toBe(0);
            expect(m.arm).toBe(0);
            expect(m.turn).toBeLessThan(8);
            for (let c = 6; c < 18; c += 4 * FRAME) {
                stage.set(c);
                const s = stage.silk();
                expect(s.point(1, 0.5).x - s.point(0, 0.5).x).toBeLessThan(
                    -0.1,
                );
            }
        },
    );

    it("never flies farther ahead of a pole held still the faster they march", () => {
        for (const start of [undefined, ...POSITIONS]) {
            // (the front angle leans its pole ahead, and its silk off it)
            if (start === "frontAngle") continue;
            const far = [0, 0.3, 0.57, 1.143].map((pace) =>
                ahead(stageOf({ start, path: stepOff(pace) }), 10.5, 13),
            );
            for (let i = 1; i < far.length; i++)
                expect(far[i], `${start} ${i}`).toBeLessThan(far[i - 1] + 0.02);
            expect(far[3], `${start}`).toBeLessThan(0);
        }
    });
});

describe("a silk with momentum over the ground", () => {
    it.each(["high", "low"] as const)(
        "draws no vertex below it at %s quality, so no triangle either",
        (quality) => {
            for (const look of [flagLook(), flagLook("swingFlag")])
                for (const name of [
                    "flatRight",
                    "flatLeft",
                    "slam",
                    "dropSpin",
                    "carve",
                    "double",
                ])
                    for (const path of [undefined, forward]) {
                        const stage = stageOf({
                            look,
                            quality,
                            cues: MOVES[name],
                            path,
                        });
                        const { fly, header } = SILK_GRID[quality];
                        let lowest = Infinity;
                        for (let c = 7; c < 14; c += 4 * FRAME) {
                            stage.set(c);
                            const s = stage.silk();
                            for (let i = 0; i <= fly; i++)
                                for (let j = 0; j <= header; j++)
                                    lowest = Math.min(
                                        lowest,
                                        s.point(i / fly, j / header).y,
                                    );
                        }
                        // not stopped there by the shader: it lies above it
                        expect(lowest, name).toBeGreaterThan(0.02);
                    }
        },
        60000,
    );

    it("lies out along it at its whole length where it is longer than the drop", () => {
        const stage = stageOf({ start: "flatRight" });
        stage.set(20);
        const s = stage.silk();
        expect(s.point(0, 0.5).y).toBeLessThan(s.fly);
        let long = 0;
        let lying = 0;
        for (let i = 1; i <= 24; i++) {
            const a = s.point((i - 1) / 24, 0.5);
            const b = s.point(i / 24, 0.5);
            long += a.distanceTo(b);
            if (b.y < 0.1) lying += a.distanceTo(b);
        }
        expect(long / s.fly).toBeGreaterThan(0.95);
        expect(long / s.fly).toBeLessThan(1.05);
        expect(lying).toBeGreaterThan(0.1);
    });
});
