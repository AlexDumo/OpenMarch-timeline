// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    SILK_BODY,
    SILK_FIGURE,
    SILK_CUT_SAMPLES,
    SILK_GRID,
    SILK_LIFT_SPEED,
    SILK_PHYSICS,
    SILK_WAVE,
    SILK_WAVE_SHADER,
    silkPhases,
    silkPoint,
    silkRestDrive,
    silkHang,
    silkStreams,
    silkClear,
    type SilkDriveInput,
    silkCutIndex,
    silkCutProfile,
    silkCutProfiles,
    silkGround,
    silkPlanar,
    silkSeed,
    type SilkWaveInput,
} from "../silkWave";
import { curveCutPath, silkCutShape } from "../../sizes/silkCuts";
import { SILK_SHAPE_IDS } from "../../sizes/silkShapes";

const SIX_FT: SilkWaveInput = {
    fly: 1.37,
    header: 0.9,
    mirror: 1,
    wavePhase: 0,
    bellyPhase: 0,
};
const { reads: READS, readStep: STEP, streams: STREAMS } = SILK_PHYSICS;

/** A drive from where the hoist's top and bottom were `t` seconds ago, in the silk frame as it is now. */
const history = (
    top: (t: number) => number[],
    bottom: (t: number) => number[],
    down = [0, -1, 0],
): SilkDriveInput => ({
    tops: Array.from({ length: READS }, (_, j) => top((j + 1) * STEP)),
    bottoms: Array.from({ length: READS }, (_, j) => bottom((j + 1) * STEP)),
    down,
    drift: [0, 0, 0],
});

/** A pole that has moved at `v` m/s (in the silk frame) for as long as the silk remembers. */
const moving = (v: number[], down = [0, -1, 0], header = SIX_FT.header) =>
    history(
        (t) => v.map((x) => -x * t),
        (t) => v.map((x, k) => (k === 1 ? -header : 0) - x * t),
        down,
    );

/** A pole turning at `w` rad/s about the silk's face axis through the hoist's top. */
const turning = (w: number, header = SIX_FT.header): SilkDriveInput =>
    history(
        () => [0, 0, 0],
        (t) => [-header * Math.sin(w * t), -header * Math.cos(w * t), 0],
    );

/** A pole that moved at `v` m/s until `ago` seconds ago and has been still since. */
const stopped = (v: number[], ago: number, header = SIX_FT.header) =>
    history(
        (t) => v.map((x) => -x * Math.max(t - ago, 0)),
        (t) =>
            v.map((x, k) => (k === 1 ? -header : 0) - x * Math.max(t - ago, 0)),
    );

/** A drive with nothing lined up: the hoist's ends anywhere within `reach` m at each read. */
const wild = (rnd: () => number, reach: number): SilkDriveInput => {
    const v = () => [rnd() * reach, rnd() * reach, rnd() * reach];
    const dn = [rnd(), rnd(), rnd()];
    const l = Math.hypot(...dn) || 1;
    return {
        tops: Array.from({ length: READS }, v),
        bottoms: Array.from({ length: READS }, v),
        down: dn.map((x) => x / l),
        drift: v(),
    };
};

const at = (u: number, v: number, s: SilkWaveInput) => {
    const p = [0, 0, 0];
    const n = [0, 0, 0];
    silkPoint(u, v, s, p, n);
    return { p, n };
};

/** The finite-difference normal: (P(u+e) − P(u−e)) × (P(v+e) − P(v−e)). */
function fdNormal(u: number, v: number, s: SilkWaveInput) {
    const e = 1e-5;
    const a = at(u + e, v, s).p;
    const b = at(u - e, v, s).p;
    const c = at(u, v + e, s).p;
    const d = at(u, v - e, s).p;
    const du = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dv = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
    const n = [
        du[1] * dv[2] - du[2] * dv[1],
        du[2] * dv[0] - du[0] * dv[2],
        du[0] * dv[1] - du[1] * dv[0],
    ];
    const l = Math.hypot(n[0], n[1], n[2]);
    return n.map((x) => x / l);
}

/**
 * The cosine a normal keeps with the finite-difference one (20 degrees): its
 * slopes come from strips a step away, not from the point itself, and the
 * cloth has creases (where a stream comes to have all of a strip, where a
 * bound takes hold) that a step can straddle.
 */
const NORMAL_AGREES = 0.94;

const MOTIONS: [string, Partial<SilkWaveInput>][] = [
    ["at rest", {}],
    [
        "marching",
        { drive: moving([0.3, 0, 1.1]), wavePhase: 2.1, bellyPhase: 0.7 },
    ],
    ["in a spin", { drive: turning(5), wavePhase: 5.5 }],
    ["on a level pole", { drive: silkRestDrive(0.9, [0, 0, 1]) }],
    [
        "mirrored, marching",
        { mirror: -1, drive: moving([0, 0, 0.9]), wavePhase: 1 },
    ],
];

