// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    SILK_CUT_SAMPLES,
    SILK_GRID,
    SILK_LIFT_SPEED,
    SILK_PHYSICS,
    SILK_WAVE,
    SILK_WAVE_SHADER,
    silkPhases,
    silkPoint,
    silkRestDrive,
    silkStripForces,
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
const { hoistWindow: T1, flyWindow: T2 } = SILK_PHYSICS;

/** A pole that has moved at `v` m/s (in the silk frame) through both windows. */
const moving = (v: number[], down = [0, -1, 0], header = SIX_FT.header) => ({
    top1: v.map((x) => -x * T1),
    bottom1: v.map((x, k) => (k === 1 ? -header : 0) - x * T1),
    top2: v.map((x) => -x * T2),
    bottom2: v.map((x, k) => (k === 1 ? -header : 0) - x * T2),
    down,
    drift: [0, 0, 0],
});

/** A pole turning at `w` rad/s about the silk's face axis through the hoist's top. */
const turning = (w: number, header = SIX_FT.header): SilkDriveInput => {
    const bottom = (t: number) => [
        -header * Math.sin(w * t),
        -header * Math.cos(w * t),
        0,
    ];
    return {
        top1: [0, 0, 0],
        bottom1: bottom(T1),
        top2: [0, 0, 0],
        bottom2: bottom(T2),
        down: [0, -1, 0],
        drift: [0, 0, 0],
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
 * The cosine a normal keeps with the finite-difference one (11 degrees): its
 * slopes come from strips a step away, not from the point itself.
 */
const NORMAL_AGREES = 0.98;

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
            hoistWindow: 0.12,
            flyWindow: 0.3,
            terminalSpeed: 0.9,
            inertia: 0.8,
            coupling: 0.5,
            sideBias: 0.3,
            maxTwist: 0.2,
            maxShear: 0.15,
            maxBend: 0.6,
            stirred: [0.2, 1],
            faceBias: 0.08,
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
        const air = (depth: number) =>
            Math.hypot(...silkStripForces(depth, 0.9, s.drive).v1);
        expect(air(1)).toBeGreaterThan(2 * air(0));
    });

    it("curls: the fly follows the older motion, the cloth by the pole the newer", () => {
        // moving along the face for the last 0.12 s only
        const d = moving([0, 0, 2]);
        d.top2 = [...d.top1];
        d.bottom2 = [...d.bottom1];
        const f = silkStripForces(0.5, 0.9, d);
        expect(f.v1[2]).toBeCloseTo(2, 9);
        expect(f.v2[2]).toBeCloseTo((2 * T1) / T2, 9);
    });

    it("has settled once the pole has been still for the fly's window", () => {
        // it moved until 0.12 s ago: the cloth by the pole feels no air, the fly still does
        const d = silkRestDrive(0.9) as { [k: string]: number[] };
        d.top2 = [0, 0, -0.3];
        d.bottom2 = [0, -0.9, -0.3];
        const f = silkStripForces(0.5, 0.9, d as unknown as SilkDriveInput);
        expect(Math.hypot(...f.v1)).toBe(0);
        expect(Math.hypot(...f.v2)).toBeGreaterThan(0.5);
        // still for 0.3 s: the same as a pole that never moved
        const still = moving([0, 0, 0]);
        expect(at(0.9, 0.2, { ...SIX_FT, drive: still })).toEqual(
            at(0.9, 0.2, SIX_FT),
        );
    });

    it("floats in free fall: only the drag and what the inertia share leaves of gravity", () => {
        // a pole thrown up at 3 m/s, falling freely
        const g = SILK_PHYSICS.gravity;
        const was = (t: number) => -(3 * t) - 0.5 * g * t * t;
        const d: SilkDriveInput = {
            top1: [0, was(T1), 0],
            bottom1: [0, was(T1) - 0.9, 0],
            top2: [0, was(T2), 0],
            bottom2: [0, was(T2) - 0.9, 0],
            down: [0, -1, 0],
            drift: [0, 0, 0],
        };
        const f = silkStripForces(0.3, 0.9, d);
        expect(f.base[0]).toBeCloseTo(0, 9);
        expect(f.base[1]).toBeCloseTo(-(1 - SILK_PHYSICS.inertia), 9);
        expect(f.base[2]).toBeCloseTo(0, 9);
    });

    it("is pushed by no other acceleration: a pole that stops, or is thrust, leaves its weight alone", () => {
        const g = SILK_PHYSICS.gravity;
        // each: the pole's acceleration, m/s², as where it was 0.12 s and 0.30 s ago
        const under = (acc: number[]) => {
            const was = (t: number) => acc.map((a) => 0.5 * a * t * t);
            const d: SilkDriveInput = {
                top1: was(T1),
                bottom1: was(T1).map((x, k) => x - (k === 1 ? 0.9 : 0)),
                top2: was(T2),
                bottom2: was(T2).map((x, k) => x - (k === 1 ? 0.9 : 0)),
                down: [0, -1, 0],
                drift: [0, 0, 0],
            };
            return silkStripForces(0.5, 0.9, d).base;
        };
        // thrust up, sideways, or stopped hard: its whole weight, straight down
        for (const acc of [
            [0, 3 * g, 0],
            [40, 0, 0],
            [0, 0, -25],
            [12, 30, 7],
        ]) {
            const base = under(acc);
            expect(base[0]).toBeCloseTo(0, 9);
            expect(base[1]).toBeCloseTo(-1, 9);
            expect(base[2]).toBeCloseTo(0, 9);
        }
        // falling faster than free fall: no lighter than free fall, never pulled up
        expect(under([0, -4 * g, 0])[1]).toBeCloseTo(
            -(1 - SILK_PHYSICS.inertia),
            9,
        );
        // falling at half of free fall: half as much lighter
        expect(under([0, -0.5 * g, 0])[1]).toBeCloseTo(
            -(1 - SILK_PHYSICS.inertia / 2),
            9,
        );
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
            const reach = n % 3 === 0 ? 0.2 : n % 3 === 1 ? 1.5 : 6;
            const v = () => [rnd() * reach, rnd() * reach, rnd() * reach];
            const dn = [rnd(), rnd(), rnd()];
            const l = Math.hypot(...dn) || 1;
            const drive: SilkDriveInput = {
                top1: v(),
                bottom1: v(),
                top2: v(),
                bottom2: v(),
                down: dn.map((x) => x / l),
                drift: v(),
            };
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
            const reach = n % 3 === 0 ? 0.2 : n % 3 === 1 ? 1.5 : 6;
            const v = () => [rnd() * reach, rnd() * reach, rnd() * reach];
            const dn = [rnd(), rnd(), rnd()];
            const l = Math.hypot(...dn) || 1;
            const drive: SilkDriveInput = {
                top1: v(),
                bottom1: v(),
                top2: v(),
                bottom2: v(),
                down: dn.map((x) => x / l),
                drift: v(),
            };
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
            const v = () => [rnd() * 4, rnd() * 4, rnd() * 4];
            const dn = v();
            const l = Math.hypot(...dn) || 1;
            const drive: SilkDriveInput = {
                top1: v(),
                bottom1: v(),
                top2: v(),
                bottom2: v(),
                down: dn.map((x) => x / l),
                drift: v(),
            };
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
            ["HOIST_WINDOW", P.hoistWindow],
            ["FLY_WINDOW", P.flyWindow],
            ["TERMINAL_SPEED", P.terminalSpeed],
            ["INERTIA", P.inertia],
            ["MAX_TWIST", P.maxTwist],
            ["MAX_SHEAR", P.maxShear],
            ["BEND", P.maxBend],
            ["STIRRED_FROM", P.stirred[0]],
            ["STIRRED_TO", P.stirred[1]],
            ["COUPLING", P.coupling],
            ["SIDE_BIAS", P.sideBias],
            ["MAX_HANG", P.maxHang],
            ["ROOT", P.root],
            ["FACE_BIAS", P.faceBias],
            ["GRAVITY", P.gravity],
        ];
        for (const [name, value] of floats)
            expect(SILK_WAVE_SHADER).toContain(
                `const float ${name} = ${value.toFixed(6)};`,
            );
        expect(SILK_WAVE_SHADER).toContain(`const int STEPS = ${P.steps};`);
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
                drive: moving([-30, 0, 0], [0, -1, 0], SWING.header),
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
