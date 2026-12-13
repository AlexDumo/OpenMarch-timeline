// cspell:words glsl
/**
 * A silk's motion (props-spec.md section 7, ADR 0010 D-17): a stateless
 * surface over a flat grid, evaluated per vertex. Each row of the grid is a
 * strip of cloth leaving the pole, and the strip follows the force on it:
 * gravity, less the pole's own acceleration, less the drag of the air it
 * moves through ({@link SILK_PHYSICS}). The pole's motion comes from where
 * the hoist's two ends were a short while ago (`silkDrive.ts`), a nearer
 * moment for the cloth by the pole and a farther one for the fly, so the fly
 * trails, carries on when the pole stops, and settles. A belly and a
 * traveling wave ride on top, growing with the air's speed over the cloth.
 *
 * Nothing carries over from one frame to the next, so a seek or a scrub
 * lands on the same surface every time. The shader (`SILK_WAVE_SHADER`)
 * mirrors {@link silkPoint} line for line; `silkShader.test.ts` runs the two
 * on the same numbers, and the normals are held against finite differences.
 *
 * Silk frame: +X out from the pole to the fly, +Y up the pole, +Z the face
 * (X × Y). The origin is the top of the hoist edge, so the silk spans
 * x in [0, fly], y in [−header, 0]. Pure: no three.js.
 *
 * A silk's shape (`../sizes/silkShapes`) shapes the grid before the wave:
 * each column of the grid runs from the outline's top to its bottom at that
 * point of the fly (the depth field). Where a column crosses the outline
 * more than twice (a hollow, a hook, a notch) the grid spans the outline's
 * envelope and the silk shader cuts the rest away with the shape's mask
 * (`silkMask.ts`), so the 3D silk ends where the Artwork template's shape
 * mask does. A silk with no shape is the header × fly rectangle.
 */
import {
    cutPathBounds,
    cutPathHeader,
    sampleCutPath,
    silkCutShape,
    type CutPath,
} from "../sizes/silkCuts";
import { SILK_SHAPE_IDS, silkShape } from "../sizes/silkShapes";
import type { Detail } from "./model";

/** The global silk defaults, not editable (props-spec.md section 7, ticket 10). */
export const SILK_WAVE = {
    /** The wave's height, m. */
    amplitude: 0.055,
    /** Its length along the fly, m. */
    wavelength: 0.9,
    /** How fast it travels toward the fly at rest, m/s. */
    waveSpeed: 0.2,
    /** Per m/s of speed: faster travel and a taller wave. */
    speedCoupling: 0.25,
} as const;

/** The air's speed over a silk at which its belly has filled, m/s. */
export const SILK_LIFT_SPEED = 1.2;

/**
 * How a silk hangs and trails, not editable (the guard moves plan, "Silk").
 * The cloth is taken as poly china silk, about 50 g/m².
 */
export const SILK_PHYSICS = {
    /** How far back the cloth by the pole reads the pole's motion, s. */
    hoistWindow: 0.12,
    /** How far back the fly reads it, s: the silk has settled this long after the pole stops. */
    flyWindow: 0.3,
    /** The speed through the air at which a silk streams at 45 degrees, m/s. */
    terminalSpeed: 0.9,
    /** The share of the pole's acceleration that cancels gravity: 1 floats in a toss. */
    inertia: 0.8,
    /** The most acceleration the silk answers to, m/s²: the bake's samples are noisy. */
    maxAcceleration: 30,
    /** How far each strip follows the middle strip's motion, 0 to 1. */
    coupling: 0.5,
    /** A pull toward the side the silk is modeled on, in gravities: which way it falls off an upright pole. */
    sideBias: 0.3,
    /** The closest a silk hangs to its pole: the sine of its angle off square to the pole (50 degrees). */
    maxHang: 0.766044,
    /** The share of the fly over which a strip turns from square to the pole to its hang. */
    root: 0.25,
    /** Steps along each strip. */
    steps: 4,
    /** m/s². */
    gravity: 9.81,
    /**
     * A second, smaller pull out of the silk's face, in gravities: a force
     * swinging through the pole's line takes the silk around the pole
     * instead of through it, so the silk never closes to a sliver. A mirror
     * image's goes the other way.
     */
    faceBias: 0.08,
    /** How far above the ground a silk stops, m. */
    groundClearance: 0.02,
} as const;

