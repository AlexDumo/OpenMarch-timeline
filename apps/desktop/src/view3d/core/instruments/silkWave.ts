// cspell:words glsl
/**
 * A silk's motion (props-spec.md section 7, ADR 0010 D-17): a stateless
 * surface over a flat grid, evaluated per vertex. Each row of the grid is a
 * strip of cloth leaving the pole. It lies between how it hangs and where
 * the air carries it, by how much of it the air has ({@link SILK_PHYSICS}).
 * The air is the pole's own motion, from where the hoist's two ends were at
 * five earlier moments (`silkDrive.ts`): four streams, each a stretch of
 * that motion, each with a quarter of the cloth by its speed. So the silk
 * trails, and when the pole stops or turns back the streams let go one
 * after another and it comes around over half a second, not in a frame. A
 * belly and a traveling wave ride on top, growing with the air's speed over
 * the cloth.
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
    /**
     * The pole is read at this many moments before now, this far apart, s:
     * a silk has settled `reads × readStep` (0.6 s) after its pole stops.
     */
    reads: 5,
    readStep: 0.12,
    /**
     * The air a silk remembers: this many streams, each the pole's motion
     * over two read steps (0.24 s), a step apart. A silk leans to each by
     * its speed, so when the pole stops or turns back the streams let go one
     * after another and the silk comes around over the whole of what it
     * remembers, not in a frame.
     */
    streams: 4,
    /** The speed through the air at which a silk streams at 45 degrees, m/s. */
    terminalSpeed: 0.9,
    /**
     * The speed at which a stream has the cloth wholly, m/s: twice the
     * terminal speed. Slower, it has that share of it and the silk's weight
     * the rest, so a stream lets go as its pole slows, not all at once.
     */
    streamSpeed: 1.8,
    /**
     * In fast air a silk forgets sooner: from the first of these speeds of
     * the newest stream (m/s) the older streams are taken to blow its way,
     * and wholly so at the second. A spin's silk trails where the pole is
     * going now, not where it went half a turn ago. It starts well under
     * the second, so a pole that slows lets go of it over more frames.
     */
    fastAir: [0.6, 2.4],
    /** The first of them for a performer who travels (`SilkDriveInput.travel`). */
    fastAirTravel: 1.2,
    /**
     * What the silk's weight holds of it against streams at full speed, as
     * a share of one stream: it never streams quite straight.
     */
    hangHold: 0.4,
    /**
     * How much more the cloth by the pole heeds the newest stream than the
     * oldest, and the fly edge the same of each: the fly curls behind.
     */
    rootLead: 0.6,
    /** The share of its weight a silk loses while its pole falls freely: 1 floats in a toss. */
    inertia: 0.8,
    /** How far each strip follows the middle strip's motion, 0 to 1. */
    coupling: 0.5,
    /** A pull toward the side the silk is modeled on, in gravities: which way it falls off an upright pole. */
    sideBias: 0.3,
    /**
     * The closest a silk hangs to its pole under its own weight: the sine of
     * its angle off square to the pole (50 degrees). The air may lay it
     * closer, right along the pole.
     */
    maxHang: 0.766044,
    /** The share of the fly over which a strip turns from square to the pole to its hang. */
    root: 0.25,
    /** Steps along each strip. */
    steps: 4,
    /** m/s². */
    gravity: 9.81,
    /**
     * A second, smaller pull across the silk, in gravities: a force
     * swinging through the pole's line takes the silk around the pole
     * instead of through it, so the silk never closes to a sliver. It is to
     * the side of the performer's body the pole is on
     * (`SilkDriveInput.around`); with no body, a pole on no side of it, or
     * a performer who travels, out of the silk's face, and a mirror image's goes the other way.
     */
    faceBias: 0.08,
    /**
     * How far from the body's upright the pole passes, in the trunk's half
     * widths that way (`SILK_BODY`), between which it comes to be on a side
     * of the body: under the first it is over the performer or through
     * them, and from the second its silk goes around by that side.
     */
    aroundClear: [0.8, 1.3],
    /**
     * The same for a level pole held over the head: it stands as near the
     * upright on one side as on the other, and is on neither until it is
     * well clear.
     */
    aroundClearOver: [1.6, 2.2],
    /** The height of the pole where it passes the body nearest, in the performer's heights, between which it comes to be over their head. */
    overhead: [0.9, 1],
    /** The slope of the pole (a sine) between which it is level no more: 6 degrees, and 17. */
    level: [0.1, 0.3],
    /**
     * The ground speed, m/s, over which a performer is traveling and not
     * standing: a fifth of an inch a count at 120 a minute. The air of the
     * travel carries the cloth back onto the performer, and a silk that
     * goes by its pole's side of them is then turned over again and again
     * against that air. So a traveling performer's silk goes by its own
     * face (`SilkDriveInput.travel`).
     */
    travelSpeed: 0.01,
    /** The share the pole's earlier reads have in the side a silk comes around by: the rest is where the pole is now. */
    aroundMemory: 0.4,
    /**
     * The most a strip turns about the pole from the middle strip, radians,
     * and the most its lean along the pole differs from the middle strip's
     * (a sine): neighboring strips never swing to opposite sides.
     */
    maxTwist: 0.2,
    maxShear: 0.15,
    /**
     * The most a strip bends from one of its steps to the next, radians: it
     * curls behind its pole, it doesn't fold back on itself.
     */
    maxBend: 0.6,
    /** How far above the ground a silk stops, m. */
    groundClearance: 0.02,
    /**
     * A pull across the pole on cloth the air lays closer to it than the
     * closest hang, growing to this (of the cloth's own direction) right
     * along the pole: the way the air carries the cloth, as far as the air
     * has it, and for the rest by its weight to the side of the performer's
     * body the pole is on (`SilkDriveInput.around`). A silk
     * turning over past its pole's line swings around it open, and doesn't
     * close to a line on the way. Falling freely with the air along its
     * pole it has little of either and may.
     */
    open: 0.5,
    /**
     * The newest stream's speeds between which the air takes the whole
     * cloth at once, m/s: each older stream is taken to pull as much of what
     * the newest pulls. A pole that starts to spin drags its silk from the
     * first quarter turn; the streams let go one after another all the same.
     */
    takeAir: [1.2, 3.6],
    /**
     * How fast the pole turns, rad/s, between which a spin is a fast one
     * (`SilkDriveInput.spun`): past a drop spin's turn a second (6.3),
     * wholly by double time's two (12.6). In a fast spin the pole goes most
     * of half a turn in a stream's 0.24 s, so the streams' ways say where
     * it was, not where its silk trails. While the silk remembers one, its
     * newest stream is read over its last 0.12 s alone and the whole cloth
     * goes that stream's way, its weight lets go of it as far as that
     * stream still blows, and no read taken in the spin counts in how it
     * hangs: the cloth turns with its pole, and falls to its hang as the
     * pole stops.
     */
    spinRate: [8, 11],
    /**
     * How fast the air lets go of a silk a fast spin has stopped under: by
     * this power of the newest stream's speed against the fastest's. The
     * older streams say nothing true by then, so the cloth is the newest
     * one's alone, and that one's way swings as the pole's last movement
     * leaves it: the silk is its weight's before that shows.
     */
    spinRelease: 3,
    /**
     * How steadily the pole has turned one way over what the silk
     * remembers (the turns between its reads, their sum against the sum of
     * their sizes) between which it is wagging, not spinning
     * (`SilkDriveInput.wag`, 1 below the first): a flutter. A wagged pole's
     * newest stream turns right around every wag; taking the whole cloth
     * its way would throw the silk from side to side. Wagged, each stream
     * keeps its own way and its own share, and those that pull against
     * each other cancel into the weight's.
     */
    wagSteady: [0.5, 0.9],
    /**
     * A pole wagged about upright flings its silk out to the silk's own
     * side of it, in gravities across the pole. Hung from where the pole
     * stands on the whole, the silk would otherwise lie along the pole each
     * time it leans the other way, and show as a line from the front.
     */
    wagPull: 0.8,
    /** And how far it then opens toward that side, not away from the performer, where it does lie along its pole. */
    wagOpen: 0.7,
    /** How upright the pole stands on the whole (a cosine) between which that comes on: 32 degrees off upright, and 14. */
    wagUpright: [0.85, 0.97],
} as const;

