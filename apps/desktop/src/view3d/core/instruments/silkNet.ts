// cspell:words highp
/**
 * The surface of a silk with momentum (trial; props-spec.md section 7, "Silk
 * with momentum"): a smooth sheet through the ends of its springs
 * (`silkSprings.ts`), evaluated per vertex. Between its strips the cloth
 * that has no room folds, a small wave runs out along it, and whatever the
 * bend would put inside the performer goes around them.
 *
 * Also how a silk is laid out for the shader ({@link writeSilkNet}). The
 * shader (`silkNetShader`) mirrors {@link silkNetPoint} line for line;
 * `silkNetShader.test.ts` runs the two on the same numbers. The silk frame,
 * the cuts, the artwork's place on the cloth and the ground are today's
 * (`silkWave.ts`). Pure: no three.js.
 */
import {
    SILK_BODY,
    SILK_CUT_SAMPLES,
    SILK_WAVE,
    silkClear,
    type SilkCutProfile,
    type SilkDriveInput,
} from "./silkWave";
import type { SilkNet } from "./silkSprings";

/** The look of the cloth between the springs. First takes, tuned by eye. */
export const SILK_CLOTH = {
    /** The running wave's height, as a share of today's: at rest, and in full air. */
    ripple: [0.12, 0.4],
    /** The air at which it is full, m/s. */
    rippleAir: 2.5,
    /** Folds down the hoist where the cloth has no room. */
    folds: 1.6,
    /** The deepest a fold may be, m. */
    foldMost: 0.07,
    /** How far each fold slants from the sleeve to the fly, radians. */
    foldSlant: 1.1,
    /** How far off the ground the cloth stays, m, and from how far above it starts to bend up from it. */
    ground: 0.022,
    groundSoft: 0.03,
} as const;

/** RGBA texels a silk takes: its springs' ends, strip by strip, then the body, the way across it with the air, and the way down with the wave. */
export const silkNetTexels = (net: SilkNet): number =>
    net.rows * net.segments + 3;

/** What a silk's surface needs besides its springs: the performer's body in the silk's frame, the air and the wave's phase. */
export interface SilkNetMore {
    /** Where the performer's feet stand, and how tall they are (m; 0 for no body). */
    body: ArrayLike<number>;
    /** Shoulder to shoulder, a unit vector. */
    side: ArrayLike<number>;
    /** The way to the ground, a unit vector. */
    down: ArrayLike<number>;
    /** The speed of the sleeve through the air, m/s. */
    air: number;
    wavePhase: number;
}

/** Writes a silk into `data` from float `o`: `ends` (3 floats a segment, strip by strip from the top, in the silk's frame) and the rest. */
export function writeSilkNet(
    data: Float32Array,
    o: number,
    net: SilkNet,
    ends: ArrayLike<number>,
    more: SilkNetMore,
): void {
    const n = net.rows * net.segments;
    for (let i = 0; i < n; i++) {
        data[o + i * 4] = ends[i * 3];
        data[o + i * 4 + 1] = ends[i * 3 + 1];
        data[o + i * 4 + 2] = ends[i * 3 + 2];
    }
    const b = o + n * 4;
    for (let k = 0; k < 4; k++) data[b + k] = more.body[k];
    for (let k = 0; k < 3; k++) {
        data[b + 4 + k] = more.side[k];
        data[b + 8 + k] = more.down[k];
    }
    data[b + 7] = more.air;
    data[b + 11] = more.wavePhase;
}

/** Cubic weights of the two points either side of `t` (0 to 1) and their neighbors, through all four. */
function cubic(t: number, out: number[]): void {
    const t2 = t * t;
    const t3 = t2 * t;
    out[0] = 0.5 * (-t + 2 * t2 - t3);
    out[1] = 0.5 * (2 - 5 * t2 + 3 * t3);
    out[2] = 0.5 * (t + 4 * t2 - 3 * t3);
    out[3] = 0.5 * (t3 - t2);
}

/**
 * Weights of points `i - 1` to `i + 2` of `n`, at `x` along them, into `out`,
 * and `i`: a smooth curve through the points, straight on past either end.
 */
