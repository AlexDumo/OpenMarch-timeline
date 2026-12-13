// cspell:words highp
/**
 * What moves a silk at a count ({@link SilkDriveInput}), worked out from
 * where its frame is now and where it was a short while ago: the guard moves
 * plan's "Silk". The three frames come from the bake at the count and at two
 * earlier instants ({@link silkLagCounts}), never from the frames drawn
 * before, so the same count gives the same silk however the clock got there.
 *
 * A frame here is the silk frame in its performer's own space (the
 * performer standing at the origin, facing their front, +Y up), a
 * column-major 4 × 4. The performer's travel over the ground isn't in it:
 * it comes in apart, as a velocity and a turn rate.
 *
 * Also how a drive is laid out for the shader: {@link SILK_DRIVE_TEXELS}
 * RGBA texels a silk ({@link writeSilkDrive}). Pure: no three.js.
 */
import { SILK_NO_GROUND, SILK_PHYSICS, type SilkDriveInput } from "./silkWave";

type Matrix = ArrayLike<number>;

/** How far back the two earlier instants are, in counts lasting `secondsPerCount`. */
export function silkLagCounts(secondsPerCount: number): [number, number] {
    if (!(secondsPerCount > 0)) return [0, 0];
    return [
        SILK_PHYSICS.hoistWindow / secondsPerCount,
        SILK_PHYSICS.flyWindow / secondsPerCount,
    ];
}

/** The inverse of affine `m` (column-major 4 × 4) into `out` (12: 3 × 3 by columns, then the translation); false when it has none. */
function invertAffine(m: Matrix, out: number[]): boolean {
    const a = m[0],
        b = m[1],
        c = m[2],
        d = m[4],
        e = m[5],
        f = m[6],
        g = m[8],
        h = m[9],
        i = m[10];
    const A = e * i - f * h,
        B = f * g - d * i,
        C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (!(Math.abs(det) > 1e-12) || !Number.isFinite(det)) return false;
    const r = 1 / det;
    out[0] = A * r;
    out[1] = (c * h - b * i) * r;
    out[2] = (b * f - c * e) * r;
    out[3] = B * r;
    out[4] = (a * i - c * g) * r;
    out[5] = (c * d - a * f) * r;
    out[6] = C * r;
    out[7] = (b * g - a * h) * r;
    out[8] = (a * e - b * d) * r;
    for (let k = 0; k < 3; k++)
        out[9 + k] = -(
            out[k] * m[12] +
            out[3 + k] * m[13] +
            out[6 + k] * m[14]
        );
    return true;
}

/** `inv` (from {@link invertAffine}) times the direction (x, y, z), into `out` from `o`. */
function turnInto(
    inv: number[],
    x: number,
    y: number,
    z: number,
    out: number[],
    o: number,
): void {
    for (let k = 0; k < 3; k++)
        out[o + k] = inv[k] * x + inv[3 + k] * y + inv[6 + k] * z;
}

const S = {
    inv: new Array<number>(12).fill(0),
    v: [0, 0, 0],
    drive: {
        top1: [0, 0, 0],
        bottom1: [0, -1, 0],
        top2: [0, 0, 0],
        bottom2: [0, -1, 0],
        down: [0, -1, 0],
        drift: [0, 0, 0],
        height: SILK_NO_GROUND,
    } as SilkDriveInput,
};

/** Where `past` puts the silk point (0, y, 0), in the frame `inv` is the inverse of. */
function pastPoint(inv: number[], past: Matrix, y: number, out: number[]) {
    turnInto(
        inv,
        past[4] * y + past[12],
        past[5] * y + past[13],
        past[6] * y + past[14],
        out,
        0,
    );
    for (let k = 0; k < 3; k++) out[k] += inv[9 + k];
}

/**
 * The drive of a silk `header` m down its pole whose frame is `now`, and was
 * `past1` and `past2` at the two earlier instants. Its performer travels at
 * (`vx`, `vz`) m/s in their own space and turns at `turn` rad/s,
 * counterclockwise seen from above. Into `out`, which it returns; the same
 * object every call when none is given.
 */
export function silkDrive(
    now: Matrix,
    past1: Matrix,
    past2: Matrix,
    header: number,
    vx = 0,
    vz = 0,
    turn = 0,
    out: SilkDriveInput = S.drive,
): SilkDriveInput {
    const d = out as unknown as Record<
        Exclude<keyof SilkDriveInput, "height">,
        number[]
    >;
    const inv = S.inv;
    if (
        !finite(now) ||
        !finite(past1) ||
        !finite(past2) ||
        !invertAffine(now, inv)
    ) {
        // nothing to read: a still pole standing up
        for (const k of ["top1", "top2", "drift"] as const)
            d[k][0] = d[k][1] = d[k][2] = 0;
        for (const k of ["bottom1", "bottom2"] as const) {
            d[k][0] = d[k][2] = 0;
            d[k][1] = -header;
        }
        d.down[0] = d.down[2] = 0;
        d.down[1] = -1;
        out.height = SILK_NO_GROUND;
        return out;
    }
    pastPoint(inv, past1, 0, d.top1);
    pastPoint(inv, past1, -header, d.bottom1);
    pastPoint(inv, past2, 0, d.top2);
    pastPoint(inv, past2, -header, d.bottom2);
    // the ground is under the performer's feet
    out.height = now[13];
    turnInto(inv, 0, -1, 0, d.down, 0);
    const l = Math.hypot(d.down[0], d.down[1], d.down[2]) || 1;
    for (let k = 0; k < 3; k++) d.down[k] /= l;
    // the travel, and the turn about the performer's own upright where the hoist's middle is
    const rx = now[12] - (now[4] * header) / 2;
    const rz = now[14] - (now[6] * header) / 2;
    turnInto(inv, vx + turn * rz, 0, vz - turn * rx, d.drift, 0);
    return out;
}

