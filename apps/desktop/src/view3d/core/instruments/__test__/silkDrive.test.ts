// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    SILK_DRIVE_FLOATS,
    SILK_DRIVE_TEXELS,
    SILK_FIGURE_FAN,
    SILK_READ_SECONDS,
    pastHornEvent,
    readSilkDrive,
    silkDrive,
    silkDriveShader,
    silkLagCounts,
    silkSpread,
    silkTravel,
    silkTravelAt,
    silkTravelCounts,
    writeSilkDrive,
} from "../silkDrive";
import {
    SILK_NO_GROUND,
    silkHang,
    silkPoint,
    silkRestDrive,
    silkStreams,
    type SilkDriveInput,
} from "../silkWave";

const H = 0.9;

/** A frame turned `a` radians about the performer's Z (their front), then about Y by `yaw`, at `at`. */
function frame(a: number, at = [0, 0, 0], yaw = 0): number[] {
    const c = Math.cos(a),
        s = Math.sin(a),
        cy = Math.cos(yaw),
        sy = Math.sin(yaw);
    // Ry(yaw) · Rz(a), column-major
    return [
        cy * c,
        s,
        -sy * c,
        0,
        -cy * s,
        c,
        sy * s,
        0,
        sy,
        0,
        cy,
        0,
        at[0],
        at[1],
        at[2],
        1,
    ];
}

const copy = (d: SilkDriveInput): SilkDriveInput => ({
    tops: d.tops.map((v) => Array.from(v)),
    bottoms: d.bottoms.map((v) => Array.from(v)),
    down: [...Array.from(d.down)],
    drift: [...Array.from(d.drift)],
});
/** The frames a pole whose frame was `at(t)` `t` seconds ago gives `silkDrive`: now, and each read. */
const read = (at: (t: number) => number[]): [number[], number[][]] => [
    at(0),
    SILK_READ_SECONDS.map(at),
];
const close = (a: ArrayLike<number>, b: number[], digits = 9) => {
    for (let k = 0; k < 3; k++) expect(a[k]).toBeCloseTo(b[k], digits);
};

describe("silkLagCounts", () => {
    it("reads five moments back, 0.12 s apart, in counts at the tempo", () => {
        expect(SILK_READ_SECONDS.map((x) => Math.round(x * 100))).toEqual([
            12, 24, 36, 48, 60,
        ]);
        // 120 bpm: half a second a count
        const lags = silkLagCounts(0.5);
        expect(lags).toHaveLength(5);
        expect(lags[0]).toBeCloseTo(0.24, 9);
        expect(lags[4]).toBeCloseTo(1.2, 9);
        expect(silkLagCounts(0)).toEqual([0, 0, 0, 0, 0]);
    });
});