function weights(x: number, n: number, out: number[]): number {
    const i = Math.min(Math.max(Math.floor(x), 0), n - 2);
    const t = x - i;
    if (t < 0 || t > 1) {
        out[0] = out[3] = 0;
        out[1] = 1 - t;
        out[2] = t;
        return i;
    }
    cubic(t, out);
    // past an end there is no point: one straight on from the last two
    if (i === 0) {
        out[1] += 2 * out[0];
        out[2] -= out[0];
        out[0] = 0;
    }
    if (i === n - 2) {
        out[2] += 2 * out[3];
        out[1] -= out[3];
        out[3] = 0;
    }
    return i;
}

const WU = [0, 0, 0, 0];
const WR = [0, 0, 0, 0];

/** The smooth sheet through the springs' ends at `u` of the fly and `depth` headers down, into `out`. */
function sheet(
    u: number,
    depth: number,
    header: number,
    data: ArrayLike<number>,
    o: number,
    net: SilkNet,
    out: number[],
): void {
    const { rows, segments } = net;
    const k = weights(u * segments, segments + 1, WU);
    const r = weights(depth * (rows - 1), rows, WR);
    out[0] = out[1] = out[2] = 0;
    for (let a = 0; a < 4; a++) {
        const wr = WR[a];
        if (wr === 0) continue;
        const row = r + a - 1;
        for (let b = 0; b < 4; b++) {
            const w = wr * WU[b];
            if (w === 0) continue;
            const col = k + b - 1;
            if (col === 0) {
                // the sleeve, on the pole
                out[1] -= (w * row * header) / (rows - 1);
                continue;
            }
            const at = o + (row * segments + col - 1) * 4;
            out[0] += w * data[at];
            out[1] += w * data[at + 1];
            out[2] += w * data[at + 2];
        }
    }
}

const TAU = Math.PI * 2;

/** How far off the sheet the cloth lies at `u`, `depth`: the folds where its strips have `room` for less of it than there is, and the wave. */
function offSheet(
    u: number,
    depth: number,
    fly: number,
    header: number,
    room: number,
    air: number,
    phase: number,
    mirror: number,
): number {
    const C = SILK_CLOTH;
    const spare = Math.max(1 - room, 0);
    const env = u * (2 - u);
    const deep = Math.min(
        ((2 * header) / (TAU * C.folds)) * (spare / Math.sqrt(spare + 0.04)),
        C.foldMost,
    );
    const fold = deep * Math.sin(TAU * C.folds * depth + C.foldSlant * u + 0.6);
    const lift = Math.min(air / C.rippleAir, 1);
    const wave =
        SILK_WAVE.amplitude *
        (C.ripple[0] + (C.ripple[1] - C.ripple[0]) * lift) *
        Math.sin((TAU / SILK_WAVE.wavelength) * u * fly - 1.5 * depth - phase);
    return mirror * env * (fold + wave);
}

/** How far along the cloth the slopes are taken: of the fly, and of the hoist. */
const SLOPE_U = 0.01;
const SLOPE_DEPTH = 0.02;

const DRIVE: SilkDriveInput = {
    tops: [],
    bottoms: [],
    down: [0, -1, 0],
    drift: [0, 0, 0],
    body: [0, 0, 0, 0],
    side: [1, 0, 0],
};

/**
 * The silk's point at (u, v), u from the pole (0) to the fly (1) and v from
 * the bottom (0) to the top (1), in the silk frame, and its unit normal (the
 * side the grid's winding faces), from what {@link writeSilkNet} wrote at
 * float `o` of `data`.
 */