/** How far down the hoist (in headers) the normal's second strip is taken. */
const NORMAL_DEPTH_STEP = 0.01;
/** How far out (in flies) the normal's third strip is taken. */
const NORMAL_FLY_STEP = 0.005;

/** Cells out to the fly and along the pole, per detail (ticket 18). */
export const SILK_GRID: Record<Detail, { fly: number; header: number }> = {
    high: { fly: 24, header: 16 },
    low: { fly: 12, header: 8 },
};

/** Points along the fly where a Cut's depth field is sampled, less one. */
export const SILK_CUT_SAMPLES = 16;

/**
 * The shader's index of a silk's shape: 0 for none (the rectangle), else 1
 * plus its index in `SILK_SHAPE_IDS`.
 */
export function silkCutIndex(shape: string | undefined): number {
    return shape ? SILK_SHAPE_IDS.indexOf(shape as never) + 1 : 0;
}

/**
 * A Cut's depth field: at each of `SILK_CUT_SAMPLES + 1` even steps from
 * the pole (0) to the fly (1), how far down the outline's top and bottom
 * are, as fractions of the header.
 */
export interface SilkCutProfile {
    top: readonly number[];
    bottom: readonly number[];
    /** The outline's lowest point, in headers: 1 unless it hangs below the pole. */
    depth: number;
}

/** A Cut's depth field, from a catalog id with a traced shape or a path. */
export function silkCutProfile(cut: string | CutPath): SilkCutProfile {
    const path = typeof cut === "string" ? silkCutShape(cut)?.path : cut;
    if (!path) throw new Error(`${String(cut)}: no traced silk Cut`);
    const fly = cutPathBounds(path).maxX;
    const header = cutPathHeader(path);
    // the outline, closed by the pole edge back up to (0, 0)
    const poly = [...sampleCutPath(path), [0, 0] as const];
    const top: number[] = [];
    const bottom: number[] = [];
    // the flattened outline can fall a hair short of a curve's true fly
    const reach = Math.max(...poly.map((p) => p[0]));
    for (let i = 0; i <= SILK_CUT_SAMPLES; i++) {
        const x = Math.min((i / SILK_CUT_SAMPLES) * fly, reach);
        let lo = Infinity;
        let hi = -Infinity;
        for (let k = 1; k < poly.length; k++) {
            const [ax, ay] = poly[k - 1];
            const [bx, by] = poly[k];
            if (x < Math.min(ax, bx) - 1e-9 || x > Math.max(ax, bx) + 1e-9)
                continue;
            const ys =
                Math.abs(bx - ax) < 1e-12
                    ? [ay, by]
                    : [ay + ((x - ax) / (bx - ax)) * (by - ay)];
            for (const y of ys) {
                lo = Math.min(lo, y);
                hi = Math.max(hi, y);
            }
        }
        top.push(lo / header);
        bottom.push(hi / header);
    }
    return { top, bottom, depth: cutPathBounds(path).maxY / header };
}

const RECTANGLE: SilkCutProfile = {
    top: new Array<number>(SILK_CUT_SAMPLES + 1).fill(0),
    bottom: new Array<number>(SILK_CUT_SAMPLES + 1).fill(1),
    depth: 1,
};

/** Every shape's depth field, in the shader's order: the rectangle first. */
export function silkCutProfiles(): SilkCutProfile[] {
    return [
        RECTANGLE,
        ...SILK_SHAPE_IDS.map((id) => silkCutProfile(silkShape(id).path)),
    ];
}

/**
 * Where (u, v) of the grid lies on the flat silk, as an Artwork template
 * and the shape's mask read it: x from the pole (0) to the fly (1), y from
 * the top of the pole edge (0) down to the outline's lowest point (1).
 */
