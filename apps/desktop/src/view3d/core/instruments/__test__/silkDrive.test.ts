// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    SILK_DRIVE_FLOATS,
    SILK_DRIVE_TEXELS,
    pastHornEvent,
    readSilkDrive,
    silkDrive,
    silkDriveShader,
    silkLagCounts,
    writeSilkDrive,
} from "../silkDrive";
import {
    SILK_NO_GROUND,
    SILK_PHYSICS,
    silkRestDrive,
    silkStripForces,
    type SilkDriveInput,
} from "../silkWave";

const { hoistWindow: T1, flyWindow: T2 } = SILK_PHYSICS;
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
    top1: [...Array.from(d.top1)],
    bottom1: [...Array.from(d.bottom1)],
    top2: [...Array.from(d.top2)],
    bottom2: [...Array.from(d.bottom2)],
    down: [...Array.from(d.down)],
    drift: [...Array.from(d.drift)],
});
const close = (a: ArrayLike<number>, b: number[], digits = 9) => {
    for (let k = 0; k < 3; k++) expect(a[k]).toBeCloseTo(b[k], digits);
};

describe("silkLagCounts", () => {
    it("turns the two windows into counts at the tempo", () => {
        // 120 bpm: half a second a count
        expect(silkLagCounts(0.5)).toEqual([T1 / 0.5, T2 / 0.5]);
        expect(silkLagCounts(0.25)[1]).toBeCloseTo(1.2, 9);
        expect(silkLagCounts(0)).toEqual([0, 0]);
    });
});

describe("silkDrive", () => {
    it("is a still pole when the frame hasn't moved, with the ground where it is", () => {
        const up = frame(0, [0.3, 1.8, 0.2]);
        const d = silkDrive(up, up, up, H);
        expect(copy(d)).toEqual(copy(silkRestDrive(H)));
        // the pole level, its top toward the performer's left (−X): the silk's +X points up
        const level = frame(Math.PI / 2, [0, 1.2, 0]);
        const l = silkDrive(level, level, level, H);
        close(l.down, [-1, 0, 0]);
        close(l.bottom1, [0, -H, 0]);
        // upside down
        const over = frame(Math.PI);
        close(silkDrive(over, over, over, H).down, [0, 1, 0]);
        // turned about the upright, the ground is still toward the butt
        const yawed = frame(0, [0, 0, 0], 1.1);
        close(silkDrive(yawed, yawed, yawed, H).down, [0, -1, 0]);
    });

    it("reads a pole that travels as its speed through the air, in the silk's own frame", () => {
        // 2 m/s toward the performer's front (+Z), the silk frame turned a quarter about the upright
        const at = (t: number) => frame(0, [0, 1.5, -2 * t], Math.PI / 2);
        const d = silkDrive(at(0), at(T1), at(T2), H);
        // the frame's +X is the performer's −Z there: it moves toward its −X
        for (const depth of [0, 0.5, 1]) {
            const f = silkStripForces(depth, H, d);
            close(f.v1, [-2, 0, 0]);
            close(f.v2, [-2, 0, 0]);
            // steady: no acceleration, only gravity
            close(f.base, [0, -1, 0]);
        }
    });

    it("reads a pole that swings: faster the farther from the turn's center", () => {
        // swinging about the hoist's top at 3 rad/s
        const at = (t: number) => frame(-3 * t);
        const d = silkDrive(at(0), at(T1), at(T2), H);
        close(d.top1, [0, 0, 0]);
        const top = silkStripForces(0, H, { ...d });
        const bottom = silkStripForces(1, H, { ...d });
        expect(Math.hypot(...bottom.v1)).toBeGreaterThan(
            2.5 * Math.hypot(...top.v1),
        );
        // the bottom of the hoist moves at about 3 rad/s × its distance (strips share half their motion)
        expect(Math.hypot(...bottom.v1)).toBeCloseTo(3 * 0.75 * H, 1);
    });

    it("adds the performer's travel and turn as drift", () => {
        const f = frame(0, [0.4, 1.5, 0.1], Math.PI / 2);
        // traveling at (1, 2) in their own space
        close(silkDrive(f, f, f, H, 1, 2).drift, [-2, 0, 1]);
        // turning counterclockwise seen from above, 2 rad/s: the pole, 0.4 to their left
        // and 0.1 in front, sweeps at ω × r = (2 × 0.1, 0, −2 × 0.4)
        const g = frame(0, [0.4, 1.5, 0.1]);
        close(silkDrive(g, g, g, H, 0, 0, 2).drift, [0.2, 0, -0.8]);
    });

    it("gives the same drive for the same frames, whatever it worked out before", () => {
        const at = (t: number) => frame(0.4 - 2 * t, [0.2 * t, 1.4, t * t]);
        const first = copy(silkDrive(at(0), at(T1), at(T2), H, 0.3, 1, 0.2));
        silkDrive(frame(1), frame(2), frame(3), H);
        expect(copy(silkDrive(at(0), at(T1), at(T2), H, 0.3, 1, 0.2))).toEqual(
            first,
        );
    });

    it("falls back to a still pole on a frame it can't read", () => {
        const flat = new Array<number>(16).fill(0);
        const nan = frame(0).map(() => Number.NaN);
        for (const bad of [flat, nan]) {
            expect(copy(silkDrive(bad, frame(0), frame(0), H))).toEqual(
                copy(silkRestDrive(H)),
            );
        }
        expect(copy(silkDrive(frame(0), nan, frame(0), H))).toEqual(
            copy(silkRestDrive(H)),
        );
    });
});

describe("the drive texture", () => {
    it("holds a drive and its phases in six texels, and reads them back", () => {
        expect(SILK_DRIVE_TEXELS).toBe(6);
        const d: SilkDriveInput = {
            top1: [1, 2, 3],
            bottom1: [4, 5, 6],
            top2: [7, 8, 9],
            bottom2: [10, 11, 12],
            down: [13, 14, 15],
            drift: [16, 17, 18],
            height: 21,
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
        expect(Array.from(data.subarray(24, 48))).toEqual([
            1, 2, 3, 16, 4, 5, 6, 17, 7, 8, 9, 18, 10, 11, 12, 19, 13, 14, 15,
            20, 21, 0, 0, 0,
        ]);
        // a silk with no ground under it is given one far below
        writeSilkDrive(data, 0, { ...d, height: undefined }, 0, 0);
        expect(data[20]).toBe(SILK_NO_GROUND);
        const glsl = silkDriveShader(256);
        expect(glsl).toContain("(silk % 256) * 6");
        expect(glsl).toContain(
            "SilkDrive(a.xyz, b.xyz, c.xyz, d.xyz, e.xyz, vec3(a.w, b.w, c.w), height)",
        );
        expect(glsl).toContain("phases = vec2(d.w, e.w)");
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