// eslint-disable-next-line max-lines-per-function -- line for line with the shader's copy
export function silkNetPoint(
    u: number,
    v: number,
    size: { fly: number; header: number; mirror: number; cut?: SilkCutProfile },
    data: ArrayLike<number>,
    o: number,
    net: SilkNet,
    pos: number[] | Float32Array,
    normal: number[] | Float32Array,
): void {
    const { fly: W, header: H } = size;
    const m = size.mirror < 0 ? -1 : 1;
    const b = o + net.rows * net.segments * 4;
    const body = DRIVE.body as number[];
    const side = DRIVE.side as number[];
    const down = DRIVE.down as number[];
    for (let k = 0; k < 4; k++) body[k] = data[b + k];
    for (let k = 0; k < 3; k++) {
        side[k] = data[b + 4 + k];
        down[k] = data[b + 8 + k];
    }
    const air = data[b + 7];
    const phase = data[b + 11];
    // the Cut's top and bottom at u, and their slopes along u
    let top = 0;
    let bot = 1;
    let dTop = 0;
    let dBot = 0;
    if (size.cut) {
        const { cut } = size;
        const f = Math.min(Math.max(u, 0), 1) * SILK_CUT_SAMPLES;
        const i = Math.min(Math.floor(f), SILK_CUT_SAMPLES - 1);
        const w = f - i;
        top = cut.top[i] + w * (cut.top[i + 1] - cut.top[i]);
        bot = cut.bottom[i] + w * (cut.bottom[i + 1] - cut.bottom[i]);
        dTop = (cut.top[i + 1] - cut.top[i]) * SILK_CUT_SAMPLES;
        dBot = (cut.bottom[i + 1] - cut.bottom[i]) * SILK_CUT_SAMPLES;
    }
    const depth = top + (1 - v) * (bot - top);
    const dDepth = dTop + (1 - v) * (dBot - dTop);
    const p = [0, 0, 0];
    const pu = [0, 0, 0];
    const pd = [0, 0, 0];
    sheet(u, depth, H, data, o, net, p);
    sheet(u + SLOPE_U, depth, H, data, o, net, pu);
    sheet(u, depth + SLOPE_DEPTH, H, data, o, net, pd);
    // the sheet's own face (∂u × −∂depth), and how much room its strips have
    const ex = pu[0] - p[0];
    const ey = pu[1] - p[1];
    const ez = pu[2] - p[2];
    const fx = p[0] - pd[0];
    const fy = p[1] - pd[1];
    const fz = p[2] - pd[2];
    let nx = ey * fz - ez * fy;
    let ny = ez * fx - ex * fz;
    let nz = ex * fy - ey * fx;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    // closed up, it has no face: toward its own
    const firm = nl / (nl + 1e-6);
    nx = (firm * nx) / (nl || 1);
    ny = (firm * ny) / (nl || 1);
    nz = (firm * nz) / (nl || 1) + (1 - firm);
    const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
    // (what is across the fly's run: a strip slid along it takes no room)
    const fe = (fx * ex + fy * ey + fz * ez) / el;
    const room =
        Math.sqrt(Math.max(fx * fx + fy * fy + fz * fz - fe * fe, 0)) /
        (SLOPE_DEPTH * H);
    const z = offSheet(u, depth, W, H, room, air, phase, m);
    const zu = offSheet(u + SLOPE_U, depth, W, H, room, air, phase, m);
    const zd = offSheet(u, depth + SLOPE_DEPTH, W, H, room, air, phase, m);
    place(p, z, nx, ny, nz, u * W);
    place(pu, zu, nx, ny, nz, (u + SLOPE_U) * W);
    place(pd, zd, nx, ny, nz, u * W);
    for (let k = 0; k < 3; k++) pos[k] = p[k];
    // ∂P/∂u along the cut's own line, and ∂P/∂v
    const gx = (pd[0] - p[0]) / SLOPE_DEPTH;
    const gy = (pd[1] - p[1]) / SLOPE_DEPTH;
    const gz = (pd[2] - p[2]) / SLOPE_DEPTH;
    const ux = (pu[0] - p[0]) / SLOPE_U + dDepth * gx;
    const uy = (pu[1] - p[1]) / SLOPE_U + dDepth * gy;
    const uz = (pu[2] - p[2]) / SLOPE_U + dDepth * gz;
    const cx = -(uy * gz - uz * gy);
    const cy = -(uz * gx - ux * gz);
    const cz = -(ux * gy - uy * gx);
    const l = Math.sqrt(cx * cx + cy * cy + cz * cz);
    normal[0] = l > 1e-6 ? cx / l : nx;
    normal[1] = l > 1e-6 ? cy / l : ny;
    normal[2] = l > 1e-6 ? cz / l : nz;
}

const CLEAR = [0, 0, 0];
/** How much farther than straight out it is to go level out of the neck's crease. */
const LEVEL = 2;