export function silkPlanar(
    u: number,
    v: number,
    cut: SilkCutProfile = RECTANGLE,
): [x: number, y: number] {
    const f = Math.min(Math.max(u, 0), 1) * SILK_CUT_SAMPLES;
    const i = Math.min(Math.floor(f), SILK_CUT_SAMPLES - 1);
    const w = f - i;
    const top = cut.top[i] + w * (cut.top[i + 1] - cut.top[i]);
    const bot = cut.bottom[i] + w * (cut.bottom[i + 1] - cut.bottom[i]);
    return [u, (top + (1 - v) * (bot - top)) / cut.depth];
}

/**
 * The shortest column the normal is taken over, as a fraction of the
 * header: where a Cut's top meets its bottom (the swing's fly tip) the
 * column has no height and no normal of its own.
 */
const MIN_NORMAL_DEPTH = 0.02;

/** A point or a direction in the silk frame. */
type V3 = ArrayLike<number>;

/**
 * What moves a silk at a moment, all in the silk's frame as it is now
 * (`silkDrive.ts` reads it from the bake).
 */
export interface SilkDriveInput {
    /** Where the hoist's top and bottom were `hoistWindow` seconds ago, m. */
    top1: V3;
    bottom1: V3;
    /** And `flyWindow` seconds ago. */
    top2: V3;
    bottom2: V3;
    /** The way to the ground, a unit vector. */
    down: V3;
    /** How the performer carries the pole over the ground, m/s. */
    drift: V3;
}

/** A silk on a pole that hasn't moved: `down` is toward the pole's butt unless given. */
export function silkRestDrive(
    header: number,
    down: V3 = [0, -1, 0],
): SilkDriveInput {
    return {
        top1: [0, 0, 0],
        bottom1: [0, -header, 0],
        top2: [0, 0, 0],
        bottom2: [0, -header, 0],
        down,
        drift: [0, 0, 0],
    };
}

/** One silk's inputs at a moment: its size, which face is out, and its motion. */
export interface SilkWaveInput {
    /** Out from the pole to the fly edge, m. */
    fly: number;
    /** Along the pole, m. */
    header: number;
    /** +1, or −1 for a mirror image: the wave's face offset flips. */
    mirror: number;
    /** The traveling wave's phase, radians (`silkPhases`). */
    wavePhase: number;
    /** The belly's slow breathing phase, radians (`silkPhases`). */
    bellyPhase: number;
    /** What moves it; none is a still pole standing up. */
    drive?: SilkDriveInput;
    /** The silk's Cut; none is the header × fly rectangle. */
    cut?: SilkCutProfile;
}

/** GLSL's smoothstep. */
function smoothstep(e0: number, e1: number, x: number): number {
    const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
    return t * t * (3 - 2 * t);
}

/**
 * What a strip `depth` headers down the hoist feels: the pole's velocity
 * there through the air over each window (m/s), and gravity less the pole's
 * acceleration (in gravities). Strips are coupled: each reads the pole part
 * of the way to the middle strip.
 */
export function silkStripForces(
    depth: number,
    header: number,
    d: SilkDriveInput,
): { v1: number[]; v2: number[]; base: number[] } {
    const P = SILK_PHYSICS;
    const q = depth + (0.5 - depth) * P.coupling;
    const v1 = [0, 0, 0];
    const v2 = [0, 0, 0];
    const acc = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
        const h = k === 1 ? -q * header : 0;
        const g1 = d.top1[k] + q * (d.bottom1[k] - d.top1[k]);
        const g2 = d.top2[k] + q * (d.bottom2[k] - d.top2[k]);
        v1[k] = (h - g1) / P.hoistWindow + d.drift[k];
        v2[k] = (h - g2) / P.flyWindow + d.drift[k];
        acc[k] = (2 * (v1[k] - v2[k])) / (P.flyWindow - P.hoistWindow);
    }
    const al = Math.hypot(acc[0], acc[1], acc[2]);
    const cap =
        (al > P.maxAcceleration ? P.maxAcceleration / al : 1) *
        (P.inertia / P.gravity);
    return {
        v1,
        v2,
        base: [0, 1, 2].map((k) => d.down[k] - cap * acc[k]),
    };
}

/**
 * The way a strip runs `x` of the way out to the fly: into `dir` (a unit
 * vector) and `side` (the unit vector across the pole it leans to, x and z).
 */