/**
 * The performer a silk goes around, not through, as shares of their height:
 * a column about their upright from the ground to the shoulders, wider
 * across the shoulders than from chest to back, with a rounded top, and a
 * round head over it. No arms: they hold the pole.
 */
export const SILK_BODY = {
    /** The top of the column's upright: the shoulders. */
    shoulders: 0.82,
    /** How far out the legs reach from the upright: across, and front to back. */
    legs: [0.095, 0.07],
    /** And the trunk. */
    trunk: [0.13, 0.075],
    /** The heights the one turns into the other between. */
    hips: [0.42, 0.52],
    /** The middle of the head, up the upright. */
    head: 0.93,
    /** The head's radius. */
    headSize: 0.065,
    /** The length of cloth out from the pole over which the body comes to move it, m: the hoist stays on its pole. */
    fade: 0.1,
} as const;

/**
 * A silk drawn as a 2D figure's symbol (`silkSpread`), not to scale: fanned
 * about its pole, its fly drawn this long at most, and nothing of it
 * farther from its performer's upright than `reach`. A 2-step interval is
 * 1.14 m: at this size a row of flags shows each performer, and no silk
 * covers a neighbor.
 */
export const SILK_FIGURE = {
    /** Radians the strips are fanned about the pole, from the hoist's top to its bottom: 80 degrees. */
    fan: 1.4,
    /** The fly as drawn, m: the fan's chord is about a step (22.5 in.). */
    fly: 0.42,
    /** The farthest it is drawn from the performer's upright, m: 1.25 steps. */
    reach: 0.71,
} as const;

/** The height above the ground over which a silk coming down to it loses its belly and wave, m. */
const GROUND_FADE = 0.15;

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
    /**
     * Where the hoist's top was at each earlier read, the nearest first
     * (`SILK_PHYSICS.reads` of them, `readStep` seconds apart), m.
     */
    tops: V3[];
    /** And its bottom. */
    bottoms: V3[];
    /** The way to the ground, a unit vector. */
    down: V3;
    /** How the performer carries the pole over the ground, m/s. */
    drift: V3;
    /**
     * How high the hoist's top is above the ground, m; none is far above
     * it ({@link SILK_NO_GROUND}).
     */
    height?: number;
    /**
     * The way the silk hangs with no air on it, a unit vector: its weight
     * and the pulls to its own side, as the pole has stood over what the
     * silk remembers (`silkDrive.ts`). None is how it hangs from the pole
     * as it stands now ({@link silkHang}).
     */
    hang?: V3;
    /**
     * The performer's body, for the silk to go around: where their feet
     * stand (x, y, z) and how tall they are (m), in the silk's frame
     * ({@link SILK_BODY}). None, or no height, is no body.
     */
    body?: V3;
    /**
     * The way across the performer's body (shoulder to shoulder) in the
     * silk frame, a unit vector square to `down`. Without one the body is
     * taken to lie across the silk frame's own X.
     */
    side?: V3;
    /**
     * The way across the pole (x and z) the silk comes around by when the
     * air turns it right over, and opens toward when it lies along the pole:
     * to the side of the performer's body the pole is on, away from them
     * (`silkDrive.ts`). A unit vector or shorter. None is out of the silk's
     * own face.
     */
    around?: V3;
    /** How far the performer is traveling, not standing, 0 to 1 (`SILK_PHYSICS.travelSpeed`): between the two only while the hands hold still (`silkTravelCounts`). None is 0. */
    travel?: number;
    /** How far the pole is wagging, not spinning, 0 to 1 (`SILK_PHYSICS.wagSteady`). None is 0. */
    wag?: number;
    /** How far the pole is, or at some time the silk remembers was, in a fast spin, 0 to 1 (`SILK_PHYSICS.spinRate`). None is 0. */
    spun?: number;
    /**
     * How far the silk's strips are fanned about the pole, radians from
     * the hoist's top to its bottom, the middle strip where it lies: for a
     * picture from above (`silkSpread`). None is 0, every moving silk's.
     */
    fan?: number;
}

/**
 * The way a still silk hangs from a pole whose frame's axes are `x`, `y`
 * and `z` (unit vectors, in whatever frame `down` is in; the silk's own
 * unless given), into `out`: its weight and the pulls to its own side and
 * out of its face (`faceBias`, the other way for a mirror image), no closer
 * to the pole than the closest hang.
 */
export function silkHang(
    down: V3,
    faceBias: number = SILK_PHYSICS.faceBias,
    out: number[] = [0, 0, 0],
    x: V3 = AXES[0],
    y: V3 = AXES[1],
    z: V3 = AXES[2],
): number[] {
    const P = SILK_PHYSICS;
    for (let k = 0; k < 3; k++)
        out[k] = down[k] + P.sideBias * x[k] + faceBias * z[k];
    const l = Math.hypot(out[0], out[1], out[2]);
    if (l > 1e-6) for (let k = 0; k < 3; k++) out[k] /= l;
    else for (let k = 0; k < 3; k++) out[k] = x[k];
    // no closer to the pole than the closest hang
    const lean = out[0] * y[0] + out[1] * y[1] + out[2] * y[2];
    if (Math.abs(lean) > P.maxHang) {
        let ax = out[0] - lean * y[0];
        let ay = out[1] - lean * y[1];
        let az = out[2] - lean * y[2];
        let across = Math.hypot(ax, ay, az);
        if (across < 1e-6) {
            ax = x[0];
            ay = x[1];
            az = x[2];
            across = 1;
        }
        const open = Math.sqrt(1 - P.maxHang * P.maxHang) / across;
        const along = Math.sign(lean) * P.maxHang;
        out[0] = ax * open + along * y[0];
        out[1] = ay * open + along * y[1];
        out[2] = az * open + along * y[2];
    }
    return out;
}

const AXES: V3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
];

/** The height of a silk with no ground under it, m: as the shader is given it. */
export const SILK_NO_GROUND = 1e6;