describe("silkDrive", () => {
    it("is a still pole when the frame hasn't moved, with the ground where it is", () => {
        const up = frame(0, [0.3, 1.8, 0.2]);
        const d = silkDrive(...read(() => up), H);
        expect(copy(d)).toEqual(copy(silkRestDrive(H)));
        expect(d.height).toBeCloseTo(1.8, 9);
        // and it hangs as a still silk does from that pole
        close(d.hang!, silkHang([0, -1, 0]));
        // the pole level, its top toward the performer's left (−X): the silk's +X points up
        const level = frame(Math.PI / 2, [0, 1.2, 0]);
        const l = silkDrive(...read(() => level), H);
        close(l.down, [-1, 0, 0]);
        close(l.bottoms[0], [0, -H, 0]);
        close(l.bottoms[4], [0, -H, 0]);
        close(l.hang!, silkHang([-1, 0, 0]));
        // upside down
        const over = frame(Math.PI);
        close(silkDrive(...read(() => over), H).down, [0, 1, 0]);
        // turned about the upright, the ground is still toward the butt
        const yawed = frame(0, [0, 0, 0], 1.1);
        close(silkDrive(...read(() => yawed), H).down, [0, -1, 0]);
    });

    it("reads a pole that travels as its speed through the air, in the silk's own frame", () => {
        // 2 m/s toward the performer's front (+Z), the silk frame turned a quarter about the upright
        const d = silkDrive(
            ...read((t) => frame(0, [0, 1.5, -2 * t], Math.PI / 2)),
            H,
        );
        // the frame's +X is the performer's −Z there: it moves toward its −X
        for (const depth of [0, 0.5, 1]) {
            const f = silkStreams(depth, H, d);
            for (const v of f.v) close(v, [-2, 0, 0]);
            // steady: its whole weight
            expect(f.weight).toBeCloseTo(1, 9);
        }
    });

    it("reads a pole that swings: faster the farther from the turn's center", () => {
        // swinging about the hoist's top at 3 rad/s
        const d = silkDrive(...read((t) => frame(-3 * t)), H);
        for (const top of d.tops) close(top, [0, 0, 0]);
        const top = silkStreams(0, H, d).v[0];
        const bottom = silkStreams(1, H, d).v[0];
        expect(Math.hypot(...bottom)).toBeGreaterThan(2.5 * Math.hypot(...top));
        // the bottom of the hoist moves at about 3 rad/s × its distance (strips share half their motion)
        expect(Math.hypot(...bottom)).toBeCloseTo(3 * 0.75 * H, 1);
    });

    it("adds the performer's travel and turn as drift", () => {
        const f = frame(0, [0.4, 1.5, 0.1], Math.PI / 2);
        // traveling at (1, 2) in their own space
        close(silkDrive(...read(() => f), H, 1, 2).drift, [-2, 0, 1]);
        // turning counterclockwise seen from above, 2 rad/s: the pole, 0.4 to their left
        // and 0.1 in front, sweeps at ω × r = (2 × 0.1, 0, −2 × 0.4)
        const g = frame(0, [0.4, 1.5, 0.1]);
        close(silkDrive(...read(() => g), H, 0, 0, 2).drift, [0.2, 0, -0.8]);
    });

    it("remembers how it hung: a pole that leans over past upright takes the silk across over 0.6 s", () => {
        // leaning 30 degrees one way, then at once 30 degrees the other
        const lean = Math.PI / 6;
        const hangAfter = (ago: number) => [
            ...silkDrive(...read((t) => frame(t > ago ? lean : -lean)), H)
                .hang!,
        ];
        const before = [...silkDrive(...read(() => frame(lean)), H).hang!];
        const after = [...silkDrive(...read(() => frame(-lean)), H).hang!];
        // the two hangs are on opposite sides of the pole (told in the frame as it is now)
        expect(after[0]).toBeGreaterThan(0.3);
        // just after, it still hangs mostly as it did, seen from the pole as it now stands
        const just = hangAfter(0.01);
        const mid = hangAfter(0.3);
        const done = hangAfter(0.61);
        close(done, after);
        const toAfter = (h: number[]) =>
            Math.acos(
                Math.min(
                    h[0] * after[0] + h[1] * after[1] + h[2] * after[2],
                    1,
                ),
            );
        expect(toAfter(just)).toBeGreaterThan(toAfter(mid));
        expect(toAfter(mid)).toBeGreaterThan(0.05);
        // a unit vector all the way
        for (const h of [before, just, mid, done])
            expect(Math.hypot(...h)).toBeCloseTo(1, 9);
        // a mirror image hangs out of its other face
        const m = silkDrive(...read(() => frame(0)), H, 0, 0, 0, -1).hang!;
        expect(m[2]).toBeCloseTo(-silkHang([0, -1, 0])[2], 9);
    });

    it("tells a fast spin, a wag and one quick move apart by how the pole turned between its reads", () => {
        // still, and a drop spin's turn a second: neither
        const still = silkDrive(...read(() => frame(0)), H);
        expect([still.wag, still.spun]).toEqual([0, 0]);
        const drop = silkDrive(...read((t) => frame(-2 * Math.PI * t)), H);
        expect([drop.wag, drop.spun]).toEqual([0, 0]);
        // double time's two turns a second: a fast spin, from its first read
        const double = (t: number) => frame(-4 * Math.PI * t);
        expect(silkDrive(...read(double), H).spun).toBe(1);
        expect(
            silkDrive(...read((t) => double(Math.min(t, 0.12))), H).spun,
        ).toBe(1);
        // and remembered once it has stopped, as long as two reads running were in it
        const stopped = (ago: number) =>
            silkDrive(...read((t) => double(Math.max(t - ago, 0))), H).spun;
        expect(stopped(0.2)).toBe(1);
        expect(stopped(0.5)).toBe(0);
        // one quick move between two reads is a spin only while it is the last read
        const flick = (ago: number) =>
            silkDrive(
                ...read((t) =>
                    frame(-1.4 * Math.min(Math.max((t - ago) / 0.1, 0), 1)),
                ),
                H,
            ).spun;
        expect(flick(0)).toBeGreaterThan(0.9);
        expect(flick(0.13)).toBe(0);
        // a flutter: 32 degrees each side, there and back twice a count at 120
        const wag = (t: number) =>
            frame(0.56 * Math.sin(2 * Math.PI * (t / 0.5)));
        const fluttered = silkDrive(...read(wag), H);
        expect(fluttered.wag).toBe(1);
        expect(fluttered.spun).toBe(0);
    });

    it("leaves a fast spin's reads out of how it hangs, and hangs a wagging pole's silk from where it stands on the whole", () => {
        const rest = [...silkDrive(...read(() => frame(0)), H).hang!];
        // stopped a moment ago out of two turns a second: only the still reads count
        const spun = silkDrive(
            ...read((t) => frame(-4 * Math.PI * Math.max(t - 0.13, 0))),
            H,
        );
        close(spun.hang!, rest, 6);
        // wagging about upright: as it hangs from an upright pole, whichever side it is on
        for (const phase of [0, 0.1, 0.2, 0.3]) {
            const d = silkDrive(
                ...read((t) =>
                    frame(0.56 * Math.sin(2 * Math.PI * ((t + phase) / 0.5))),
                ),
                H,
            );
            expect(d.wag).toBe(1);
            const now = frame(0.56 * Math.sin(2 * Math.PI * (phase / 0.5)));
            // the upright pole's hang, told in the frame the pole is in now
            const c = now[0];
            const sn = now[1];
            const want = [
                c * rest[0] + sn * rest[1],
                -sn * rest[0] + c * rest[1],
                rest[2],
            ];
            const dot =
                d.hang![0] * want[0] +
                d.hang![1] * want[1] +
                d.hang![2] * want[2];
            // within 25 degrees: the pole's mean over six reads is near upright, not on it
            expect(dot).toBeGreaterThan(Math.cos((25 * Math.PI) / 180));
        }
    });

    it("gives the same drive for the same frames, whatever it worked out before", () => {
        const at = (t: number) => frame(0.4 - 2 * t, [0.2 * t, 1.4, t * t]);
        const whole = (d: SilkDriveInput) => ({
            ...copy(d),
            hang: [...Array.from(d.hang!)],
            height: d.height,
        });
        const first = whole(silkDrive(...read(at), H, 0.3, 1, 0.2));
        silkDrive(...read((t) => frame(1 + t)), H);
        expect(whole(silkDrive(...read(at), H, 0.3, 1, 0.2))).toEqual(first);
    });

    it("falls back to a still pole on a frame it can't read", () => {
        const flat = new Array<number>(16).fill(0);
        const nan = frame(0).map(() => Number.NaN);
        const good = SILK_READ_SECONDS.map(() => frame(0));
        for (const bad of [flat, nan])
            expect(copy(silkDrive(bad, good, H))).toEqual(
                copy(silkRestDrive(H)),
            );
        // one read it can't make, or too few of them
        expect(
            copy(silkDrive(frame(0), [...good.slice(0, 3), nan, good[4]], H)),
        ).toEqual(copy(silkRestDrive(H)));
        expect(copy(silkDrive(frame(0), good.slice(0, 2), H))).toEqual(
            copy(silkRestDrive(H)),
        );
    });
});