function silkStripDir(
    x: number,
    f: { v1: number[]; v2: number[]; base: number[] },
    faceBias: number,
    dir: number[],
    side: number[],
): void {
    const P = SILK_PHYSICS;
    const w = smoothstep(0, 1, x);
    const vx = f.v1[0] + w * (f.v2[0] - f.v1[0]);
    const vy = f.v1[1] + w * (f.v2[1] - f.v1[1]);
    const vz = f.v1[2] + w * (f.v2[2] - f.v1[2]);
    const drag = Math.hypot(vx, vy, vz) / (P.terminalSpeed * P.terminalSpeed);
    const fx = f.base[0] - vx * drag + P.sideBias;
    const fy = f.base[1] - vy * drag;
    const fz = f.base[2] - vz * drag + faceBias;
    const lp = Math.hypot(fx, fz);
    side[0] = lp > 1e-6 ? fx / lp : 1;
    side[1] = lp > 1e-6 ? fz / lp : 0;
    // square to the pole where it leaves it, turning to its hang
    const s =
        Math.min(
            Math.max(fy / Math.max(Math.hypot(lp, fy), 1e-6), -P.maxHang),
            P.maxHang,
        ) * smoothstep(0, P.root, x);
    const c = Math.sqrt(Math.max(1 - s * s, 0));
    dir[0] = c * side[0];
    dir[1] = s;
    dir[2] = c * side[1];
}

/**
 * A strip `depth` headers down the hoist, out to `u` of the fly: how far it
 * has run from the pole in flies (`run`), which way it runs at `u` (`dir`)
 * and leans (`side`), and the air's speed over it (m/s).
 */
function silkStrip(
    u: number,
    depth: number,
    header: number,
    d: SilkDriveInput,
    faceBias: number,
    run: number[],
    dir: number[],
    side: number[],
): number {
    const N = SILK_PHYSICS.steps;
    const f = silkStripForces(depth, header, d);
    run[0] = run[1] = run[2] = 0;
    for (let j = 0; j < N; j++) {
        silkStripDir(((j + 0.5) * u) / N, f, faceBias, dir, side);
        for (let k = 0; k < 3; k++) run[k] += (u / N) * dir[k];
    }
    silkStripDir(u, f, faceBias, dir, side);
    return Math.hypot(f.v2[0], f.v2[1], f.v2[2]);
}

const TAU = Math.PI * 2;
const wrap = (a: number) => a - TAU * Math.floor(a / TAU);

/**
 * The per-instance phases at a moment, wrapped to [0, 2π) in double
 * precision so the shader's floats stay small however long the show runs.
 *
 * The prototype's wave travels at `waveSpeed × (1 + speedCoupling × speed)`
 * for the whole clock, so a change of speed late in a show jumped the phase
 * by speed × time. Here the speed's share of the travel follows the
 * distance the performer has covered (`distance`), which is the same for a
 * steady speed and continuous when the speed changes.
 */
export function silkPhases(
    /** The show clock, s. */
    seconds: number,
    /** Ground distance covered since the show's start, m. */
    distance: number,
    /** The silk's phase seed, radians. */
    seed: number,
    /** Where to put them; a new object unless given. */
    out: { wavePhase: number; bellyPhase: number } = {
        wavePhase: 0,
        bellyPhase: 0,
    },
): { wavePhase: number; bellyPhase: number } {
    const k = TAU / SILK_WAVE.wavelength;
    const travel =
        SILK_WAVE.waveSpeed * (seconds + SILK_WAVE.speedCoupling * distance);
    out.wavePhase = wrap(k * travel - seed);
    out.bellyPhase = wrap(1.3 * seconds + seed);
    return out;
}

/** A phase seed per silk, spread by the golden angle so neighbors differ. */
export function silkSeed(index: number): number {
    return wrap(index * 2.399963);
}

/**
 * The silk's point at (u, v), u from the pole (0) to the fly (1) and v
 * from the bottom (0) to the top (1), in the silk frame, and its unit
 * normal, ∂P/∂u × ∂P/∂v, the side the grid's winding faces. The normal takes
 * the slopes of the cloth from two more strips, one a little farther down
 * the hoist and one a little farther out.
 */