/** Moves `p`, `out` m from the pole, `z` m off the sheet along its face, and out of the performer's body. */
function place(
    p: number[],
    z: number,
    nx: number,
    ny: number,
    nz: number,
    out: number,
): void {
    p[0] += z * nx;
    p[1] += z * ny;
    p[2] += z * nz;
    const inside = silkClear(p, DRIVE, CLEAR);
    if (inside < 0) {
        const held = Math.min(out / SILK_BODY.fade, 1);
        for (let k = 0; k < 3; k++) p[k] -= inside * held * CLEAR[k];
        // out of the head can be into the shoulders: level out of both then
        const still = silkClear(p, DRIVE, CLEAR);
        if (still < 0) {
            const b = DRIVE.body!;
            const d = DRIVE.down;
            let t = 0;
            for (let k = 0; k < 3; k++) t += (p[k] - b[k]) * d[k];
            for (let k = 0; k < 3; k++) CLEAR[k] = p[k] - b[k] - t * d[k];
            const l = Math.hypot(CLEAR[0], CLEAR[1], CLEAR[2]) + 1e-6;
            for (let k = 0; k < 3; k++)
                p[k] -= ((LEVEL * still * held) / l) * CLEAR[k];
        }
    }
    if (!(DRIVE.body![3] > 0)) return;
    // above the ground its performer stands on, bending up from it
    const b = DRIVE.body!;
    const d = DRIVE.down;
    const high =
        (b[0] - p[0]) * d[0] + (b[1] - p[1]) * d[1] + (b[2] - p[2]) * d[2];
    const { ground, groundSoft } = SILK_CLOTH;
    const over = high - ground - groundSoft;
    if (over >= 0) return;
    const up = groundSoft * Math.exp(over / groundSoft) - groundSoft - over;
    for (let k = 0; k < 3; k++) p[k] -= up * d[k];
}

const f6 = (x: number) => x.toFixed(6);

/**
 * The shader's copy of {@link silkNetPoint}, for silks on `net` laid out
 * `perRow` to a row of their texture: `silkNetLoad(tex, silk)` then
 * `silkNetPoint(u, v, size, cut, pos, normal)`. It goes after
 * `SILK_WAVE_SHADER`, whose cuts and body it uses.
 */