describe("the body a silk goes around", () => {
    it("stands at the performer's feet, in the silk's frame, as tall as it is told", () => {
        // the silk frame 0.4 m to the performer's side and 1.5 m up, leaning 0.3 rad
        const now = frame(0.3, [0.4, 1.5, 0.1]);
        const d = silkDrive(...read(() => now), H, 0, 0, 0, 1, 1.75);
        const b = d.body!;
        expect(b[3]).toBe(1.75);
        // back in the performer's space it is their origin
        for (let r = 0; r < 3; r++)
            expect(
                now[r] * b[0] +
                    now[4 + r] * b[1] +
                    now[8 + r] * b[2] +
                    now[12 + r],
            ).toBeCloseTo(0, 9);
        // no height given, or nothing to read: no body
        expect(silkDrive(...read(() => now), H).body![3]).toBe(0);
        const nan = frame(0).map(() => NaN);
        expect(
            Array.from(silkDrive(nan, [], H, 0, 0, 0, 1, 1.75).body!),
        ).toEqual([0, 0, 0, 0]);
    });
});

describe("the way a silk comes around", () => {
    /** `around` in the performer's space, for a pole standing at `at`. */
    const around = (
        at: number[],
        {
            a = 0,
            yaw = 0,
            mirror = 1,
            height = 1.75,
            vx = 0,
            vz = 0,
            turn = 0,
        } = {},
    ) => {
        const now = frame(a, at, yaw);
        const d = silkDrive(
            ...read(() => now),
            H,
            vx,
            vz,
            turn,
            mirror,
            height,
        );
        const [x, z] = Array.from(d.around!);
        return [0, 1, 2].map((r) => now[r] * x + now[8 + r] * z);
    };

    it("is to the side of the body the pole is on, whichever way the silk faces", () => {
        for (const yaw of [0, 1, 2.5, -2]) {
            close(around([0, 1.5, 0.4], { yaw }), [0, 0, 1], 6);
            close(around([0, 1.5, -0.4], { yaw }), [0, 0, -1], 6);
            close(around([0.5, 1.5, 0], { yaw }), [1, 0, 0], 6);
            close(around([0, 1.5, 0.4], { yaw, mirror: -1 }), [0, 0, 1], 6);
        }
    });

    it("is out of the silk's own face with no body, or with the pole through it or over it", () => {
        close(around([0, 1.5, -0.4], { height: 0 }), [0, 0, 1]);
        close(around([0, 1.5, -0.4], { height: 0, mirror: -1 }), [0, 0, -1]);
        close(around([0, 1.5, -0.05]), [0, 0, 1]);
        // level across, straight over the head
        close(around([-H / 2, 2.3, 0], { a: Math.PI / 2 }), [0, 0, 1]);
    });

    it("is out of the silk's own face for a performer who travels, or turns", () => {
        const behind = [0, 1.5, -0.4];
        for (const v of [{ vz: 1.14 }, { vz: -0.3 }, { vx: 0.1 }, { turn: -1 }])
            close(around(behind, v), [0, 0, 1], 6);
        close(around(behind, { vz: 0.005 }), [0, 0, -1], 6);
    });

    it("is out of its face under a level pole over the head, until that is well clear", () => {
        const level = { a: Math.PI / 2 };
        close(around([-H / 2, 1.83, -0.2], level), [0, 0, 1], 6);
        close(around([-H / 2, 1.83, -0.35], level), [0, 0, -1], 6);
        // at the chest, or not level, it is on its side
        close(around([-H / 2, 1.2, -0.2], level), [0, 0, -1], 6);
        expect(around([-H / 4, 2, -0.2], { a: 0.9 })[2]).toBeLessThan(-0.9);
    });
});