// eslint-disable-next-line max-lines-per-function -- mirrors the shader's one function
export function silkPoint(
    u: number,
    v: number,
    s: SilkWaveInput,
    pos: number[] | Float32Array = [0, 0, 0],
    normal: number[] | Float32Array = [0, 0, 0],
): void {
    const { amplitude: A, wavelength, speedCoupling } = SILK_WAVE;
    const W = s.fly;
    const H = s.header;
    const drive = s.drive ?? silkRestDrive(H);
    // the Cut's top and bottom at u, and their slopes along u
    const cut = s.cut ?? RECTANGLE;
    const f = Math.min(Math.max(u, 0), 1) * SILK_CUT_SAMPLES;
    const i = Math.min(Math.floor(f), SILK_CUT_SAMPLES - 1);
    const w = f - i;
    const top = cut.top[i] + w * (cut.top[i + 1] - cut.top[i]);
    const bot = cut.bottom[i] + w * (cut.bottom[i + 1] - cut.bottom[i]);
    const dTop = (cut.top[i + 1] - cut.top[i]) * SILK_CUT_SAMPLES;
    const dBot = (cut.bottom[i + 1] - cut.bottom[i]) * SILK_CUT_SAMPLES;
    // how far down the hoist edge (u, v) is, in headers, and its slope in u
    const depth = top + (1 - v) * (bot - top);
    const dDepth = dTop + (1 - v) * (dBot - dTop);
    // the strip from the pole out to u, and the one a little farther down
    const run = [0, 0, 0];
    const dir = [0, 0, 0];
    const side = [0, 0];
    const run2 = [0, 0, 0];
    const run3 = [0, 0, 0];
    const side2 = [0, 0];
    const side3 = [0, 0];
    // a mirror image pushes out of its other face
    const m = s.mirror < 0 ? -1 : 1;
    const fb = m * SILK_PHYSICS.faceBias;
    const sp = silkStrip(u, depth, H, drive, fb, run, dir, side);
    const sp2 = silkStrip(
        u,
        depth + NORMAL_DEPTH_STEP,
        H,
        drive,
        fb,
        run2,
        dir,
        side2,
    );
    silkStrip(u + NORMAL_FLY_STEP, depth, H, drive, fb, run3, dir, side3);
    // across the strip: the face the belly and the wave push out of, and
    // how it turns down the hoist and out along the fly
    const face = [-side[1], 0, side[0]];
    const faceD = [
        -(side2[1] - side[1]) / NORMAL_DEPTH_STEP,
        0,
        (side2[0] - side[0]) / NORMAL_DEPTH_STEP,
    ];
    const faceU = [
        -(side3[1] - side[1]) / NORMAL_FLY_STEP,
        0,
        (side3[0] - side[0]) / NORMAL_FLY_STEP,
    ];
    const k = TAU / wavelength;
    const ampDrive = Math.min(1 + speedCoupling * sp, 3);
    const lift = Math.min(Math.max(sp / SILK_LIFT_SPEED, 0), 1);
    // still at the pole, the wave grows over the first third of the fly
    const ue = Math.min(1, 3 * u);
    const env = Math.sin((Math.PI / 2) * ue);
    const envSlope =
        u < 1 / 3 ? ((3 * Math.PI) / 2) * Math.cos((Math.PI / 2) * ue) : 0;
    // a belly that fills with speed and breathes slowly
    const bb = 0.85 + 0.15 * Math.sin(s.bellyPhase);
    const bellyK = 1.8 * lift * ampDrive * bb;
    const su = Math.sin(Math.PI * u);
    const cu = Math.cos(Math.PI * u);
    const sv = Math.sin(Math.PI * v);
    const cv = Math.cos(Math.PI * v);
    // a wave traveling out to the fly
    const waveK = 0.5 * (0.3 + 0.7 * lift);
    const th = k * u * W + 1.5 * v - s.wavePhase;
    const st = Math.sin(th);
    const ct = Math.cos(th);
    const z = m * A * (bellyK * su * sv + waveK * env * st);
    // the next strip down feels its own air: how the offset grows down the hoist
    const lift2 = Math.min(Math.max(sp2 / SILK_LIFT_SPEED, 0), 1);
    const bellyK2 = 1.8 * lift2 * Math.min(1 + speedCoupling * sp2, 3) * bb;
    const waveK2 = 0.5 * (0.3 + 0.7 * lift2);
    const dzd =
        (m * A * (bellyK2 * su * sv + waveK2 * env * st) - z) /
        NORMAL_DEPTH_STEP;
    const dzu =
        m *
        A *
        (bellyK * Math.PI * cu * sv +
            waveK * (envSlope * st + env * ct * k * W));
    const dzv = m * A * (bellyK * Math.PI * su * cv + waveK * env * ct * 1.5);
    const span = Math.max(bot - top, MIN_NORMAL_DEPTH);
    const du = [0, 0, 0];
    const dv = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
        pos[c] = (c === 1 ? -depth * H : 0) + W * run[c] + z * face[c];
        // ∂P/∂depth: down the pole, how the strips fan, how the face turns
        const dd =
            (c === 1 ? -H : 0) +
            (W * (run2[c] - run[c])) / NORMAL_DEPTH_STEP +
            z * faceD[c] +
            dzd * face[c];
        du[c] =
            (W * (run3[c] - run[c])) / NORMAL_FLY_STEP +
            dDepth * dd +
            dzu * face[c] +
            z * faceU[c];
        dv[c] = -span * dd + dzv * face[c];
    }
    const nx = du[1] * dv[2] - du[2] * dv[1];
    const ny = du[2] * dv[0] - du[0] * dv[2];
    const nz = du[0] * dv[1] - du[1] * dv[0];
    const l = Math.hypot(nx, ny, nz);
    // a strip closed onto the pole has no face of its own
    normal[0] = l > 1e-8 ? nx / l : face[0];
    normal[1] = l > 1e-8 ? ny / l : face[1];
    normal[2] = l > 1e-8 ? nz / l : face[2];
}