/** The widest angle between two neighboring strips of a 16-strip silk, radians: each from its hoist point to its fly end. */
function widestTurn(s: SilkWaveInput): number {
    let widest = 0;
    let before: number[] | null = null;
    for (let j = 0; j <= 16; j++) {
        const a = at(0, j / 16, s).p;
        const b = at(1, j / 16, s).p;
        const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const l = Math.hypot(d[0], d[1], d[2]);
        // gathered on the ground or slack against the hoist's corner: no direction to speak of
        if (l < 0.2 * s.fly) {
            before = null;
            continue;
        }
        const u = d.map((x) => x / l);
        if (before)
            widest = Math.max(
                widest,
                Math.acos(
                    Math.min(
                        1,
                        before[0] * u[0] + before[1] * u[1] + before[2] * u[2],
                    ),
                ),
            );
        before = u;
    }
    return widest;
}
/** The most two neighboring strips of 16 may differ, radians (20 degrees). */
const STRIPS_TOGETHER = 0.35;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** From the middle of the hoist to the middle of the fly edge. */
const reach = (s: SilkWaveInput) => {
    const a = at(0, 0.5, s).p;
    const b = at(1, 0.5, s).p;
    return [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
};

describe("silk wave", () => {
    it("uses the fixed defaults", () => {
        expect(SILK_WAVE).toEqual({
            amplitude: 0.055,
            wavelength: 0.9,
            waveSpeed: 0.2,
            speedCoupling: 0.25,
        });
        expect(SILK_PHYSICS).toMatchObject({
            reads: 5,
            readStep: 0.12,
            streams: 4,
            terminalSpeed: 0.9,
            streamSpeed: 1.8,
            fastAir: [0.6, 2.4],
            fastAirTravel: 1.2,
            hangHold: 0.4,
            rootLead: 0.6,
            inertia: 0.8,
            coupling: 0.5,
            sideBias: 0.3,
            maxTwist: 0.2,
            maxShear: 0.15,
            maxBend: 0.6,
            faceBias: 0.08,
            aroundClear: [0.8, 1.3],
            aroundClearOver: [1.6, 2.2],
            overhead: [0.9, 1],
            level: [0.1, 0.3],
            travelSpeed: 0.01,
            aroundMemory: 0.4,
            wagPull: 0.8,
            wagOpen: 0.7,
            wagUpright: [0.85, 0.97],
            groundClearance: 0.02,
            root: 0.25,
            steps: 4,
        });
        expect(SILK_PHYSICS.maxHang).toBeCloseTo(
            Math.sin((50 * Math.PI) / 180),
            6,
        );
    });

    it("grids silks 24 × 16 at high and 12 × 8 at low", () => {
        expect(SILK_GRID.high).toEqual({ fly: 24, header: 16 });
        expect(SILK_GRID.low).toEqual({ fly: 12, header: 8 });
    });

    it.each(MOTIONS)(
        "keeps its normal near finite differences %s",
        (_, motion) => {
            const s = { ...SIX_FT, ...motion };
            for (const u of [0.02, 0.2, 0.31, 0.5, 0.77, 0.98])
                for (const v of [0.03, 0.4, 0.66, 0.97]) {
                    const { n } = at(u, v, s);
                    expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 9);
                    expect(dot(n, fdNormal(u, v, s))).toBeGreaterThan(
                        NORMAL_AGREES,
                    );
                }
        },
    );

    it("is a pure function of its inputs: the same moment gives the same surface", () => {
        const s = { ...SIX_FT, drive: moving([0.4, 0.1, 1.3]), wavePhase: 3 };
        const first = at(0.6, 0.3, s);
        // evaluate other moments in between, as a scrub would
        at(0.6, 0.3, { ...s, wavePhase: 1, drive: undefined });
        at(0.6, 0.3, { ...s, drive: turning(-2) });
        expect(at(0.6, 0.3, s)).toEqual(first);
    });

    it("holds the hoist edge on the pole", () => {
        for (const motion of MOTIONS.map((m) => m[1]))
            for (const v of [0, 0.5, 1]) {
                const { p } = at(0, v, { ...SIX_FT, ...motion });
                expect(p[0]).toBeCloseTo(0, 9);
                expect(p[1]).toBeCloseTo((v - 1) * SIX_FT.header, 9);
                expect(p[2]).toBeCloseTo(0, 9);
            }
    });

    it.each([
        ["up", [0, -1, 0]],
        ["level, the fly side down", [1, 0, 0]],
        ["level, the fly side up", [-1, 0, 0]],
        ["level, a face down", [0, 0, 1]],
        ["level, the other face down", [0, 0, -1]],
        ["leaning", [-0.6, -0.8, 0]],
        ["upside down", [0, 1, 0]],
    ])("hangs toward the ground at rest with the pole %s", (_, down) => {
        const r = reach({ ...SIX_FT, drive: silkRestDrive(0.9, down) });
        // most of the fly's length lies toward the ground
        expect(dot(r, down)).toBeGreaterThan(0.5 * SIX_FT.fly);
    });

    it("is the same still silk without a drive as on a still pole standing up", () => {
        const s = { ...SIX_FT, wavePhase: 1.2 };
        expect(at(0.8, 0.3, s)).toEqual(
            at(0.8, 0.3, { ...s, drive: silkRestDrive(0.9) }),
        );
    });

    it("trails a pole that travels", () => {
        // the pole carried along its face at 2 m/s: the fly streams behind
        const r = reach({ ...SIX_FT, drive: moving([0, 0, 2]) });
        expect(r[2]).toBeLessThan(-0.8 * SIX_FT.fly);
        // and from a performer who travels, which reaches it as drift
        const d = { ...silkRestDrive(0.9), drift: [0, 0, 2] };
        const viaDrift = reach({ ...SIX_FT, drive: d });
        for (let k = 0; k < 3; k++) expect(viaDrift[k]).toBeCloseTo(r[k], 9);
    });

    it("streams about 45 degrees at the terminal speed, and nearly all the way in fast air", () => {
        // across its face on a level pole, the ground on its fly side: weight and air square to each other
        const lean = (speed: number) => {
            const r = reach({
                ...SIX_FT,
                drive: moving([0, 0, speed], [1, 0, 0]),
            });
            return (Math.atan2(-r[2], r[0]) * 180) / Math.PI;
        };
        expect(lean(0)).toBeLessThan(5);
        expect(lean(SILK_PHYSICS.terminalSpeed)).toBeGreaterThan(35);
        expect(lean(SILK_PHYSICS.terminalSpeed)).toBeLessThan(50);
        expect(lean(4)).toBeGreaterThan(75);
        // faster, no farther: the streams have all of it but what its weight holds
        expect(lean(8)).toBeCloseTo(lean(4), 6);
    });

    it("trails a pole that turns, more the farther from the turn's center", () => {
        // turning about the hoist's top, the bottom of the hoist swings toward +X
        const s = { ...SIX_FT, drive: turning(6) };
        const lean = (v: number) => {
            const a = at(0, v, s).p;
            const b = at(1, v, s).p;
            return b[0] - a[0];
        };
        // the bottom strip is thrown back against the swing
        expect(lean(0)).toBeLessThan(-0.5 * SIX_FT.fly);
        // and feels more air than the top one, which is nearer the center
        const air = (depth: number) => silkStreams(depth, 0.9, s.drive).speed;
        expect(air(1)).toBeGreaterThan(2 * air(0));
    });

    it("remembers the air as four streams, each the pole's motion over two reads, a read apart", () => {
        expect(STREAMS).toBe(4);
        // 2 m/s along the face until 0.3 s ago, still since
        const f = silkStreams(0.5, 0.9, stopped([0, 0, 2], 0.3));
        // the newest covers the last 0.24 s: all still
        expect(Math.hypot(...f.v[0])).toBeCloseTo(0, 9);
        // the next, 0.12 to 0.36 s ago: moving for a quarter of it
        expect(f.v[1][2]).toBeCloseTo(0.5, 9);
        // 0.24 to 0.48 s ago: three quarters
        expect(f.v[2][2]).toBeCloseTo(1.5, 9);
        // the oldest, 0.36 to 0.6 s ago: all of it
        expect(f.v[3][2]).toBeCloseTo(2, 9);
        // each carries the cloth against its motion, and has it by its speed
        expect(f.dir[3]).toEqual([-0, -0, -1]);
        expect(f.pull[0]).toBe(0);
        expect(f.pull[1]).toBeCloseTo(0.5 / SILK_PHYSICS.streamSpeed, 9);
        expect(f.pull[3]).toBe(1);
        expect(f.speed).toBeCloseTo(1, 9);
    });

    it("comes around over what it remembers when its pole stops, not all at once", () => {
        // the pole fell at 5 m/s with the fly side down (level pole), then was caught:
        // the silk streamed straight up from it and has a half turn to make
        const rest = reach({
            ...SIX_FT,
            drive: silkRestDrive(0.9, [1, 0, 0]),
        });
        const up = (ago: number) => {
            const d = history(
                (t) => [5 * Math.max(t - ago, 0) * -1, 0, 0],
                (t) => [5 * Math.max(t - ago, 0) * -1, -0.9, 0],
                [1, 0, 0],
            );
            const r = reach({ ...SIX_FT, drive: d });
            // degrees from how it hangs there at rest
            return (
                (Math.acos(
                    Math.min(
                        dot(r, rest) / Math.hypot(...r) / Math.hypot(...rest),
                        1,
                    ),
                ) *
                    180) /
                Math.PI
            );
        };
        expect(up(0)).toBeGreaterThan(150);
        // a sixtieth of a second at a time, it never turns far
        let most = 0;
        let before = up(0);
        for (let frame = 1; frame <= 45; frame++) {
            const now = up(frame / 60);
            most = Math.max(most, Math.abs(now - before));
            // and it only ever comes down
            expect(now).toBeLessThanOrEqual(before + 0.5);
            before = now;
        }
        expect(most).toBeLessThan(12);
        // halfway through what it remembers, it is still on its way
        expect(up(0.3)).toBeGreaterThan(40);
        expect(up(0.3)).toBeLessThan(140);
        // and it has settled when the last read has caught up
        expect(up(READS * STEP)).toBeLessThan(1);
    });

    it("lets go as a fall does once its pole stops: slowly at first, then faster", () => {
        // a steady pole hasn't stopped
        expect(silkStreams(0.5, 0.9, moving([0, 0, 3])).stop).toBeCloseTo(0, 9);
        // stopped for 0.12 s, 0.24 s and so on: each stream that has slowed counts, the
        // newest first; the oldest, the fastest left while it moves at all, when it has stopped
        const clock = [0, 0.12, 0.24, 0.36, 0.48, 0.6].map(
            (ago) => silkStreams(0.5, 0.9, stopped([0, 0, 3], ago)).stop,
        );
        [0, 0.125, 0.375, 0.625, 0.75, 1].forEach((want, k) =>
            expect(clock[k]).toBeCloseTo(want, 6),
        );
        // a pole that only slows to half its speed has hardly stopped
        const slowed = history(
            (t) => [0, 0, -1.5 * t - 1.5 * Math.max(t - 0.3, 0)],
            (t) => [0, -0.9, -1.5 * t - 1.5 * Math.max(t - 0.3, 0)],
        );
        expect(silkStreams(0.5, 0.9, slowed).stop).toBeLessThan(0.3);
        // The silk's hold is what the streams have, less the square of that
        // clock: off level by a twentieth of the way after 0.12 s, a fifth
        // after 0.24 s, and all the way after 0.6 s.
        const level = (ago: number) => {
            const r = reach({
                ...SIX_FT,
                drive: {
                    ...stopped([0, 0, 6], ago),
                    // the pole level, the fly side up: it streamed out level
                    down: [0, 0, 1],
                },
            });
            const rest = reach({
                ...SIX_FT,
                drive: silkRestDrive(0.9, [0, 0, 1]),
            });
            return Math.acos(
                Math.min(
                    dot(r, rest) / Math.hypot(...r) / Math.hypot(...rest),
                    1,
                ),
            );
        };
        const whole = level(0);
        expect(whole).toBeGreaterThan(1.5);
        const fallen = [0.12, 0.24, 0.36, 0.48].map(
            (ago) => 1 - level(ago) / whole,
        );
        // it has begun by 0.12 s, hardly; the next 0.12 s take it much farther;
        // it is most of the way by 0.36 s and eases in from there
        expect(fallen[0]).toBeGreaterThan(0.005);
        expect(fallen[0]).toBeLessThan(0.05);
        expect(fallen[1] - fallen[0]).toBeGreaterThan(5 * fallen[0]);
        expect(fallen[2]).toBeGreaterThan(0.6);
        expect(fallen[3]).toBeGreaterThan(fallen[2]);
        expect(level(0.6)).toBeLessThan(0.01);
    });

    it("stands out of its face when the air lays it along its pole, by its weight", () => {
        // the pole thrust up its own length at 5 m/s: the air lays the silk straight down it
        const thrust = moving([0, 5, 0]);
        const along = (s: SilkWaveInput) => {
            const r = reach(s);
            const l = Math.hypot(...r);
            return r.map((x) => x / l);
        };
        const open = along({ ...SIX_FT, drive: thrust });
        // down the pole, and out of its face by a good part of its length
        expect(open[1]).toBeLessThan(-0.7);
        expect(open[2]).toBeGreaterThan(0.25);
        // a mirror image out of its other face
        expect(along({ ...SIX_FT, mirror: -1, drive: thrust })[2]).toBeLessThan(
            -0.25,
        );
        // falling freely it has a fifth of its weight: it may lie nearly along the pole
        const g = SILK_PHYSICS.gravity;
        const was = (t: number) => -(5 * t) - 0.5 * g * t * t;
        const falling = history(
            (t) => [0, was(t), 0],
            (t) => [0, was(t) - 0.9, 0],
        );
        expect(silkStreams(0.5, 0.9, falling).weight).toBeCloseTo(0.2, 6);
        expect(Math.abs(along({ ...SIX_FT, drive: falling })[2])).toBeLessThan(
            open[2] / 2,
        );
        // and a still silk, which hangs no closer than the closest hang, isn't moved
        const still = at(0.9, 0.2, SIX_FT);
        expect(Math.abs(still.p[2])).toBeLessThan(0.2);
    });

    it("goes around its performer's body: no point in it that the cloth lets out, none longer than its cut", () => {
        const { fly, header } = SIX_FT;
        const n = [0, 0, 0];
        // hanging from an upright pole beside a performer whose trunk the silk would hang through
        const body = [0.45, -1.3, 0.05, 1.75];
        const through = { ...silkRestDrive(header), body };
        const free = silkRestDrive(header);
        let moved = 0;
        for (let i = 0; i <= 12; i++)
            for (let j = 0; j <= 8; j++) {
                const u = i / 12;
                const v = j / 8;
                const was = at(u, v, { ...SIX_FT, drive: free }).p;
                const p = at(u, v, { ...SIX_FT, drive: through }).p;
                const inside = -silkClear(p, through, n);
                if (silkClear(was, through, n) < 0) moved++;
                // out of it, but for what little of the cloth by the pole could be
                const depth = (1 - v) * header;
                const out = Math.hypot(p[0], p[1] + depth, p[2]);
                if (inside > 1e-6)
                    expect(
                        Math.max(
                            out / (u * fly),
                            Math.hypot(p[0], p[1], p[2]) /
                                Math.hypot(u * fly, depth),
                            Math.hypot(p[0], p[1] + header, p[2]) /
                                Math.hypot(u * fly, header - depth),
                        ),
                    ).toBeCloseTo(1, 9);
                // and no farther from the hoist than the cloth is long
                expect(out).toBeLessThan(u * fly + 1e-9 + 0.03);
                // the hoist stays on its pole
                if (i === 0)
                    for (let k = 0; k < 3; k++)
                        expect(p[k]).toBeCloseTo(was[k], 9);
            }
        // the body was in the way
        expect(moved).toBeGreaterThan(10);
        // with no height it is no body
        const none = { ...free, body: [0.45, -1.3, 0.05, 0] };
        expect(at(0.5, 0.5, { ...SIX_FT, drive: none }).p).toEqual(
            at(0.5, 0.5, { ...SIX_FT, drive: free }).p,
        );
        // and whatever drives it, wherever the performer stands, it is never longer than its cloth
        let seed = 4242;
        const rnd = () => {
            seed = (seed * 16807) % 2147483647;
            return (seed / 2147483647) * 2 - 1;
        };
        // the wave at the fly edge, where the belly is nothing
        const off = SILK_WAVE.amplitude * 0.5 + 1e-6;
        let around = 0;
        for (let k = 0; k < 300; k++) {
            // the performer stands near where the fly edge would be, it 0.9 m up them
            const air = wild(rnd, k % 2 ? 0.2 : 2);
            const edge = at(1, 0.5, { ...SIX_FT, drive: air }).p;
            const drive = {
                ...air,
                body: [
                    ...edge.map((x, c) => x + 0.9 * air.down[c] + 0.15 * rnd()),
                    1.75,
                ],
            };
            for (const w of [0, 0.5, 1])
                for (const u of [1]) {
                    const was = at(u, w, {
                        ...SIX_FT,
                        drive: { ...drive, body: undefined },
                    }).p;
                    if (silkClear(was, drive, n) < 0) around++;
                    const p = at(u, w, { ...SIX_FT, drive }).p;
                    const depth = (1 - w) * header;
                    expect(Math.hypot(p[0], p[1] + depth, p[2])).toBeLessThan(
                        u * fly + off,
                    );
                    expect(Math.hypot(p[0], p[1], p[2])).toBeLessThan(
                        Math.hypot(u * fly, depth) + off,
                    );
                    expect(Math.hypot(p[0], p[1] + header, p[2])).toBeLessThan(
                        Math.hypot(u * fly, header - depth) + off,
                    );
                }
        }
        // the body was in the way of some of them
        expect(around).toBeGreaterThan(200);
    });

    it("measures the body: legs, a trunk wider across than deep, a rounded top and a head", () => {
        const n = [0, 0, 0];
        // the performer stands at the silk frame's origin, upright, 2 m tall, shoulders along X
        const d = { ...silkRestDrive(0.9), body: [0, 0, 0, 2] };
        const B = SILK_BODY;
        // beside the shin: the legs' reach across
        expect(silkClear([0.5, 0.4, 0], d, n)).toBeCloseTo(
            0.5 - B.legs[0] * 2,
            9,
        );
        expect(n).toEqual([1, 0, 0]);
        // behind the chest: the trunk's depth, less than its reach across
        expect(silkClear([0, 1.4, -0.1], d, n)).toBeCloseTo(
            0.1 - B.trunk[1] * 2,
            9,
        );
        expect(n).toEqual([0, 0, -1]);
        expect(silkClear([0.2, 1.4, 0], d, n)).toBeCloseTo(
            0.2 - B.trunk[0] * 2,
            9,
        );
        // on the surface between, 0: out from the upright
        const a = B.trunk[0] * 2 * Math.SQRT1_2;
        const b = B.trunk[1] * 2 * Math.SQRT1_2;
        expect(silkClear([a, 1.4, b], d, n)).toBeCloseTo(0, 9);
        expect(n[1]).toBeCloseTo(0, 9);
        expect(n[0] / n[2]).toBeCloseTo(a / b, 9);
        // shoulders another way: the body turns with `side`
        expect(
            silkClear([0, 1.4, 0.2], { ...d, side: [0, 0, 1] }, n),
        ).toBeCloseTo(0.2 - B.trunk[0] * 2, 9);
        // inside the head, and over it
        expect(silkClear([0.05, B.head * 2, 0], d, n)).toBeCloseTo(
            0.05 - B.headSize * 2,
            9,
        );
        expect(n).toEqual([1, 0, 0]);
        expect(silkClear([0, 2.5, 0], d, n)).toBeCloseTo(
            2.5 - (B.head + B.headSize) * 2,
            9,
        );
        expect(n).toEqual([0, 1, 0]);
        // no body is far away
        expect(silkClear([0, 1, 0], silkRestDrive(0.9), n)).toBeGreaterThan(
            1000,
        );
    });

    it("draws a figure's silk as a symbol: a short fly, near its performer", () => {
        const F = SILK_FIGURE;
        // a level pole pointing away from a performer 0.3 m off its hoist's bottom
        const body = [0, -1.2, 0, 1.75];
        const base = { ...silkRestDrive(0.9, [1, 0, 0]), hang: [0, 0, 1] };
        const drawn = (u: number, v: number, fan: number) =>
            at(u, v, { ...SIX_FT, drive: { ...base, body, fan } }).p;
        for (const v of [0, 0.5, 1])
            for (const u of [0.25, 0.5, 1]) {
                const p = drawn(u, v, F.fan);
                // no farther from the performer's upright (along the pole here) than the reach
                expect(Math.hypot(p[1] + 1.2, p[2])).toBeLessThan(
                    F.reach + 1e-9,
                );
                // nor from its place on the hoist than the short fly
                const h = drawn(0, v, F.fan);
                expect(
                    Math.hypot(p[0] - h[0], p[1] - h[1], p[2] - h[2]),
                ).toBeLessThan(F.fly + 1e-9);
            }
        // the 3D view's silk, never fanned, is as long as it is cut
        const full = drawn(1, 0.5, 0);
        expect(Math.hypot(full[0], full[2])).toBeGreaterThan(1);
    });

    it("has settled once the pole has been still for all it remembers", () => {
        // it moved until 0.12 s ago: the newest stream has slowed, the oldest hasn't
        const f = silkStreams(0.5, 0.9, stopped([0, 0, 2], 0.12));
        expect(Math.hypot(...f.v[0])).toBeCloseTo(1, 9);
        expect(Math.hypot(...f.v[3])).toBeCloseTo(2, 9);
        // still for 0.6 s: the same as a pole that never moved
        const still = stopped([0, 0, 2], READS * STEP);
        const a = at(0.9, 0.2, { ...SIX_FT, drive: still });
        const b = at(0.9, 0.2, SIX_FT);
        for (let k = 0; k < 3; k++) {
            expect(a.p[k]).toBeCloseTo(b.p[k], 9);
            expect(a.n[k]).toBeCloseTo(b.n[k], 9);
        }
    });

    it("forgets sooner in fast air: a spin's silk trails where the pole goes now", () => {
        // the hoist's middle swinging at 3 m/s and more: what it did half a turn ago doesn't count
        const f = silkStreams(0.5, 0.9, turning(8));
        expect(f.fast).toBe(1);
        // slow, each stream counts for itself
        expect(silkStreams(0.5, 0.9, turning(1)).fast).toBe(0);
    });

    /** A pole that has had acceleration `acc` (m/s²) for as long as the silk remembers. */
    const accelerating = (acc: number[]) =>
        history(
            (t) => acc.map((a) => 0.5 * a * t * t),
            (t) => acc.map((a, k) => 0.5 * a * t * t - (k === 1 ? 0.9 : 0)),
        );

    it("floats in free fall: what the inertia share leaves of its weight", () => {
        // a pole thrown up at 3 m/s, falling freely
        const g = SILK_PHYSICS.gravity;
        const was = (t: number) => -(3 * t) - 0.5 * g * t * t;
        const d = history(
            (t) => [0, was(t), 0],
            (t) => [0, was(t) - 0.9, 0],
        );
        expect(silkStreams(0.3, 0.9, d).weight).toBeCloseTo(
            1 - SILK_PHYSICS.inertia,
            9,
        );
    });

    it("is pushed by no other acceleration: a pole that stops, or is thrust, leaves its weight alone", () => {
        const g = SILK_PHYSICS.gravity;
        const under = (acc: number[]) =>
            silkStreams(0.5, 0.9, accelerating(acc)).weight;
        // thrust up, sideways, or stopped hard: its whole weight
        for (const acc of [
            [0, 3 * g, 0],
            [40, 0, 0],
            [0, 0, -25],
            [12, 30, 7],
        ])
            expect(under(acc)).toBeCloseTo(1, 9);
        // falling faster than free fall: no lighter than free fall
        expect(under([0, -4 * g, 0])).toBeCloseTo(1 - SILK_PHYSICS.inertia, 9);
        // falling at half of free fall: half as much lighter
        expect(under([0, -0.5 * g, 0])).toBeCloseTo(
            1 - SILK_PHYSICS.inertia / 2,
            9,
        );
    });

    it("isn't lightened by a spin about the hoist's bottom, by the middle of the pole", () => {
        // a drop spin turns the pole about its middle: the hoist's top flies around, its bottom stays
        const w = 2 * Math.PI;
        const d = history(
            (t) => [0.9 * Math.sin(w * t), 0.9 * Math.cos(w * t) - 0.9, 0],
            () => [0, -0.9, 0],
        );
        for (const depth of [0, 0.5, 1])
            expect(silkStreams(depth, 0.9, d).weight).toBe(1);
    });

    it("hangs by its weight and the pulls to its own side, no closer to the pole than the closest hang", () => {
        const P = SILK_PHYSICS;
        // upright: straight down but for the pulls, so held open
        const up = silkHang([0, -1, 0]);
        expect(up[1]).toBeCloseTo(-P.maxHang, 9);
        expect(Math.hypot(...up)).toBeCloseTo(1, 9);
        expect(up[0]).toBeGreaterThan(0);
        // level, the fly side down: straight down it
        const level = silkHang([1, 0, 0]);
        expect(level[0]).toBeGreaterThan(0.99);
        // a mirror image's face pull goes the other way
        expect(silkHang([0, -1, 0], -P.faceBias)[2]).toBeCloseTo(-up[2], 9);
        // a drive's own hang is the one used
        const d = { ...silkRestDrive(0.9), hang: [0, 0, 1] };
        expect(silkStreams(0.5, 0.9, d).hang).toEqual([0, 0, 1]);
        const r = reach({ ...SIX_FT, drive: d });
        expect(r[2]).toBeGreaterThan(0.9 * SIX_FT.fly);
    });

    it("is never longer than its cloth, whatever drives it", () => {
        let seed = 99;
        const rnd = () => {
            seed = (seed * 16807) % 2147483647;
            return (seed / 2147483647) * 2 - 1;
        };
        const { fly, header } = SIX_FT;
        // the wave at the fly edge, where the belly is nothing
        const off = SILK_WAVE.amplitude * 0.5 + 1e-6;
        for (let n = 0; n < 300; n++) {
            // gentle to violent: a toss's release moves the pole over a meter in 0.3 s
            const drive = wild(rnd, n % 3 === 0 ? 0.2 : n % 3 === 1 ? 1.5 : 6);
            for (const mirror of [1, -1])
                for (const w of [0, 0.25, 0.5, 0.75, 1]) {
                    const p = at(1, w, { ...SIX_FT, mirror, drive }).p;
                    const depth = (1 - w) * header;
                    // from its own point on the hoist: the fly's width
                    expect(Math.hypot(p[0], p[1] + depth, p[2])).toBeLessThan(
                        fly + off,
                    );
                    // and from the hoist's two corners: the cloth between, laid flat
                    expect(Math.hypot(p[0], p[1], p[2])).toBeLessThan(
                        Math.hypot(fly, depth) + off,
                    );
                    expect(Math.hypot(p[0], p[1] + header, p[2])).toBeLessThan(
                        Math.hypot(fly, header - depth) + off,
                    );
                }
        }
    });

    it("keeps neighboring strips together: no strip swings far from the one beside it", () => {
        let seed = 5;
        const rnd = () => {
            seed = (seed * 16807) % 2147483647;
            return (seed / 2147483647) * 2 - 1;
        };
        let widest = 0;
        for (let n = 0; n < 300; n++) {
            const drive = wild(rnd, n % 3 === 0 ? 0.2 : n % 3 === 1 ? 1.5 : 6);
            widest = Math.max(widest, widestTurn({ ...SIX_FT, drive }));
        }
        // each within the most twist and shear of the middle strip, so of each other
        expect(widest).toBeLessThan(STRIPS_TOGETHER);
    });

    it("stops at the ground and gathers there: it doesn't lie spread on it", () => {
        // a level pole 0.6 m up, the silk hanging straight down: it is 1.37 m long
        const drive = { ...silkRestDrive(0.9, [1, 0, 0]), height: 0.6 };
        const G = SILK_PHYSICS.groundClearance;
        for (const v of [0, 0.5, 1]) {
            let last: number[] | null = null;
            for (let i = 0; i <= 20; i++) {
                const p = [...at(i / 20, v, { ...SIX_FT, drive }).p];
                // the ground is 0.6 m along the silk's +X here
                expect(p[0]).toBeLessThanOrEqual(0.6 - G + 1e-9);
                if (i / 20 > 0.5) {
                    // past where it touches down, every point is the one place
                    expect(p[0]).toBeCloseTo(0.6 - G, 6);
                    if (last)
                        expect(
                            Math.hypot(
                                p[0] - last[0],
                                p[1] - last[1],
                                p[2] - last[2],
                            ),
                        ).toBeLessThan(1e-6);
                    last = p;
                }
            }
        }
        // high enough, it hangs its whole length
        const high = { ...drive, height: 2 };
        expect(at(1, 0.5, { ...SIX_FT, drive: high }).p[0]).toBeGreaterThan(
            1.3,
        );
    });

    it("stays within its own size of the pole, whatever drives it", () => {
        let seed = 7;
        const rnd = () => {
            seed = (seed * 16807) % 2147483647;
            return (seed / 2147483647) * 2 - 1;
        };
        // the belly and wave at their fullest stand off the cloth by less than this
        const off = SILK_WAVE.amplitude * (1.8 * 3 + 0.5);
        for (let n = 0; n < 200; n++) {
            const drive = wild(rnd, 4);
            for (const [u, w] of [
                [1, 0],
                [1, 1],
                [0.5, 0.5],
                [0.2, 0.9],
            ]) {
                const { p, n: normal } = at(u, w, { ...SIX_FT, drive });
                const d = Math.hypot(
                    p[0],
                    p[1] + (1 - w) * SIX_FT.header,
                    p[2],
                );
                expect(d).toBeLessThanOrEqual(u * SIX_FT.fly + off + 1e-9);
                expect(Math.hypot(...normal)).toBeCloseTo(1, 6);
            }
        }
    });

    it("stays finite with no force on it at all", () => {
        const P = SILK_PHYSICS;
        const none: SilkDriveInput[] = [
            // gravity cancels both pulls to the silk's side
            silkRestDrive(0.9, [
                -P.sideBias,
                -Math.sqrt(1 - P.sideBias ** 2 - P.faceBias ** 2),
                -P.faceBias,
            ]),
            // no gravity, and the air cancels them
            {
                ...silkRestDrive(0.9, [0, 0, 0]),
                drift: [P.sideBias, 0, P.faceBias].map(
                    (f) =>
                        (f * P.terminalSpeed) /
                        Math.sqrt(Math.hypot(P.sideBias, P.faceBias)),
                ),
            },
        ];
        for (const drive of none)
            for (const u of [0, 0.4, 1])
                for (const v of [0, 0.5, 1]) {
                    const { p, n } = at(u, v, { ...SIX_FT, drive });
                    for (const x of [...p, ...n])
                        expect(Number.isFinite(x)).toBe(true);
                    expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 6);
                }
    });

    it("never closes to a sliver: whichever way the ground is, the fly stands off the pole", () => {
        // every direction on the sphere, 2 degrees apart or less
        let least = Infinity;
        for (let i = 0; i <= 90; i++) {
            const polar = (i / 90) * Math.PI;
            const around = Math.max(1, Math.round(180 * Math.sin(polar)));
            for (let j = 0; j < around; j++) {
                const a = (j / around) * 2 * Math.PI;
                const down = [
                    Math.sin(polar) * Math.cos(a),
                    Math.cos(polar),
                    Math.sin(polar) * Math.sin(a),
                ];
                for (const mirror of [1, -1]) {
                    const r = reach({
                        ...SIX_FT,
                        mirror,
                        drive: silkRestDrive(0.9, down),
                    });
                    least = Math.min(least, Math.hypot(r[0], r[2]));
                }
            }
        }
        // no nearer the pole than its closest hang (50 degrees off square)
        expect(least).toBeGreaterThan(0.55 * SIX_FT.fly);
    });

    it("changes sides without a jump: it swings around the pole, a little at a time", () => {
        // gravity swinging through the pole's line, the fly side going from down to up
        let before: number[] | null = null;
        for (let a = -0.6; a <= 0.6001; a += 0.005) {
            const lean = Math.asin(SILK_PHYSICS.sideBias) + a;
            const drive = silkRestDrive(0.9, [
                -Math.sin(lean),
                -Math.cos(lean),
                0,
            ]);
            const p = [...at(1, 0.5, { ...SIX_FT, drive }).p];
            if (before)
                expect(
                    Math.hypot(
                        p[0] - before[0],
                        p[1] - before[1],
                        p[2] - before[2],
                    ),
                ).toBeLessThan(0.12);
            before = p;
        }
    });

    it("billows a belly in moving air, and none at rest", () => {
        // the belly breathes with its phase: how far that moves the cloth
        const breath = (drive: SilkDriveInput) => {
            let m = 0;
            for (let i = 0; i <= 12; i++)
                for (let j = 0; j <= 8; j++) {
                    const s = { ...SIX_FT, drive, wavePhase: 2 };
                    const a = at(i / 12, j / 8, {
                        ...s,
                        bellyPhase: Math.PI / 2,
                    }).p;
                    const b = at(i / 12, j / 8, {
                        ...s,
                        bellyPhase: -Math.PI / 2,
                    }).p;
                    m = Math.max(
                        m,
                        Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
                    );
                }
            return m;
        };
        expect(breath(moving([1.5, 0, 0]))).toBeGreaterThan(0.03);
        expect(breath(silkRestDrive(0.9))).toBeLessThan(1e-9);
    });

    it("stops at the ground under its performer's feet", () => {
        expect(silkGround(-0.4)).toBe(SILK_PHYSICS.groundClearance);
        expect(silkGround(0)).toBe(0.02);
        expect(silkGround(0.02)).toBe(0.02);
        expect(silkGround(1.3)).toBe(1.3);
    });

    it("mirrors the wave and which way it leaves the pole's line, in mirrored air", () => {
        // the mirror image's face is the other way round: the same air comes at its other face
        const s = { ...SIX_FT, drive: moving([1, 0, 0.4]), wavePhase: 0.4 };
        const a = at(0.7, 0.4, s);
        const b = at(0.7, 0.4, {
            ...s,
            mirror: -1,
            drive: moving([1, 0, -0.4]),
        });
        expect(b.p[0]).toBeCloseTo(a.p[0], 9);
        expect(b.p[1]).toBeCloseTo(a.p[1], 9);
        expect(b.p[2]).toBeCloseTo(-a.p[2], 9);
    });

    it("wraps its phases into one turn, the same for the same clock", () => {
        const a = silkPhases(612.37, 840.2, silkSeed(7));
        expect(a.wavePhase).toBeGreaterThanOrEqual(0);
        expect(a.wavePhase).toBeLessThan(2 * Math.PI);
        expect(a.bellyPhase).toBeGreaterThanOrEqual(0);
        expect(a.bellyPhase).toBeLessThan(2 * Math.PI);
        silkPhases(10, 3, silkSeed(7));
        expect(silkPhases(612.37, 840.2, silkSeed(7))).toEqual(a);
    });

    it("travels the wave with the clock and with the distance covered", () => {
        const k = (2 * Math.PI) / SILK_WAVE.wavelength;
        const d = (a: number, b: number) =>
            (((a - b) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        // 1 s at rest: waveSpeed × 1 s of travel
        expect(
            d(silkPhases(1.5, 0, 0).wavePhase, silkPhases(0.5, 0, 0).wavePhase),
        ).toBeCloseTo(k * SILK_WAVE.waveSpeed, 9);
        // a steady 2 m/s for 1 s: the prototype's waveSpeed × (1 + 0.25 × 2)
        expect(
            d(silkPhases(1.5, 3, 0).wavePhase, silkPhases(0.5, 1, 0).wavePhase),
        ).toBeCloseTo(k * SILK_WAVE.waveSpeed * 1.5, 9);
    });

    // what the shader computes with them is `silkShader.test.ts`'s: this only
    // says no constant is spelled apart from its TypeScript one
    it("spells the shader's constants from the TypeScript ones", () => {
        expect(SILK_WAVE_SHADER).toContain("const float A = 0.055000;");
        expect(SILK_WAVE_SHADER).toContain(
            `const float K = ${((2 * Math.PI) / 0.9).toFixed(8)};`,
        );
        const P = SILK_PHYSICS;
        const floats: [string, number][] = [
            ["SPEED_K", SILK_WAVE.speedCoupling],
            ["LIFT", SILK_LIFT_SPEED],
            ["READ_STEP", P.readStep],
            ["STREAM_SPEED", P.streamSpeed],
            ["HANG_HOLD", P.hangHold],
            ["ROOT_LEAD", P.rootLead],
            ["INERTIA", P.inertia],
            ["MAX_TWIST", P.maxTwist],
            ["MAX_SHEAR", P.maxShear],
            ["BEND", P.maxBend],
            ["COUPLING", P.coupling],
            ["ROOT", P.root],
            ["GRAVITY", P.gravity],
        ];
        for (const [name, value] of floats)
            expect(SILK_WAVE_SHADER).toContain(
                `const float ${name} = ${value.toFixed(6)};`,
            );
        // the open pull, the closest hang, and the body's measures, where the shader spells them
        const f = (x: number) => x.toFixed(6);
        expect(SILK_WAVE_SHADER).toContain(
            `float laid = ${f(P.open)} * smoothstep(${f(P.maxHang)}, 1.0, abs(to.y));`,
        );
        expect(SILK_WAVE_SHADER).toContain(
            `f.fast = max(d.spun, (1.0 - d.wag) * clamp((length(v[0]) - fastFrom) / (${f(P.fastAir[1])} - fastFrom), 0.0, 1.0));`,
        );
        expect(SILK_WAVE_SHADER).toContain(
            `float fastFrom = mix(${f(P.fastAir[0])}, ${f(P.fastAirTravel)}, d.travel);`,
        );
        expect(SILK_WAVE_SHADER).toContain(
            `float take = (1.0 - d.wag) * clamp((length(v[0]) - ${f(P.takeAir[0])}) / ${f(P.takeAir[1] - P.takeAir[0])}, 0.0, 1.0);`,
        );
        expect(SILK_WAVE_SHADER).toContain(
            `pow(length(v[0]) / fastest, ${f(P.spinRelease)})`,
        );
        const B = SILK_BODY;
        expect(SILK_WAVE_SHADER).toContain(`0.0, ${f(B.shoulders)} * h);`);
        expect(SILK_WAVE_SHADER).toContain(
            `float blend = smoothstep(${f(B.hips[0])} * h, ${f(B.hips[1])} * h, tc);`,
        );
        expect(SILK_WAVE_SHADER).toContain(
            `float across = mix(${f(B.legs[0])}, ${f(B.trunk[0])}, blend) * h;`,
        );
        expect(SILK_WAVE_SHADER).toContain(
            `float deep = mix(${f(B.legs[1])}, ${f(B.trunk[1])}, blend) * h;`,
        );
        expect(SILK_WAVE_SHADER).toContain(`- ${f(B.head)} * h * up;`);
        expect(SILK_WAVE_SHADER).toContain(
            `float head = hx - ${f(B.headSize)} * h;`,
        );
        const F = SILK_FIGURE;
        expect(SILK_WAVE_SHADER).toContain(`min(1.0, ${f(F.fly)} / fly)`);
        expect(SILK_WAVE_SHADER).toContain(
            `far > ${f(F.reach)} ? p - o * (1.0 - ${f(F.reach)} / far) : p;`,
        );
        expect(SILK_WAVE_SHADER).toContain(`min(out_ / ${f(B.fade)}, 1.0)`);
        expect(SILK_WAVE_SHADER).toContain(`const int STEPS = ${P.steps};`);
        expect(SILK_WAVE_SHADER).toContain(`const int READS = ${P.reads};`);
        expect(SILK_WAVE_SHADER).toContain(`const int STREAMS = ${P.streams};`);
        // nothing left of the droop and turn terms
        expect(SILK_WAVE_SHADER).not.toMatch(/DROOP|TURN_K/);
    });

    describe("cut outlines", () => {
        const swing = silkCutProfile("silk-swing-44x66");
        const SWING: SilkWaveInput = {
            ...SIX_FT,
            fly: 66 * 0.0254,
            header: 44 * 0.0254,
            cut: swing,
        };

        it("profiles a rectangle as the full header across the fly", () => {
            const r = silkCutProfile(curveCutPath(0.9, 1.37));
            expect(r.top).toHaveLength(SILK_CUT_SAMPLES + 1);
            for (let i = 0; i <= SILK_CUT_SAMPLES; i++) {
                expect(r.top[i]).toBeCloseTo(0, 9);
                expect(r.bottom[i]).toBeCloseTo(1, 9);
            }
        });

        it("profiles the swing cut: a flat bottom, the top rounding down to it", () => {
            expect(silkCutShape("silk-swing-44x66")?.path).toBeDefined();
            expect(swing.top[0]).toBeCloseTo(0, 9);
            expect(swing.top[SILK_CUT_SAMPLES]).toBeCloseTo(1, 6);
            for (let i = 0; i <= SILK_CUT_SAMPLES; i++)
                expect(swing.bottom[i]).toBeCloseTo(1, 6);
            for (let i = 1; i <= SILK_CUT_SAMPLES; i++)
                expect(swing.top[i]).toBeGreaterThanOrEqual(swing.top[i - 1]);
            // still most of the header a third of the way out
            expect(swing.top[SILK_CUT_SAMPLES / 4]).toBeLessThan(0.1);
        });

        it("knows every shape, after the rectangle", () => {
            expect(silkCutIndex(undefined)).toBe(0);
            expect(silkCutIndex("swing")).toBe(
                SILK_SHAPE_IDS.indexOf("swing") + 1,
            );
            expect(silkCutProfiles()).toHaveLength(SILK_SHAPE_IDS.length + 1);
            expect(SILK_WAVE_SHADER).toContain(
                `vec2 SILK_CUTS[${(SILK_SHAPE_IDS.length + 1) * (SILK_CUT_SAMPLES + 1)}]`,
            );
            expect(SILK_WAVE_SHADER).toContain(
                `float SILK_CUT_DEPTH[${SILK_SHAPE_IDS.length + 1}]`,
            );
        });

        it("lays the grid flat as the template does: the pole's top at (0, 0), the lowest point at y = 1", () => {
            expect(silkPlanar(0, 1)).toEqual([0, 0]);
            expect(silkPlanar(1, 0)).toEqual([1, 1]);
            const profiles = silkCutProfiles();
            for (const [k, id] of SILK_SHAPE_IDS.entries()) {
                const p = profiles[k + 1];
                let lowest = 0;
                for (let i = 0; i <= SILK_CUT_SAMPLES; i++) {
                    const u = i / SILK_CUT_SAMPLES;
                    const [, top] = silkPlanar(u, 1, p);
                    const [, bottom] = silkPlanar(u, 0, p);
                    expect(top, id).toBeGreaterThanOrEqual(-1e-9);
                    expect(bottom, id).toBeLessThanOrEqual(1 + 1e-9);
                    lowest = Math.max(lowest, bottom);
                }
                // the sampled columns come within a sample of the lowest point
                expect(lowest, id).toBeGreaterThan(0.85);
            }
        });

        it("spans the cut's outline when flat and lifted", () => {
            // streaming square to the pole, so heights read off the outline
            const s = {
                ...SWING,
                drive: moving([-30, 0, 0], [1, 0, 0], SWING.header),
                wavePhase: 0,
            };
            for (const i of [0, 4, 8, 12, 15]) {
                const u = i / SILK_CUT_SAMPLES;
                const top = at(u, 1, s).p;
                const bottom = at(u, 0, s).p;
                expect(top[1]).toBeCloseTo(-swing.top[i] * SWING.header, 2);
                expect(bottom[1]).toBeCloseTo(
                    -swing.bottom[i] * SWING.header,
                    2,
                );
            }
            // the top meets the bottom at the fly's tip
            expect(at(1, 1, s).p[1]).toBeCloseTo(at(1, 0, s).p[1], 6);
        });

        it.each(MOTIONS)(
            "keeps its normal near finite differences on the swing cut %s",
            (_, motion) => {
                const s = { ...SWING, ...motion };
                // away from the profile's sample points, where it bends
                for (const u of [0.02, 0.2, 0.33, 0.47, 0.77, 0.9])
                    for (const v of [0.03, 0.4, 0.66, 0.97])
                        expect(
                            dot(at(u, v, s).n, fdNormal(u, v, s)),
                        ).toBeGreaterThan(NORMAL_AGREES);
            },
        );
    });
});