/** A silk on a pole that hasn't moved: `down` is toward the pole's butt unless given. */
export function silkRestDrive(
    header: number,
    down: V3 = [0, -1, 0],
): SilkDriveInput {
    return {
        tops: Array.from({ length: SILK_PHYSICS.reads }, () => [0, 0, 0]),
        bottoms: Array.from({ length: SILK_PHYSICS.reads }, () => [
            0,
            -header,
            0,
        ]),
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

/** What a strip remembers of the air, and how it hangs. */
export interface SilkStreams {
    /** The pole's velocity through the air over each stream's time, the newest first, m/s. */
    v: number[][];
    /** The way each stream carries the cloth: against that velocity. Unit vectors. */
    dir: number[][];
    /** How much of the cloth each has, 0 to 1: by its speed. */
    pull: number[];
    /** How the strip hangs with no air on it: its weight and the pulls to its side. A unit vector. */
    hang: number[];
    /** Its weight, gravities: less while the pole falls freely. */
    weight: number;
    /** The air's speed over it, m/s: the streams' mean. */
    speed: number;
    /** The way across the pole (x and z) it comes around by when the air turns it right over (`SilkDriveInput.around`). */
    around: number[];
    /** How far the performer is traveling, 0 to 1 (`SilkDriveInput.travel`). */
    travel: number;
    /** How far the older streams are taken to blow the newest one's way, 0 to 1 (`fastAir`). */
    fast: number;
    /** How long the pole has been stopped, 0 to 1 of what the silk remembers. */
    stop: number;
    /** How far a fast spin has the cloth off its weight, 0 to 1: as far as its newest stream still blows. */
    free: number;
    /** What the streams keep of the cloth where a fast spin slows (`spinRelease`). 1 otherwise. */
    quick: number;
}

/**
 * What a strip `depth` headers down the hoist remembers
 * ({@link SilkStreams}). Strips are coupled: each reads the pole part of the
 * way to the middle strip. `faceBias` is the silk's pull out of its face
 * (`SILK_PHYSICS.faceBias`, the other way for a mirror image).
 */
// eslint-disable-next-line max-lines-per-function -- mirrors the shader's one function
export function silkStreams(
    depth: number,
    header: number,
    d: SilkDriveInput,
    faceBias: number = SILK_PHYSICS.faceBias,
): SilkStreams {
    const P = SILK_PHYSICS;
    const q = depth + (0.5 - depth) * P.coupling;
    // where this strip's hoist point was at each read, now first
    const at = (j: number, k: number) =>
        j === 0
            ? k === 1
                ? -q * header
                : 0
            : d.tops[j - 1][k] + q * (d.bottoms[j - 1][k] - d.tops[j - 1][k]);
    const v: number[][] = [];
    const dir: number[][] = [];
    const pull: number[] = [];
    let speed = 0;
    for (let s = 0; s < P.streams; s++)
        v.push(
            [0, 1, 2].map(
                (k) =>
                    (at(s, k) - at(s + 2, k)) / (2 * P.readStep) + d.drift[k],
            ),
        );
    // Falling freely, the silk weighs nothing; no other acceleration pushes
    // it. Read at the hoist's bottom, by the middle of the pole, which a
    // spin turns about and a toss carries: a spin alone doesn't lighten it.
    // From the newest and the oldest stream, so it comes on over their span.
    const o = P.streams - 1;
    const low = (j: number, k: number) =>
        j === 0 ? (k === 1 ? -header : 0) : d.bottoms[j - 1][k];
    let fall = 0;
    for (let k = 0; k < 3; k++)
        fall +=
            (low(0, k) - low(2, k) - (low(o, k) - low(o + 2, k))) * d.down[k];
    fall /= 2 * P.readStep * o * P.readStep * P.gravity;
    const weight = 1 - P.inertia * Math.min(Math.max(fall, 0), 1);
    // (its hang is its whole weight's: lighter, it is held to it less, not elsewhere)
    const hang = d.hang
        ? [d.hang[0], d.hang[1], d.hang[2]]
        : silkHang(d.down, faceBias);
    // against half the fastest of them, where that is more: one that slows
    // from a great speed lets go over the last half of its slowing, as the
    // next begins to, not all in the last of it
    let full: number = P.streamSpeed;
    for (let s = 0; s < P.streams; s++)
        full = Math.max(full, 0.5 * Math.hypot(v[s][0], v[s][1], v[s][2]));
    for (let s = 0; s < P.streams; s++) {
        const l = Math.hypot(v[s][0], v[s][1], v[s][2]);
        speed += l / P.streams;
        pull.push(Math.min(l / full, 1));
        dir.push(l > 1e-6 ? v[s].map((x) => -x / l) : [...hang]);
    }
    const newest = Math.hypot(v[0][0], v[0][1], v[0][2]);
    // a fast spin, now or remembered: the newest stream over its last read
    // alone, as far as the pole is still moving over it (stopped, that
    // read is the first to say nothing)
    const spun = d.spun ?? 0;
    const steady = 1 - (d.wag ?? 0);
    const late = [0, 1, 2].map(
        (k) => -((at(0, k) - at(1, k)) / P.readStep + d.drift[k]),
    );
    const ll = Math.hypot(late[0], late[1], late[2]);
    if (ll > 1e-6) {
        const lead = spun * Math.min(ll / Math.max(newest, 1e-3), 1);
        const t = dir[0].map((x, k) => x + lead * (late[k] / ll - x));
        const tl = Math.hypot(t[0], t[1], t[2]);
        if (tl > 1e-6) dir[0] = t.map((x) => x / tl);
    }
    // fast air takes the whole cloth: the older streams pull as the newest does
    const take =
        steady *
        Math.min(
            Math.max(
                (newest - P.takeAir[0]) / (P.takeAir[1] - P.takeAir[0]),
                0,
            ),
            1,
        );
    for (let s = 1; s < P.streams; s++)
        pull[s] = Math.max(pull[s], take * pull[0]);
    // How long the pole has been stopped, 0 to 1 of what the silk
    // remembers: each stream that has slowed against the fastest of them
    // counts, the newest first and each older one only as far as those
    // after it have. The silk's hold goes as a fall does: slowly at first.
    let fastest = 1e-3;
    for (let s = 0; s < P.streams; s++)
        fastest = Math.max(fastest, Math.hypot(v[s][0], v[s][1], v[s][2]));
    let gone = 1;
    let stopped = 0;
    for (let s = 0; s < P.streams; s++) {
        gone *= 1 - Math.hypot(v[s][0], v[s][1], v[s][2]) / fastest;
        stopped += gone / P.streams;
    }
    const travel = d.travel ?? 0;
    const fastFrom = P.fastAir[0] + travel * (P.fastAirTravel - P.fastAir[0]);
    return {
        stop: stopped,
        v,
        dir,
        pull,
        hang,
        weight,
        speed,
        around: d.around
            ? [d.around[0], d.around[1]]
            : [0, faceBias < 0 ? -1 : 1],
        travel,
        fast: Math.max(
            spun,
            steady *
                Math.min(
                    Math.max(
                        (newest - fastFrom) / (P.fastAir[1] - fastFrom),
                        0,
                    ),
                    1,
                ),
        ),
        quick: 1 - spun * (1 - Math.pow(newest / fastest, P.spinRelease)),
        free: spun * (newest / fastest),
    };
}

/**
 * Unit `a` turned `f` of the way to unit `b`, into `a`, along the great
 * circle between them. Past a right angle it leans to the silk's way around
 * (`around`, across the pole: x and z) by how far past it is, so a turn
 * right around, which has no circle of its own, takes the same way from one
 * moment to the next, and by the side away from the performer. Where `b`
 * goes to the other side, that much is taken off it too, over the first 30
 * degrees past the right angle (`TURN_OFF`): else the two cancel, and the
 * turn has no way of its own again.
 */
function silkTurn(
    a: number[],
    b: number[],
    f: number,
    around: number[],
    travel: number,
): void {
    const c = Math.min(
        Math.max(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1),
        1,
    );
    // a × (b + t around)
    // only past a right angle: a turn short of one goes straight to where it is going
    const t =
        (TIE_BREAK + travel * (TIE_BREAK_TRAVEL - TIE_BREAK)) *
            Math.max(-c, 0) -
        (1 - travel) *
            Math.min(b[0] * around[0] + b[2] * around[1], 0) *
            smoothstep(0, TURN_OFF, -c);
    const bx = b[0] + t * around[0];
    const bz = b[2] + t * around[1];
    let nx = a[1] * bz - a[2] * b[1];
    let ny = a[2] * bx - a[0] * bz;
    let nz = a[0] * b[1] - a[1] * bx;
    let l = Math.hypot(nx, ny, nz);
    if (l < 1e-6) {
        // across the face, else across the fly
        nx = a[1];
        ny = -a[0];
        nz = 0;
        l = Math.hypot(nx, ny);
        if (l < 1e-6) {
            nx = 0;
            ny = a[2];
            nz = -a[1];
            l = Math.hypot(ny, nz);
        }
    }
    const angle = f * Math.acos(c);
    const ca = Math.cos(angle);
    const sa = Math.sin(angle) / l;
    const x = a[0] * ca + (ny * a[2] - nz * a[1]) * sa;
    const y = a[1] * ca + (nz * a[0] - nx * a[2]) * sa;
    const z = a[2] * ca + (nx * a[1] - ny * a[0]) * sa;
    a[0] = x;
    a[1] = y;
    a[2] = z;
}

/** How far `silkTurn` leans a turn that is nearly straight back toward the silk's way around. */
const TIE_BREAK = 0.4;
/** The same for a performer who travels, whose silk goes by its own face. */
const TIE_BREAK_TRAVEL = 0.3;
/** How far past a right angle (a cosine) it goes no more to the other side: 30 degrees. */
const TURN_OFF = 0.5;

const STREAM = [0, 0, 0];

/**
 * The way the air and its weight lay a strip `x` of the way out to the fly,
 * a unit vector into `out`, and after it how much of the strip the streams
 * have (0 to 1). Each stream has its share of the cloth by its speed and the
 * strip's weight has the rest, so the strip lies that far from its hang
 * toward where the streams carry it. Streams that pull against each other
 * (a pole that turned back) cancel, and what cancels is the weight's.
 */
function silkStripForce(x: number, f: SilkStreams, out: number[]): void {
    const P = SILK_PHYSICS;
    const lead = P.rootLead * (1 - smoothstep(0, 1, x));
    STREAM[0] = STREAM[1] = STREAM[2] = 0;
    let all = 0;
    for (let s = 0; s < P.streams; s++) {
        // the newest stream first in the cloth by the pole
        const share = f.pull[s] * (1 + lead * (1 - (2 * s) / (P.streams - 1)));
        all += share;
        for (let k = 0; k < 3; k++)
            STREAM[k] +=
                share * (f.dir[s][k] + f.fast * (f.dir[0][k] - f.dir[s][k]));
    }
    const together = Math.hypot(STREAM[0], STREAM[1], STREAM[2]);
    // as much as they have together, less again the more they pull apart
    const have =
        all > 1e-6
            ? ((together * together) / all) * (1 - f.stop * f.stop) * f.quick
            : 0;
    const held = (P.streams - have + P.hangHold) * (1 - f.free) * f.weight;
    const share = have / (have + held);
    out[0] = f.hang[0];
    out[1] = f.hang[1];
    out[2] = f.hang[2];
    out[3] = share;
    if (together > 1e-6) {
        for (let k = 0; k < 3; k++) STREAM[k] /= together;
        silkTurn(out, STREAM, share, f.around, f.travel);
    }
    // open: laid closer to the pole than it hangs, it stands out across the
    // pole the way the air carries it, as far as the air has it, and for the
    // rest to the side away from the performer by its weight
    const laid = P.open * smoothstep(P.maxHang, 1, Math.abs(out[1]));
    const air = together > 1e-6 ? share : 0;
    const across = Math.hypot(STREAM[0], STREAM[2]);
    const rest = (1 - air * across) * f.weight;
    out[0] += laid * (air * STREAM[0] + rest * f.around[0]);
    out[2] += laid * (air * STREAM[2] + rest * f.around[1]);
    const l = Math.hypot(out[0], out[1], out[2]);
    for (let k = 0; k < 3; k++) out[k] /= l;
}

const FORCE = [0, 0, 0, 0];
const MID_FORCE = [0, 0, 0, 0];

/**
 * The way a strip runs `x` of the way out to the fly: into `dir` (a unit
 * vector) and `side` (the unit vector across the pole it leans to, x and z).
 * It runs the way the middle strip's force (`mid`) points, turned about the
 * pole and leaned along it toward its own force (`f`), each by no more than
 * a bound: the cloth between two strips holds them together.
 */
function silkStripDir(
    x: number,
    f: SilkStreams,
    mid: SilkStreams,
    dir: number[],
    side: number[],
): void {
    const P = SILK_PHYSICS;
    const F = FORCE;
    const M = MID_FORCE;
    silkStripForce(x, f, F);
    silkStripForce(x, mid, M);
    const lp = Math.hypot(F[0], F[2]);
    const lm = Math.hypot(M[0], M[2]);
    const mx = lm > 1e-6 ? M[0] / lm : 1;
    const mz = lm > 1e-6 ? M[2] / lm : 0;
    // how far it goes its own way: as its own air has it, against the middle strip's
    const own = Math.min((2 * F[3]) / (F[3] + M[3] + 1e-3), 1);
    // toward its own side, less the nearer the pole's line it lies
    const a = (own * P.maxTwist * (mx * F[2] - mz * F[0])) / (lp + lm + 1e-6);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const px = M[0] * ca - M[2] * sa;
    const pz = M[0] * sa + M[2] * ca;
    // square to the pole where it leaves it, turning to its lean
    const py =
        Math.min(
            Math.max(M[1] + own * (F[1] - M[1]), M[1] - P.maxShear),
            M[1] + P.maxShear,
        ) * smoothstep(0, P.root, x);
    const l = Math.hypot(px, py, pz);
    if (l > 1e-6) {
        dir[0] = px / l;
        dir[1] = py / l;
        dir[2] = pz / l;
    } else {
        dir[0] = 1;
        dir[1] = dir[2] = 0;
    }
    // the side it leans to: less of one the nearer the pole's line it lies,
    // where it has none
    const across = Math.max(lm, FACE_FADE);
    side[0] = px / across;
    side[1] = pz / across;
}

/** How far across the pole (a sine) a strip must lie for its belly and wave to stand at their full height. */
const FACE_FADE = 0.3;

/** Turns unit `b` back toward unit `a` until they are no more than the most bend apart. */
function silkBend(a: number[], b: number[]): void {
    const B = SILK_PHYSICS.maxBend;
    const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if (c >= Math.cos(B)) return;
    // the part of b across a; straight back, any way across will do
    let px = b[0] - c * a[0];
    let py = b[1] - c * a[1];
    let pz = b[2] - c * a[2];
    let l = Math.hypot(px, py, pz);
    if (l < 1e-5) {
        px = a[1];
        py = -a[0];
        pz = 0;
        l = Math.hypot(px, py);
        if (l < 1e-5) {
            px = 1;
            py = 0;
            l = 1;
        }
    }
    const k = Math.sin(B) / l;
    for (let i = 0; i < 3; i++)
        b[i] = Math.cos(B) * a[i] + k * (i === 0 ? px : i === 1 ? py : pz);
}

const CLEAR = [0, 0, 0];
const X_AXIS: V3 = [1, 0, 0];

/**
 * How far the point `p` (silk frame, m) is outside the performer's body
 * ({@link SILK_BODY}; less than 0 inside it, far with no body), and into
 * `n` the way out of the body there, a unit vector: from the body's upright
 * or the head's middle through the point, along which the surface is that
 * far.
 */
export function silkClear(
    p: ArrayLike<number>,
    d: SilkDriveInput,
    n: number[],
): number {
    const b = d.body;
    if (!b || !(b[3] > 0)) return SILK_NO_GROUND;
    const B = SILK_BODY;
    const h = b[3];
    const side = d.side ?? X_AXIS;
    const up = [-d.down[0], -d.down[1], -d.down[2]];
    // front to back: up × side
    const fwd = [
        up[1] * side[2] - up[2] * side[1],
        up[2] * side[0] - up[0] * side[2],
        up[0] * side[1] - up[1] * side[0],
    ];
    // how high up the upright, and the way out from it there
    let t = 0;
    for (let k = 0; k < 3; k++) t += (p[k] - b[k]) * up[k];
    const tc = Math.min(Math.max(t, 0), B.shoulders * h);
    const blend = smoothstep(B.hips[0] * h, B.hips[1] * h, tc);
    const across = (B.legs[0] + (B.trunk[0] - B.legs[0]) * blend) * h;
    const deep = (B.legs[1] + (B.trunk[1] - B.legs[1]) * blend) * h;
    let qx = 0;
    let qy = 0;
    let qz = 0;
    let far = 0;
    for (let k = 0; k < 3; k++) {
        n[k] = p[k] - b[k] - tc * up[k];
        qx += n[k] * side[k];
        qy += n[k] * up[k];
        qz += n[k] * fwd[k];
        far += n[k] * n[k];
    }
    far = Math.sqrt(far);
    // 1 on the column's surface: wider across than deep, its ends rounded as deep
    const size = Math.hypot(qx / across, qy / deep, qz / deep);
    let clear: number;
    if (far > 1e-6 && size > 1e-6) {
        for (let k = 0; k < 3; k++) n[k] /= far;
        clear = far * (1 - 1 / size);
    } else {
        // on the upright itself: out the front
        for (let k = 0; k < 3; k++) n[k] = fwd[k];
        clear = -deep;
    }
    // the head
    let hx = 0;
    const m = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
        m[k] = p[k] - b[k] - B.head * h * up[k];
        hx += m[k] * m[k];
    }
    hx = Math.sqrt(hx);
    const head = hx - B.headSize * h;
    if (head < clear) {
        for (let k = 0; k < 3; k++) n[k] = hx > 1e-6 ? m[k] / hx : up[k];
        clear = head;
    }
    return clear;
}

/**
 * Moves the silk's point `p` (silk frame, m), `out` m of cloth from the
 * hoist and `down` m down a hoist `header` m long, out of the performer's
 * body: straight out to its surface, the cloth by the pole less, so the
 * hoist stays on its pole. Then back toward its place on the hoist as far as
 * the cloth is long, so it is no farther from there or from either of the
 * hoist's corners than the cloth between them.
 */
function silkAround(
    p: number[] | Float32Array,
    out: number,
    down: number,
    header: number,
    d: SilkDriveInput,
): void {
    const inside = silkClear(p, d, CLEAR);
    if (inside >= 0) return;
    const push = inside * Math.min(out / SILK_BODY.fade, 1);
    for (let c = 0; c < 3; c++) p[c] -= push * CLEAR[c];
    // back along the way from its place on the hoist, as far as the three lengths let it be
    const wx = p[0];
    const wy = p[1] + down;
    const wz = p[2];
    const ww = wx * wx + wy * wy + wz * wz;
    if (ww < 1e-12) return;
    let keep = 1;
    for (let corner = 0; corner < 3; corner++) {
        // its place on the hoist, the hoist's top, its bottom: how far up the pole from each
        const up = corner === 0 ? 0 : corner === 1 ? -down : header - down;
        const a = wy * up;
        keep = Math.min(keep, (-a + Math.sqrt(a * a + ww * out * out)) / ww);
    }
    p[0] = keep * wx;
    p[1] = -down + keep * wy;
    p[2] = keep * wz;
}

/**
 * Draws the silk's point `p` (silk frame, m), `down` m down the hoist of a
 * silk with a fly of `fly` m, as a 2D figure's symbol ({@link SILK_FIGURE}):
 * toward its place on the hoist as a shorter fly, then toward its
 * performer's upright where it reaches farther from it than the symbol may.
 */
function silkSymbol(
    p: number[] | Float32Array,
    down: number,
    fly: number,
    d: SilkDriveInput,
): void {
    const F = SILK_FIGURE;
    const k = Math.min(1, F.fly / fly);
    p[0] *= k;
    p[1] = -down + k * (p[1] + down);
    p[2] *= k;
    const b = d.body;
    if (!b || !(b[3] > 0)) return;
    let t = 0;
    for (let c = 0; c < 3; c++) t -= (p[c] - b[c]) * d.down[c];
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) out[c] = p[c] - b[c] + t * d.down[c];
    const far = Math.hypot(out[0], out[1], out[2]);
    if (far <= F.reach) return;
    for (let c = 0; c < 3; c++) p[c] -= out[c] * (1 - F.reach / far);
}