/**
 * Every shape's depth field as GLSL `vec2(top, bottom)`s and its depth in
 * headers, the rectangle first.
 */
function cutTable(): string {
    const cuts = silkCutProfiles();
    const n = cuts.length * (SILK_CUT_SAMPLES + 1);
    const values = cuts.flatMap((c) =>
        c.top.map((t, i) => `vec2(${t.toFixed(6)}, ${c.bottom[i].toFixed(6)})`),
    );
    const depths = cuts.map((c) => c.depth.toFixed(6));
    return `const vec2 SILK_CUTS[${n}] = vec2[${n}](${values.join(", ")});
const float SILK_CUT_DEPTH[${cuts.length}] = float[${cuts.length}](${depths.join(", ")});`;
}

/**
 * The height a silk point at height `y` above its performer's feet is drawn
 * at: it stops just above the ground there ({@link SILK_PHYSICS}).
 */
export function silkGround(y: number): number {
    return Math.max(y, SILK_PHYSICS.groundClearance);
}

/** A constant as the shader spells it. */
const glslFloat = (x: number) => x.toFixed(6);

/**
 * The shader's copy of {@link silkPoint}: `silkPoint(u, v, size, phases,
 * drive, cut, pos, normal)` with `size` (fly, header, mirror), `phases`
 * (wave, belly), `drive` a `SilkDrive` ({@link SilkDriveInput}) and `cut`
 * the shape's index ({@link silkCutIndex}); and `silkPlanar(u, v, cut)`, the
 * copy of {@link silkPlanar}; and `silkGround(y)`, the copy of
 * {@link silkGround}.
 */