describe("how far a silk's performer is traveling", () => {
    const counts = (n: number, from: number, to: number) =>
        Array.from({ length: n }, (_, k) => (k >= from && k < to ? 1 : 0));

    it("is by the ground speed or the turn: a step, not a sway", () => {
        expect(silkTravel(0)).toBe(0);
        expect(silkTravel(0.005, 0.01)).toBe(0);
        expect(silkTravel(0.1)).toBe(1);
        expect(silkTravel(0, -0.5)).toBe(1);
    });

    it("changes only in a hold, over a count", () => {
        const t = silkTravelCounts(counts(24, 10, 24), [{ from: 4, to: 4 }]);
        expect(Array.from(t)).toEqual(counts(24, 10, 24));
        expect(silkTravelAt(t, 9.5)).toBe(0);
        expect(silkTravelAt(t, 10)).toBeCloseTo(0.5, 9);
        expect(silkTravelAt(t, 10.5)).toBe(1);
        expect(silkTravelAt(t, 99)).toBe(1);
        expect(silkTravelAt(new Float64Array(0), 3)).toBe(0);
    });

    it("is one thing through a move and the counts beside it", () => {
        // steps off in the last count of a move: traveling from a count before it
        const t = silkTravelCounts(counts(24, 11, 24), [{ from: 8, to: 12 }]);
        for (let c = 7.5; c < 24; c += 0.25) expect(silkTravelAt(t, c)).toBe(1);
        expect(silkTravelAt(t, 6.5)).toBe(0);
        // a move done standing, well before the step-off, stays a standing one
        const s = silkTravelCounts(counts(24, 16, 24), [{ from: 8, to: 12 }]);
        for (let c = 7; c < 13.5; c += 0.25) expect(silkTravelAt(s, c)).toBe(0);
        // two with no room between them are one
        const two = silkTravelCounts(counts(24, 13, 24), [
            { from: 4, to: 8 },
            { from: 9, to: 12.5 },
        ]);
        for (let c = 3.5; c < 24; c += 0.25)
            expect(silkTravelAt(two, c)).toBe(1);
    });
});