const STEP_DIRS = Array.from({ length: SILK_PHYSICS.steps }, () => [0, 0, 0]);

/**
 * A strip `depth` headers down the hoist of a silk `fly` by `header` m, out
 * to `u` of the fly: how far it has run from the pole in flies (`run`), which
 * way it runs at `u` (`dir`) and leans (`side`), and the air's speed over it
 * (m/s).
 *
 * The cloth doesn't stretch. Each step of the strip is as long as its cloth,
 * and a strip that leans along the pole is drawn short, slack, so its end is
 * no farther from the hoist's far corner than the cloth between them is
 * long. It doesn't lie on the ground either: where it reaches the ground it
 * ends, the rest of it gathered there.
 */
// eslint-disable-next-line max-lines-per-function -- mirrors the shader's one function
function silkStrip(
    u: number,
    depth: number,
    fly: number,
    header: number,
    d: SilkDriveInput,
    f: SilkStreams,
    mid: SilkStreams,
    run: number[],
    dir: number[],
    side: number[],
): number {
    const N = SILK_PHYSICS.steps;
    let rx = 0,
        ry = 0,
        rz = 0;
    for (let j = 0; j < N; j++) {
        const dj = STEP_DIRS[j];
        silkStripDir(((j + 0.5) * u) / N, f, mid, dj, side);
    }
    // from the fly in: the fly follows the older, steadier motion, and the
    // cloth nearer the pole can't fold back on it
    for (let j = N - 2; j >= 0; j--) silkBend(STEP_DIRS[j + 1], STEP_DIRS[j]);
    for (let j = 0; j < N; j++) {
        const dj = STEP_DIRS[j];
        rx += (u / N) * dj[0];
        ry += (u / N) * dj[1];
        rz += (u / N) * dj[2];
    }
    // slack: against the hoist's corner it leans away from
    const along = Math.abs(ry) * fly;
    const length2 = (rx * rx + ry * ry + rz * rz) * fly * fly;
    const dd = Math.min(Math.max(depth, 0), 1);
    const a = (ry < 0 ? dd : 1 - dd) * header;
    const full = u * fly;
    const k =
        length2 > 1e-12
            ? Math.min(
                  (-a * along +
                      Math.sqrt(
                          a * a * along * along + length2 * full * full,
                      )) /
                      length2,
                  1,
              )
            : 1;
    // out to the ground and no farther
    const G = SILK_PHYSICS.groundClearance;
    let h = (d.height ?? SILK_NO_GROUND) + depth * header * d.down[1];
    let live = 1;
    run[0] = run[1] = run[2] = 0;
    for (let j = 0; j < N; j++) {
        const dj = STEP_DIRS[j];
        const step = (k * u) / N;
        const dh =
            -fly *
            step *
            (dj[0] * d.down[0] + dj[1] * d.down[1] + dj[2] * d.down[2]);
        const t =
            h + dh < G
                ? dh < 0
                    ? Math.min(Math.max((h - G) / -dh, 0), 1)
                    : 0
                : 1;
        for (let c = 0; c < 3; c++) run[c] += live * t * step * dj[c];
        h += dh;
        if (t < 1) live = 0;
    }
    // slack cloth has that much less belly and wave, and cloth coming down
    // to the ground loses them over the last of its fall
    run[3] = k * Math.min(Math.max((h - G) / GROUND_FADE, 0), 1);
    silkStripDir(u, f, mid, dir, side);
    // fanned about the pole: the whole strip turns, as long as it was
    const fan = (d.fan ?? 0) * (depth - 0.5);
    if (fan !== 0) {
        const c = Math.cos(fan);
        const s = Math.sin(fan);
        const rx = run[0];
        run[0] = c * rx - s * run[2];
        run[2] = s * rx + c * run[2];
        const dx = dir[0];
        dir[0] = c * dx - s * dir[2];
        dir[2] = s * dx + c * dir[2];
        const sx = side[0];
        side[0] = c * sx - s * side[1];
        side[1] = s * sx + c * side[1];
    }
    return f.speed;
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
    const run = [0, 0, 0, 1];
    const dir = [0, 0, 0];
    const side = [0, 0];
    const run2 = [0, 0, 0];
    const run3 = [0, 0, 0];
    const side2 = [0, 0];
    const side3 = [0, 0];
    // a mirror image pushes out of its other face
    const m = s.mirror < 0 ? -1 : 1;
    const fb = m * SILK_PHYSICS.faceBias;
    const mid = silkStreams(0.5, H, drive, fb);
    const own = silkStreams(depth, H, drive, fb);
    const below = silkStreams(depth + NORMAL_DEPTH_STEP, H, drive, fb);
    const sp = silkStrip(u, depth, W, H, drive, own, mid, run, dir, side);
    const sp2 = silkStrip(
        u,
        depth + NORMAL_DEPTH_STEP,
        W,
        H,
        drive,
        below,
        mid,
        run2,
        dir,
        side2,
    );
    silkStrip(
        u + NORMAL_FLY_STEP,
        depth,
        W,
        H,
        drive,
        own,
        mid,
        run3,
        dir,
        side3,
    );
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
    const z = run[3] * m * A * (bellyK * su * sv + waveK * env * st);
    // the next strip down feels its own air: how the offset grows down the hoist
    const lift2 = Math.min(Math.max(sp2 / SILK_LIFT_SPEED, 0), 1);
    const bellyK2 = 1.8 * lift2 * Math.min(1 + speedCoupling * sp2, 3) * bb;
    const waveK2 = 0.5 * (0.3 + 0.7 * lift2);
    const dzd =
        (run[3] * m * A * (bellyK2 * su * sv + waveK2 * env * st) - z) /
        NORMAL_DEPTH_STEP;
    const dzu =
        run[3] *
        m *
        A *
        (bellyK * Math.PI * cu * sv +
            waveK * (envSlope * st + env * ct * k * W));
    const dzv =
        run[3] * m * A * (bellyK * Math.PI * su * cv + waveK * env * ct * 1.5);
    const span = Math.max(bot - top, MIN_NORMAL_DEPTH);
    const du = [0, 0, 0];
    const dv = [0, 0, 0];
    for (let c = 0; c < 3; c++)
        pos[c] = (c === 1 ? -depth * H : 0) + W * run[c] + z * face[c];
    silkAround(pos, u * W, Math.min(Math.max(depth, 0), 1) * H, H, drive);
    if (drive.fan) silkSymbol(pos, depth * H, W, drive);
    for (let c = 0; c < 3; c++) {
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
struct SilkDrive { vec3 top[${SILK_PHYSICS.reads}]; vec3 bottom[${SILK_PHYSICS.reads}]; vec3 down; vec3 drift; float height; vec3 hang; vec4 body; float fan; vec3 side; float wag; float spun; vec2 around; float travel; };
struct SilkStreams { vec3 dir[${SILK_PHYSICS.streams}]; float pull[${SILK_PHYSICS.streams}]; vec3 hang; float weight; float speed; vec2 around; float travel; float fast; float stop; float free; float quick; };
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
SilkStreams silkStreams(float depth, float H, SilkDrive d) {
  const int READS = ${SILK_PHYSICS.reads};
  const int STREAMS = ${SILK_PHYSICS.streams};
  const float READ_STEP = ${glslFloat(SILK_PHYSICS.readStep)};
  const float INERTIA = ${glslFloat(SILK_PHYSICS.inertia)};
  const float COUPLING = ${glslFloat(SILK_PHYSICS.coupling)};
  const float GRAVITY = ${glslFloat(SILK_PHYSICS.gravity)};
  const float STREAM_SPEED = ${glslFloat(SILK_PHYSICS.streamSpeed)};
  float q = depth + (0.5 - depth) * COUPLING;
  vec3 was[READS + 1];
  was[0] = vec3(0.0, -q * H, 0.0);
  for (int j = 0; j < READS; j++) was[j + 1] = mix(d.top[j], d.bottom[j], q);
  vec3 v[STREAMS];
  for (int s = 0; s < STREAMS; s++) v[s] = (was[s] - was[s + 2]) / (2.0 * READ_STEP) + d.drift;
  SilkStreams f;
  vec3 low = vec3(0.0, -H, 0.0) - d.bottom[1] - (d.bottom[STREAMS - 2] - d.bottom[STREAMS]);
  float fall = dot(low, d.down) / (2.0 * READ_STEP * float(STREAMS - 1) * READ_STEP * GRAVITY);
  f.weight = 1.0 - INERTIA * clamp(fall, 0.0, 1.0);
  f.hang = d.hang;
  f.speed = 0.0;
  f.around = d.around;
  f.travel = d.travel;
  float fastFrom = mix(${glslFloat(SILK_PHYSICS.fastAir[0])}, ${glslFloat(SILK_PHYSICS.fastAirTravel)}, d.travel);
  float full = STREAM_SPEED;
  for (int s = 0; s < STREAMS; s++) full = max(full, 0.5 * length(v[s]));
  f.fast = max(d.spun, (1.0 - d.wag) * clamp((length(v[0]) - fastFrom) / (${glslFloat(SILK_PHYSICS.fastAir[1])} - fastFrom), 0.0, 1.0));
  float fastest = 1e-3;
  for (int s = 0; s < STREAMS; s++) fastest = max(fastest, length(v[s]));
  float gone = 1.0;
  f.stop = 0.0;
  for (int s = 0; s < STREAMS; s++) {
    float l = length(v[s]);
    f.speed += l / float(STREAMS);
    f.pull[s] = min(l / full, 1.0);
    f.dir[s] = l > 1e-6 ? -v[s] / l : f.hang;
    gone *= 1.0 - l / fastest;
    f.stop += gone / float(STREAMS);
  }
  f.free = d.spun * (length(v[0]) / fastest);
  f.quick = 1.0 - d.spun * (1.0 - pow(length(v[0]) / fastest, ${glslFloat(SILK_PHYSICS.spinRelease)}));
  vec3 late = -((was[0] - was[1]) / READ_STEP + d.drift);
  float ll = length(late);
  if (ll > 1e-6) {
    vec3 t = mix(f.dir[0], late / ll, d.spun * min(ll / max(length(v[0]), 1e-3), 1.0));
    float tl = length(t);
    if (tl > 1e-6) f.dir[0] = t / tl;
  }
  float take = (1.0 - d.wag) * clamp((length(v[0]) - ${glslFloat(SILK_PHYSICS.takeAir[0])}) / ${glslFloat(SILK_PHYSICS.takeAir[1] - SILK_PHYSICS.takeAir[0])}, 0.0, 1.0);
  for (int s = 1; s < STREAMS; s++) f.pull[s] = max(f.pull[s], take * f.pull[0]);
  return f;
}
vec3 silkTurn(vec3 a, vec3 b, float f, vec2 around, float travel) {
  float tie = mix(${glslFloat(TIE_BREAK)}, ${glslFloat(TIE_BREAK_TRAVEL)}, travel);
  float c = clamp(dot(a, b), -1.0, 1.0);
  float t = tie * max(-c, 0.0) - (1.0 - travel) * min(dot(b.xz, around), 0.0) * smoothstep(0.0, ${glslFloat(TURN_OFF)}, -c);
  vec3 n = cross(a, b + t * vec3(around.x, 0.0, around.y));
  float l = length(n);
  if (l < 1e-6) {
    n = vec3(a.y, -a.x, 0.0);
    l = length(n);
    if (l < 1e-6) { n = vec3(0.0, a.z, -a.y); l = length(n); }
  }
  float angle = f * acos(c);
  return a * cos(angle) + cross(n, a) * (sin(angle) / l);
}
vec4 silkStripForce(float x, SilkStreams f) {
  const int STREAMS = ${SILK_PHYSICS.streams};
  const float HANG_HOLD = ${glslFloat(SILK_PHYSICS.hangHold)};
  const float ROOT_LEAD = ${glslFloat(SILK_PHYSICS.rootLead)};
  float lead = ROOT_LEAD * (1.0 - smoothstep(0.0, 1.0, x));
  vec3 stream = vec3(0.0);
  float all = 0.0;
  for (int s = 0; s < STREAMS; s++) {
    float share = f.pull[s] * (1.0 + lead * (1.0 - 2.0 * float(s) / float(STREAMS - 1)));
    all += share;
    stream += share * mix(f.dir[s], f.dir[0], f.fast);
  }
  float together = length(stream);
  float have = all > 1e-6 ? together * together / all * (1.0 - f.stop * f.stop) * f.quick : 0.0;
  float held = (float(STREAMS) - have + HANG_HOLD) * (1.0 - f.free) * f.weight;
  float share = have / (have + held);
  vec3 air = together > 1e-6 ? stream / together : vec3(0.0);
  vec3 to = together > 1e-6 ? silkTurn(f.hang, air, share, f.around, f.travel) : f.hang;
  float laid = ${glslFloat(SILK_PHYSICS.open)} * smoothstep(${glslFloat(SILK_PHYSICS.maxHang)}, 1.0, abs(to.y));
  to.xz += laid * (share * air.xz + (1.0 - share * length(air.xz)) * f.weight * f.around);
  return vec4(normalize(to), share);
}
void silkStripDir(float x, SilkStreams f, SilkStreams mid, out vec3 dir, out vec2 side) {
  const float ROOT = ${glslFloat(SILK_PHYSICS.root)};
  const float MAX_TWIST = ${glslFloat(SILK_PHYSICS.maxTwist)};
  const float MAX_SHEAR = ${glslFloat(SILK_PHYSICS.maxShear)};
  vec4 F = silkStripForce(x, f);
  vec4 M = silkStripForce(x, mid);
  float lp = length(F.xz), lm = length(M.xz);
  vec2 m = lm > 1e-6 ? M.xz / lm : vec2(1.0, 0.0);
  float own = min(2.0 * F.w / (F.w + M.w + 1e-3), 1.0);
  float a = own * MAX_TWIST * (m.x * F.z - m.y * F.x) / (lp + lm + 1e-6);
  float ca = cos(a), sa = sin(a);
  vec2 p = vec2(M.x * ca - M.z * sa, M.x * sa + M.z * ca);
  float py = clamp(M.y + own * (F.y - M.y), M.y - MAX_SHEAR, M.y + MAX_SHEAR) * smoothstep(0.0, ROOT, x);
  vec3 to = vec3(p.x, py, p.y);
  float l = length(to);
  dir = l > 1e-6 ? to / l : vec3(1.0, 0.0, 0.0);
  side = p / max(lm, ${glslFloat(FACE_FADE)});
}
float silkClear(vec3 p, SilkDrive d, out vec3 n) {
  n = vec3(1.0, 0.0, 0.0);
  float h = d.body.w;
  if (!(h > 0.0)) return ${glslFloat(SILK_NO_GROUND)};
  vec3 up = -d.down;
  vec3 fwd = cross(up, d.side);
  float tc = clamp(dot(p - d.body.xyz, up), 0.0, ${glslFloat(SILK_BODY.shoulders)} * h);
  float blend = smoothstep(${glslFloat(SILK_BODY.hips[0])} * h, ${glslFloat(SILK_BODY.hips[1])} * h, tc);
  float across = mix(${glslFloat(SILK_BODY.legs[0])}, ${glslFloat(SILK_BODY.trunk[0])}, blend) * h;
  float deep = mix(${glslFloat(SILK_BODY.legs[1])}, ${glslFloat(SILK_BODY.trunk[1])}, blend) * h;
  vec3 q = p - d.body.xyz - tc * up;
  float far = length(q);
  float size = length(vec3(dot(q, d.side) / across, dot(q, up) / deep, dot(q, fwd) / deep));
  float clear = -deep;
  if (far > 1e-6 && size > 1e-6) { n = q / far; clear = far * (1.0 - 1.0 / size); }
  else n = fwd;
  vec3 m = p - d.body.xyz - ${glslFloat(SILK_BODY.head)} * h * up;
  float hx = length(m);
  float head = hx - ${glslFloat(SILK_BODY.headSize)} * h;
  if (head < clear) { n = hx > 1e-6 ? m / hx : up; clear = head; }
  return clear;
}
vec3 silkSymbol(vec3 p, float down, float fly, SilkDrive d) {
  vec3 at = vec3(0.0, -down, 0.0);
  p = at + min(1.0, ${glslFloat(SILK_FIGURE.fly)} / fly) * (p - at);
  if (!(d.body.w > 0.0)) return p;
  vec3 q = p - d.body.xyz;
  vec3 o = q - dot(q, d.down) * d.down;
  float far = length(o);
  return far > ${glslFloat(SILK_FIGURE.reach)} ? p - o * (1.0 - ${glslFloat(SILK_FIGURE.reach)} / far) : p;
}
vec3 silkAround(vec3 p, float out_, float down, float H, SilkDrive d) {
  vec3 n;
  float inside = silkClear(p, d, n);
  if (inside >= 0.0) return p;
  p -= inside * min(out_ / ${glslFloat(SILK_BODY.fade)}, 1.0) * n;
  vec3 w = p + vec3(0.0, down, 0.0);
  float ww = dot(w, w);
  if (ww < 1e-12) return p;
  vec3 a = w.y * vec3(0.0, -down, H - down);
  vec3 k = (-a + sqrt(a * a + ww * out_ * out_)) / ww;
  return vec3(0.0, -down, 0.0) + min(1.0, min(k.x, min(k.y, k.z))) * w;
}
vec3 silkBend(vec3 a, vec3 b) {
  const float BEND = ${glslFloat(SILK_PHYSICS.maxBend)};
  float c = dot(a, b);
  if (c >= cos(BEND)) return b;
  vec3 p = b - c * a;
  float l = length(p);
  if (l < 1e-5) {
    p = vec3(a.y, -a.x, 0.0);
    l = length(p);
    if (l < 1e-5) { p = vec3(1.0, 0.0, 0.0); l = 1.0; }
  }
  return cos(BEND) * a + (sin(BEND) / l) * p;
}
float silkStrip(float u, float depth, float W, float H, SilkDrive d, SilkStreams f, SilkStreams mid, out vec3 run, out vec3 dir, out vec2 side, out float laid) {
  const int STEPS = ${SILK_PHYSICS.steps};
  const float GROUND = ${glslFloat(SILK_PHYSICS.groundClearance)};
  vec3 dirs[STEPS];
  vec3 r = vec3(0.0);
  for (int j = 0; j < STEPS; j++) {
    silkStripDir((float(j) + 0.5) * u / float(STEPS), f, mid, dirs[j], side);
  }
  for (int j = STEPS - 2; j >= 0; j--) dirs[j] = silkBend(dirs[j + 1], dirs[j]);
  for (int j = 0; j < STEPS; j++) r += (u / float(STEPS)) * dirs[j];
  float along = abs(r.y) * W;
  float length2 = dot(r, r) * W * W;
  float dd = clamp(depth, 0.0, 1.0);
  float a = (r.y < 0.0 ? dd : 1.0 - dd) * H;
  float full = u * W;
  float k = length2 > 1e-12 ? min((-a * along + sqrt(a * a * along * along + length2 * full * full)) / length2, 1.0) : 1.0;
  float h = d.height + depth * H * d.down.y;
  float live = 1.0;
  run = vec3(0.0);
  for (int j = 0; j < STEPS; j++) {
    float step_ = k * u / float(STEPS);
    float dh = -W * step_ * dot(dirs[j], d.down);
    float t = h + dh < GROUND ? (dh < 0.0 ? clamp((h - GROUND) / -dh, 0.0, 1.0) : 0.0) : 1.0;
    run += live * t * step_ * dirs[j];
    h += dh;
    if (t < 1.0) live = 0.0;
  }
  laid = k * clamp((h - GROUND) / ${glslFloat(GROUND_FADE)}, 0.0, 1.0);
  silkStripDir(u, f, mid, dir, side);
  float fan = d.fan * (depth - 0.5);
  if (fan != 0.0) {
    mat2 turn = mat2(cos(fan), sin(fan), -sin(fan), cos(fan));
    run.xz = turn * run.xz;
    dir.xz = turn * dir.xz;
    side = turn * side;
  }
  return f.speed;
}
void silkPoint(float u, float v, vec3 size, vec2 phases, SilkDrive drive, float cut, out vec3 pos, out vec3 nrm) {
  const float A = ${glslFloat(SILK_WAVE.amplitude)};
  const float K = ${(TAU / SILK_WAVE.wavelength).toFixed(8)};
  const float SPEED_K = ${glslFloat(SILK_WAVE.speedCoupling)};
  const float LIFT = ${glslFloat(SILK_LIFT_SPEED)};
  const float DEPTH_STEP = ${glslFloat(NORMAL_DEPTH_STEP)};
  const float FLY_STEP = ${glslFloat(NORMAL_FLY_STEP)};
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
  float laid, laid2;
  SilkStreams mid = silkStreams(0.5, H, drive);
  SilkStreams own = silkStreams(depth, H, drive);
  SilkStreams below = silkStreams(depth + DEPTH_STEP, H, drive);
  float sp = silkStrip(u, depth, W, H, drive, own, mid, run, dir, side, laid);
  float sp2 = silkStrip(u, depth + DEPTH_STEP, W, H, drive, below, mid, run2, dir, side2, laid2);
  silkStrip(u + FLY_STEP, depth, W, H, drive, own, mid, run3, dir, side3, laid2);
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
  float z = laid * m * A * (bellyK * su * sv + waveK * env * st);
  float lift2 = clamp(sp2 / LIFT, 0.0, 1.0);
  float bellyK2 = 1.8 * lift2 * min(1.0 + SPEED_K * sp2, 3.0) * bb;
  float waveK2 = 0.5 * (0.3 + 0.7 * lift2);
  float dzd = (laid * m * A * (bellyK2 * su * sv + waveK2 * env * st) - z) / DEPTH_STEP;
  float dzu = laid * m * A * (bellyK * PI_ * cu * sv + waveK * (envSlope * st + env * ct * K * W));
  float dzv = laid * m * A * (bellyK * PI_ * su * cv + waveK * env * ct * 1.5);
  pos = vec3(0.0, -depth * H, 0.0) + W * run + z * face;
  pos = silkAround(pos, u * W, clamp(depth, 0.0, 1.0) * H, H, drive);
  if (drive.fan != 0.0) pos = silkSymbol(pos, depth * H, W, drive);
  vec3 dd = vec3(0.0, -H, 0.0) + W * (run2 - run) / DEPTH_STEP + z * faceD + dzd * face;
  vec3 du = W * (run3 - run) / FLY_STEP + dDepth * dd + dzu * face + z * faceU;
  vec3 dv = -max(tb.y - tb.x, MIN_DEPTH) * dd + dzv * face;
  vec3 n = cross(du, dv);
  float l = length(n);
  nrm = l > 1e-8 ? n / l : face;
}
`;