export const SILK_WAVE_SHADER = /* glsl */ `
${cutTable()}
struct SilkDrive { vec3 top1; vec3 bottom1; vec3 top2; vec3 bottom2; vec3 down; vec3 drift; };
vec2 silkPlanar(float u, float v, float cut) {
  const int SAMPLES = ${SILK_CUT_SAMPLES};
  float f = clamp(u, 0.0, 1.0) * float(SAMPLES);
  int i = min(int(floor(f)), SAMPLES - 1);
  int c = int(cut + 0.5);
  int base = c * (SAMPLES + 1);
  vec2 tb = mix(SILK_CUTS[base + i], SILK_CUTS[base + i + 1], f - float(i));
  return vec2(u, (tb.x + (1.0 - v) * (tb.y - tb.x)) / SILK_CUT_DEPTH[c]);
}
float silkGround(float y) { return max(y, ${glslFloat(SILK_PHYSICS.groundClearance)}); }
void silkStripForces(float depth, float H, SilkDrive d, out vec3 v1, out vec3 v2, out vec3 base) {
  const float HOIST_WINDOW = ${glslFloat(SILK_PHYSICS.hoistWindow)};
  const float FLY_WINDOW = ${glslFloat(SILK_PHYSICS.flyWindow)};
  const float INERTIA = ${glslFloat(SILK_PHYSICS.inertia)};
  const float MAX_ACCELERATION = ${glslFloat(SILK_PHYSICS.maxAcceleration)};
  const float COUPLING = ${glslFloat(SILK_PHYSICS.coupling)};
  const float GRAVITY = ${glslFloat(SILK_PHYSICS.gravity)};
  float q = depth + (0.5 - depth) * COUPLING;
  vec3 h = vec3(0.0, -q * H, 0.0);
  v1 = (h - mix(d.top1, d.bottom1, q)) / HOIST_WINDOW + d.drift;
  v2 = (h - mix(d.top2, d.bottom2, q)) / FLY_WINDOW + d.drift;
  vec3 acc = 2.0 * (v1 - v2) / (FLY_WINDOW - HOIST_WINDOW);
  float al = length(acc);
  float cap = (al > MAX_ACCELERATION ? MAX_ACCELERATION / al : 1.0) * (INERTIA / GRAVITY);
  base = d.down - cap * acc;
}
void silkStripDir(float x, vec3 v1, vec3 v2, vec3 base, float faceBias, out vec3 dir, out vec2 side) {
  const float TERMINAL_SPEED = ${glslFloat(SILK_PHYSICS.terminalSpeed)};
  const float SIDE_BIAS = ${glslFloat(SILK_PHYSICS.sideBias)};
  const float MAX_HANG = ${glslFloat(SILK_PHYSICS.maxHang)};
  const float ROOT = ${glslFloat(SILK_PHYSICS.root)};
  vec3 vel = mix(v1, v2, smoothstep(0.0, 1.0, x));
  vec3 F = base - vel * (length(vel) / (TERMINAL_SPEED * TERMINAL_SPEED));
  F.x += SIDE_BIAS;
  F.z += faceBias;
  float lp = length(F.xz);
  side = lp > 1e-6 ? F.xz / lp : vec2(1.0, 0.0);
  float s = clamp(F.y / max(length(vec2(lp, F.y)), 1e-6), -MAX_HANG, MAX_HANG) * smoothstep(0.0, ROOT, x);
  float c = sqrt(max(1.0 - s * s, 0.0));
  dir = vec3(c * side.x, s, c * side.y);
}
float silkStrip(float u, float depth, float H, SilkDrive d, float faceBias, out vec3 run, out vec3 dir, out vec2 side) {
  const int STEPS = ${SILK_PHYSICS.steps};
  vec3 v1, v2, base;
  silkStripForces(depth, H, d, v1, v2, base);
  run = vec3(0.0);
  for (int j = 0; j < STEPS; j++) {
    silkStripDir((float(j) + 0.5) * u / float(STEPS), v1, v2, base, faceBias, dir, side);
    run += (u / float(STEPS)) * dir;
  }
  silkStripDir(u, v1, v2, base, faceBias, dir, side);
  return length(v2);
}
void silkPoint(float u, float v, vec3 size, vec2 phases, SilkDrive drive, float cut, out vec3 pos, out vec3 nrm) {
  const float A = ${glslFloat(SILK_WAVE.amplitude)};
  const float K = ${(TAU / SILK_WAVE.wavelength).toFixed(8)};
  const float SPEED_K = ${glslFloat(SILK_WAVE.speedCoupling)};
  const float LIFT = ${glslFloat(SILK_LIFT_SPEED)};
  const float DEPTH_STEP = ${glslFloat(NORMAL_DEPTH_STEP)};
  const float FLY_STEP = ${glslFloat(NORMAL_FLY_STEP)};
  const float FACE_BIAS = ${glslFloat(SILK_PHYSICS.faceBias)};
  const float PI_ = 3.14159265;
  const int SAMPLES = ${SILK_CUT_SAMPLES};
  const float MIN_DEPTH = ${glslFloat(MIN_NORMAL_DEPTH)};
  float W = size.x, H = size.y;
  float f = clamp(u, 0.0, 1.0) * float(SAMPLES);
  int i = min(int(floor(f)), SAMPLES - 1);
  int base = int(cut + 0.5) * (SAMPLES + 1);
  vec2 cut0 = SILK_CUTS[base + i], cut1 = SILK_CUTS[base + i + 1];
  vec2 tb = mix(cut0, cut1, f - float(i));
  vec2 dtb = (cut1 - cut0) * float(SAMPLES);
  float depth = tb.x + (1.0 - v) * (tb.y - tb.x);
  float dDepth = dtb.x + (1.0 - v) * (dtb.y - dtb.x);
  vec3 run, dir, run2, run3;
  vec2 side, side2, side3;
  float m = size.z < 0.0 ? -1.0 : 1.0;
  float fb = m * FACE_BIAS;
  float sp = silkStrip(u, depth, H, drive, fb, run, dir, side);
  float sp2 = silkStrip(u, depth + DEPTH_STEP, H, drive, fb, run2, dir, side2);
  silkStrip(u + FLY_STEP, depth, H, drive, fb, run3, dir, side3);
  vec3 face = vec3(-side.y, 0.0, side.x);
  vec3 faceD = vec3(side.y - side2.y, 0.0, side2.x - side.x) / DEPTH_STEP;
  vec3 faceU = vec3(side.y - side3.y, 0.0, side3.x - side.x) / FLY_STEP;
  float ampDrive = min(1.0 + SPEED_K * sp, 3.0);
  float lift = clamp(sp / LIFT, 0.0, 1.0);
  float ue = min(1.0, 3.0 * u);
  float env = sin(0.5 * PI_ * ue);
  float envSlope = u < 1.0 / 3.0 ? 1.5 * PI_ * cos(0.5 * PI_ * ue) : 0.0;
  float bb = 0.85 + 0.15 * sin(phases.y);
  float bellyK = 1.8 * lift * ampDrive * bb;
  float su = sin(PI_ * u), cu = cos(PI_ * u), sv = sin(PI_ * v), cv = cos(PI_ * v);
  float waveK = 0.5 * (0.3 + 0.7 * lift);
  float th = K * u * W + 1.5 * v - phases.x;
  float st = sin(th), ct = cos(th);
  float z = m * A * (bellyK * su * sv + waveK * env * st);
  float lift2 = clamp(sp2 / LIFT, 0.0, 1.0);
  float bellyK2 = 1.8 * lift2 * min(1.0 + SPEED_K * sp2, 3.0) * bb;
  float waveK2 = 0.5 * (0.3 + 0.7 * lift2);
  float dzd = (m * A * (bellyK2 * su * sv + waveK2 * env * st) - z) / DEPTH_STEP;
  float dzu = m * A * (bellyK * PI_ * cu * sv + waveK * (envSlope * st + env * ct * K * W));
  float dzv = m * A * (bellyK * PI_ * su * cv + waveK * env * ct * 1.5);
  pos = vec3(0.0, -depth * H, 0.0) + W * run + z * face;
  vec3 dd = vec3(0.0, -H, 0.0) + W * (run2 - run) / DEPTH_STEP + z * faceD + dzd * face;
  vec3 du = W * (run3 - run) / FLY_STEP + dDepth * dd + dzu * face + z * faceU;
  vec3 dv = -max(tb.y - tb.x, MIN_DEPTH) * dd + dzv * face;
  vec3 n = cross(du, dv);
  float l = length(n);
  nrm = l > 1e-8 ? n / l : face;
}
`;