describe("silkSpread", () => {
    it("lays a leaning pole's silk out level, square to the pole, away from the performer", () => {
        for (const [lean, at] of [
            [0.3, [0.4, 1.5, 0.1]],
            [-0.5, [-0.3, 1.4, 0.2]],
            [1.2, [0.2, 1.1, -0.3]],
        ] as const) {
            const now = frame(lean, [...at], 0.7);
            const d = silkDrive(...read(() => now), H, 0, 0, 0, 1, 1.75);
            expect(d.fan).toBe(0);
            silkSpread(d, H);
            expect(d.fan).toBe(SILK_FIGURE_FAN);
            const hang = d.hang!;
            expect(Math.hypot(hang[0], hang[1], hang[2])).toBeCloseTo(1, 9);
            // level, and square to the pole
            expect(
                hang[0] * d.down[0] + hang[1] * d.down[1] + hang[2] * d.down[2],
            ).toBeCloseTo(0, 9);
            expect(hang[1]).toBeCloseTo(0, 9);
            // away: from the feet toward the hoist's middle
            const b = d.body!;
            expect(
                hang[0] * -b[0] + hang[1] * (-H / 2 - b[1]) + hang[2] * -b[2],
            ).toBeGreaterThan(0);
        }
    });

    it("is the same whichever way the silk comes around: a figure's is still", () => {
        const now = frame(0.5, [0.3, 1.4, 0.3], 0.7);
        const d = silkDrive(...read(() => now), H, 0, 0, 0, 1, 1.75);
        silkSpread(d, H);
        const corner = (around: number[]) => {
            const p = [0, 0, 0];
            silkPoint(
                1,
                0.3,
                {
                    fly: 1.37,
                    header: H,
                    mirror: 1,
                    wavePhase: 0,
                    bellyPhase: 0,
                    drive: { ...d, around },
                },
                p,
            );
            return p;
        };
        close(corner([0, 1]), corner([-1, 0]), 12);
    });

    it("lays an upright pole's silk out level along its fly", () => {
        const d = silkDrive(...read(() => frame(0)), H);
        silkSpread(d, H);
        close(d.hang!, [1, 0, 0]);
    });
});