/** Whether every entry of `m` is a number. */
function finite(m: Matrix): boolean {
    for (let k = 0; k < 16; k++) if (!Number.isFinite(m[k])) return false;
    return true;
}

/** RGBA texels a silk takes in the drive texture. */
export const SILK_DRIVE_TEXELS = 6;
/** Floats a silk takes in the drive texture. */
export const SILK_DRIVE_FLOATS = SILK_DRIVE_TEXELS * 4;

/**
 * Writes a silk's drive and phases into `data` from float `o`, as the shader
 * reads them:
 *
 * | Texel | xyz     | w           |
 * | ----- | ------- | ----------- |
 * | 0     | top1    | drift x     |
 * | 1     | bottom1 | drift y     |
 * | 2     | top2    | drift z     |
 * | 3     | bottom2 | wave phase  |
 * | 4     | down    | belly phase |
 * | 5     | height  |             |
 *
 * (the height in the last texel's x alone)
 */
export function writeSilkDrive(
    data: Float32Array,
    o: number,
    d: SilkDriveInput,
    wavePhase: number,
    bellyPhase: number,
): void {
    for (let k = 0; k < 3; k++) {
        data[o + k] = d.top1[k];
        data[o + 4 + k] = d.bottom1[k];
        data[o + 8 + k] = d.top2[k];
        data[o + 12 + k] = d.bottom2[k];
        data[o + 16 + k] = d.down[k];
    }
    data[o + 3] = d.drift[0];
    data[o + 7] = d.drift[1];
    data[o + 11] = d.drift[2];
    data[o + 15] = wavePhase;
    data[o + 19] = bellyPhase;
    const h = d.height ?? SILK_NO_GROUND;
    data[o + 20] = Number.isFinite(h) ? h : SILK_NO_GROUND;
    data[o + 21] = data[o + 22] = data[o + 23] = 0;
}

/** The drive and phases {@link writeSilkDrive} wrote at float `o` of `data`. */
export function readSilkDrive(
    data: ArrayLike<number>,
    o: number,
): { drive: SilkDriveInput; wavePhase: number; bellyPhase: number } {
    const v = (t: number) => [
        data[o + t * 4],
        data[o + t * 4 + 1],
        data[o + t * 4 + 2],
    ];
    return {
        drive: {
            top1: v(0),
            bottom1: v(1),
            top2: v(2),
            bottom2: v(3),
            down: v(4),
            drift: [data[o + 3], data[o + 7], data[o + 11]],
            height: data[o + 20],
        },
        wavePhase: data[o + 15],
        bellyPhase: data[o + 19],
    };
}

/** The shader's copy of {@link readSilkDrive}: `silkDriveAt(tex, silk, phases)`. */
export const silkDriveShader = (perRow: number) => /* glsl */ `
SilkDrive silkDriveAt(highp sampler2D tex, int silk, out vec2 phases) {
  ivec2 at = ivec2((silk % ${perRow}) * ${SILK_DRIVE_TEXELS}, silk / ${perRow});
  vec4 a = texelFetch(tex, at, 0);
  vec4 b = texelFetch(tex, at + ivec2(1, 0), 0);
  vec4 c = texelFetch(tex, at + ivec2(2, 0), 0);
  vec4 d = texelFetch(tex, at + ivec2(3, 0), 0);
  vec4 e = texelFetch(tex, at + ivec2(4, 0), 0);
  float height = texelFetch(tex, at + ivec2(5, 0), 0).x;
  phases = vec2(d.w, e.w);
  return SilkDrive(a.xyz, b.xyz, c.xyz, d.xyz, e.xyz, vec3(a.w, b.w, c.w), height);
}
`;

/**
 * The event of a performer's Horn/Equipment `events` (in order of `from`)
 * that was playing at count clock `count`, a moment before the one playing
 * now (`now`, its index; below 0 when none is known): the last one starting
 * at or before `count`. Undefined when the performer held another piece then
 * (an Equipment cue's `held`): that piece's hands say nothing of where this
 * one's pole was, so the silk takes this piece as held all along and doesn't
 * whip on a change of piece.
 */
export function pastHornEvent<E extends { from: number; held?: number }>(
    events: readonly E[],
    count: number,
    now: number,
): E | undefined {
    if (events.length === 0) return undefined;
    // a moment ago is this event or, just after a change, the one before
    let i =
        now > 0 && now < events.length && events[now].from > count
            ? now - 1
            : now;
    if (!(i >= 0 && i < events.length && events[i].from <= count)) i = 0;
    while (i + 1 < events.length && events[i + 1].from <= count) i++;
    const e = events[i];
    if (
        now >= 0 &&
        now < events.length &&
        (events[now].held ?? 0) !== (e.held ?? 0)
    )
        return undefined;
    return e;
}