// eslint-disable-next-line max-lines-per-function -- one shader
export const silkNetShader = (net: SilkNet, perRow: number): string => {
    const { rows: R, segments: C } = net;
    const n = R * C;
    const S = SILK_CLOTH;
    return /* glsl */ `
vec3 silkEnds[${n}];
SilkDrive silkBody;
float silkAir, silkWavePhase;
void silkNetLoad(highp sampler2D tex, int silk) {
  ivec2 at = ivec2((silk % ${perRow}) * ${silkNetTexels(net)}, silk / ${perRow});
  for (int i = 0; i < ${n}; i++) silkEnds[i] = texelFetch(tex, at + ivec2(i, 0), 0).xyz;
  vec4 side = texelFetch(tex, at + ivec2(${n + 1}, 0), 0);
  vec4 down = texelFetch(tex, at + ivec2(${n + 2}, 0), 0);
  silkBody.body = texelFetch(tex, at + ivec2(${n}, 0), 0);
  silkBody.side = side.xyz;
  silkBody.down = down.xyz;
  silkAir = side.w;
  silkWavePhase = down.w;
}
int silkWeights(float x, int n, out vec4 w) {
  int i = clamp(int(floor(x)), 0, n - 2);
  float t = x - float(i);
  if (t < 0.0 || t > 1.0) { w = vec4(0.0, 1.0 - t, t, 0.0); return i; }
  float t2 = t * t, t3 = t2 * t;
  w = 0.5 * vec4(-t + 2.0 * t2 - t3, 2.0 - 5.0 * t2 + 3.0 * t3, t + 4.0 * t2 - 3.0 * t3, t3 - t2);
  if (i == 0) { w.y += 2.0 * w.x; w.z -= w.x; w.x = 0.0; }
  if (i == n - 2) { w.z += 2.0 * w.w; w.y -= w.w; w.w = 0.0; }
  return i;
}
vec3 silkSheet(float u, float depth, float H) {
  vec4 wu, wr;
  int k = silkWeights(u * ${f6(C)}, ${C + 1}, wu);
  int r = silkWeights(depth * ${f6(R - 1)}, ${R}, wr);
  vec3 p = vec3(0.0);
  for (int a = 0; a < 4; a++) {
    if (wr[a] == 0.0) continue;
    int row = r + a - 1;
    for (int b = 0; b < 4; b++) {
      float w = wr[a] * wu[b];
      if (w == 0.0) continue;
      int col = k + b - 1;
      if (col == 0) p.y -= w * float(row) * H / ${f6(R - 1)};
      else p += w * silkEnds[row * ${C} + col - 1];
    }
  }
  return p;
}
float silkOffSheet(float u, float depth, float W, float H, float room, float m) {
  float spare = max(1.0 - room, 0.0);
  float env = u * (2.0 - u);
  float deep = min(2.0 * H / ${f6(TAU * S.folds)} * (spare / sqrt(spare + 0.04)), ${f6(S.foldMost)});
  float fold = deep * sin(${f6(TAU * S.folds)} * depth + ${f6(S.foldSlant)} * u + 0.6);
  float lift = min(silkAir / ${f6(S.rippleAir)}, 1.0);
  float wave = ${f6(SILK_WAVE.amplitude)} * mix(${f6(S.ripple[0])}, ${f6(S.ripple[1])}, lift) * sin(${f6(TAU / SILK_WAVE.wavelength)} * u * W - 1.5 * depth - silkWavePhase);
  return m * env * (fold + wave);
}
vec3 silkOffBody(vec3 p, float far) {
  vec3 n;
  float inside = silkClear(p, silkBody, n);
  if (inside < 0.0) {
    float held = min(far / ${f6(SILK_BODY.fade)}, 1.0);
    p -= inside * held * n;
    float still = silkClear(p, silkBody, n);
    if (still < 0.0) {
      vec3 q = p - silkBody.body.xyz;
      q -= dot(q, silkBody.down) * silkBody.down;
      p -= ${f6(LEVEL)} * still * held / (length(q) + 1e-6) * q;
    }
  }
  if (!(silkBody.body.w > 0.0)) return p;
  float over = dot(silkBody.body.xyz - p, silkBody.down) - ${f6(S.ground + S.groundSoft)};
  if (over >= 0.0) return p;
  return p - (${f6(S.groundSoft)} * exp(over / ${f6(S.groundSoft)}) - ${f6(S.groundSoft)} - over) * silkBody.down;
}
void silkNetPoint(float u, float v, vec3 size, float cut, out vec3 pos, out vec3 nrm) {
  const float DU = ${f6(SLOPE_U)}, DD = ${f6(SLOPE_DEPTH)};
  const int SAMPLES = ${SILK_CUT_SAMPLES};
  float W = size.x, H = size.y, m = size.z < 0.0 ? -1.0 : 1.0;
  float f = clamp(u, 0.0, 1.0) * float(SAMPLES);
  int i = min(int(floor(f)), SAMPLES - 1);
  int base = int(cut + 0.5) * (SAMPLES + 1);
  vec2 cut0 = SILK_CUTS[base + i], cut1 = SILK_CUTS[base + i + 1];
  vec2 tb = mix(cut0, cut1, f - float(i));
  vec2 dtb = (cut1 - cut0) * float(SAMPLES);
  float depth = tb.x + (1.0 - v) * (tb.y - tb.x);
  float dDepth = dtb.x + (1.0 - v) * (dtb.y - dtb.x);
  vec3 p = silkSheet(u, depth, H), pu = silkSheet(u + DU, depth, H), pd = silkSheet(u, depth + DD, H);
  vec3 e = pu - p, g = p - pd;
  vec3 n = cross(e, g);
  float nl = length(n);
  float firm = nl / (nl + 1e-6);
  n = firm * n / (nl > 0.0 ? nl : 1.0) + vec3(0.0, 0.0, 1.0 - firm);
  float el = length(e);
  float ge = dot(g, e) / (el > 0.0 ? el : 1.0);
  float room = sqrt(max(dot(g, g) - ge * ge, 0.0)) / (DD * H);
  p += silkOffSheet(u, depth, W, H, room, m) * n;
  pu += silkOffSheet(u + DU, depth, W, H, room, m) * n;
  pd += silkOffSheet(u, depth + DD, W, H, room, m) * n;
  p = silkOffBody(p, u * W);
  pu = silkOffBody(pu, (u + DU) * W);
  pd = silkOffBody(pd, u * W);
  vec3 dd = (pd - p) / DD;
  vec3 du = (pu - p) / DU + dDepth * dd;
  vec3 c = -cross(du, dd);
  float l = length(c);
  pos = p;
  nrm = l > 1e-6 ? c / l : n;
}
`;
};