describe("the drive texture", () => {
    it("holds a drive and its phases in fourteen texels, and reads them back", () => {
        expect(SILK_DRIVE_TEXELS).toBe(14);
        const d: SilkDriveInput = {
            tops: [0, 1, 2, 3, 4].map((j) => [100 + j, 110 + j, 120 + j]),
            bottoms: [0, 1, 2, 3, 4].map((j) => [200 + j, 210 + j, 220 + j]),
            down: [13, 14, 15],
            drift: [16, 17, 18],
            height: 21,
            hang: [22, 23, 24],
            body: [25, 26, 27, 28],
            fan: 29,
            side: [30, 31, 32],
            wag: 0.25,
            spun: 0.75,
            around: [33, 34],
            travel: 0.5,
        };
        const data = new Float32Array(SILK_DRIVE_FLOATS * 3);
        writeSilkDrive(data, SILK_DRIVE_FLOATS, d, 19, 20);
        expect(readSilkDrive(data, SILK_DRIVE_FLOATS)).toEqual({
            drive: d,
            wavePhase: 19,
            bellyPhase: 20,
        });
        // nothing outside its own texels
        expect(Array.from(data.subarray(0, SILK_DRIVE_FLOATS))).toEqual(
            new Array(SILK_DRIVE_FLOATS).fill(0),
        );
        expect(Array.from(data.subarray(SILK_DRIVE_FLOATS * 2))).toEqual(
            new Array(SILK_DRIVE_FLOATS).fill(0),
        );
        // texel by texel, as the shader unpacks them
        expect(
            Array.from(data.subarray(SILK_DRIVE_FLOATS, 2 * SILK_DRIVE_FLOATS)),
        ).toEqual([
            // the tops, with the drift and the phases
            100, 110, 120, 16, 101, 111, 121, 17, 102, 112, 122, 18, 103, 113,
            123, 19, 104, 114, 124, 20,
            // the bottoms, with the way down and the height
            200, 210, 220, 13, 201, 211, 221, 14, 202, 212, 222, 15, 203, 213,
            223, 21, 204, 214, 224, 29,
            // the hang with the wag, the body with its height, and the way
            // across it with the fast spin
            22, 23, 24, 0.25, 25, 26, 27, 28, 30, 31, 32, 0.75,
            // and the way around, with the travel
            33, 34, 0.5, 0,
        ]);
        // a silk with no ground under it is given one far below, and one with no hang of its
        // own the hang from its pole as it stands: a mirror image's out of its other face
        const bare = { ...silkRestDrive(0.9) };
        writeSilkDrive(data, 0, bare, 0, 0);
        expect(data[35]).toBe(SILK_NO_GROUND);
        const hang = silkHang([0, -1, 0]);
        for (let k = 0; k < 3; k++)
            expect(data[40 + k]).toBeCloseTo(hang[k], 6);
        writeSilkDrive(data, 0, bare, 0, 0, -1);
        expect(data[42]).toBeCloseTo(-hang[2], 6);
        // and no body, across the silk's own X
        expect(Array.from(data.subarray(44, 52))).toEqual([
            0, 0, 0, 0, 1, 0, 0, 0,
        ]);
        // it comes around by its face: a mirror image's the other
        expect(Array.from(data.subarray(52, 56))).toEqual([0, -1, 0, 0]);
        const glsl = silkDriveShader(256);
        expect(glsl).toContain("(silk % 256) * 14");
        expect(glsl).toContain("d.side = side.xyz;");
        expect(glsl).toContain("d.body = texelFetch(");
        expect(glsl).toContain("d.wag = hang.w;");
        expect(glsl).toContain("d.spun = side.w;");
        expect(glsl).toContain("d.around = way.xy;");
        expect(glsl).toContain("d.travel = way.z;");
        expect(glsl).toContain("d.top[j] = a.xyz;");
        expect(glsl).toContain("phases = vec2(top[3], top[4]);");
    });
});

describe("pastHornEvent", () => {
    // a hold, a spin from 8 that a toss cuts short at 10, the hold again from 13
    const events = [
        { from: 0, name: "hold" },
        { from: 8, name: "spin" },
        { from: 10, name: "toss" },
        { from: 13, name: "hold again" },
    ];
    const name = (count: number, now: number) =>
        pastHornEvent(events, count, now)?.name;

    it("gives the move that was cut short, just after the cut", () => {
        // the toss plays now (index 2); 0.3 s ago the spin did
        expect(name(9.6, 2)).toBe("spin");
        expect(name(10, 2)).toBe("toss");
        expect(name(10.4, 2)).toBe("toss");
        // two events back, when both changes fall inside the window
        expect(name(7.9, 2)).toBe("hold");
    });

    it("gives the same answer whatever the cursor: stale, ahead, unset or out of range", () => {
        for (const count of [-1, 0, 7.99, 8, 9.6, 10, 12.99, 13, 40])
            for (const now of [-1, 0, 1, 2, 3, 99])
                expect(name(count, now), `${count} from ${now}`).toBe(
                    name(
                        count,
                        events.findLastIndex((e) => e.from <= count),
                    ),
                );
        expect(name(-1, 0)).toBe("hold");
        expect(pastHornEvent([], 3, 0)).toBeUndefined();
    });

    it("doesn't look back past a change of piece", () => {
        const held = [
            { from: 0, held: 0, name: "rifle" },
            { from: 6, held: 0, name: "rifle toss" },
            { from: 8, held: 1, name: "flag" },
            { from: 9, held: 1, name: "flag spin" },
        ];
        // the flag is in hand now: a moment ago, in the rifle's time, says nothing of its pole
        expect(pastHornEvent(held, 7.8, 2)).toBeUndefined();
        expect(pastHornEvent(held, 8.2, 2)?.name).toBe("flag");
        expect(pastHornEvent(held, 8.9, 3)?.name).toBe("flag");
        // events with no piece of their own are all the one piece
        expect(pastHornEvent(events, 9, 3)?.name).toBe("spin");
    });
});
