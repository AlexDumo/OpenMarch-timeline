/**
 * The silk's momentum (trial; props-spec.md section 7, "Silk with
 * momentum"): how a silk lies at a moment, worked out from where its pole
 * has been over the last 2 to 4 seconds. Nothing is kept from one drawn
 * frame to the next, so a count gives the same silk played, scrubbed,
 * jumped to or exported.
 *
 * The cloth is a few strips down the hoist, each a few segments out to the
 * fly. A segment's direction is on a spring that swings: it is pulled toward
 * where its weight, the air and the sleeve would lay it, and toward the
 * segment before it, so a change starts at the sleeve and runs out to the
 * fly, and the cloth carries on past a stop and swings back. The springs are
 * replayed over the window every time, in fixed steps of show time, rather
 * than summed: only a replay can stop the cloth at the performer's body, at
 * the moment it got there, and let the rest of it go on around.
 *
 * The steps fall on fixed moments of the show, and so do the window's
 * starts, a second apart: a frame is a blend of the replays from two
 * starts, each with one short step of its own. Played through, each replay
 * goes on from the step before; jumped to, it is made again from its start.
 * Both come to the same numbers, so what is kept is a cache of a pure function.
 *
 * Space: the performer's own, in meters, but turned the way the field is,
 * so a performer who turns carries the pole through still air. Pure: no
 * three.js.
 */
import { SILK_BODY } from "./silkWave";

/** How a silk with momentum moves. First takes, tuned by eye against real guard work, not measured cloth. */
export const SILK_SPRINGS = {
    /** The replay's step, s, and how many at least a whole replay takes: 2 s, longer than a swing lasts. */
    step: 0.025,
    steps: 80,
    /** How many steps a replay's start stays put: the replays of two starts, that far apart, are blended over them. */
    stay: 40,
    /** m/s². */
    gravity: 9.81,
    /**
     * Each segment's spring, the sleeve's first and the fly's last: how
     * fast all its pulls at once would swing it, rad/s, and how fast its
     * swing dies, per second.
     */
    rate: [26, 22, 20, 18, 17],
    fade: [14, 10, 8, 7, 6.5],
    /** The speed at which the air on the cloth weighs half what the cloth does, m/s. */
    airSpeed: 1.5,
    /** The share of the performer's own travel the cloth feels: a walking performer's silk hangs, and leans. */
    travelAir: 0.25,
    /** How much of the pole's own acceleration the cloth feels: 1 floats in a toss. */
    inertia: 1,
    /** The most of that, gravities. */
    inertiaMost: 2,
    /** How light the pulls on the cloth are when it goes slack, gravities: it then keeps the way it was going. */
    slack: 0.35,
    /** How near its pole's line a segment may lie (the sine of the angle between), the sleeve's first. */
    narrow: [0.5, 0.35, 0.25, 0.2, 0.2],
    /** How far each strip moves with the middle of the hoist rather than its own place on it. */
    together: 0.4,
    /** What the sleeve takes out of the pull along the pole, by segment: the cloth leaves it square. */
    square: [0.85, 0.55, 0.35, 0.25, 0.2],
    /** The pull out across the pole, by segment. */
    open: [1.2, 0.6, 0.4, 0.3, 0.25],
    /** The part of that toward the fly's own side of the pole, and away from the performer. */
    ownSide: 1.2,
    /** From which lean of the pole its own side no longer holds the cloth up, and from which not at all (the squared sine of it). */
    leans: [0.02, 0.4],
    away: 0.5,
    /** The pull toward the segment before: what carries a change out to the fly. */
    follow: [0, 0.7, 0.8, 0.85, 0.9],
    /** The pull toward the strips beside it: the cloth between them. */
    weave: 1.3,
    /** How near the body the cloth starts to be held off it, m, and how hard, gravities. */
    cushion: 0.2,
    cushionPull: 0.5,
    /** How far outside the body the springs' own cloth is kept, m: the surface between them bends nearer. */
    skin: 0.035,
    /** The fastest the body moves cloth out of itself, m/s: cloth caught on the far side slides around, it doesn't jump. */
    yields: 4,
    /** How far off its own pole each segment's end is kept, m, the sleeve's first. */
    clear: [0, 0.15, 0.22, 0.26, 0.28],
    /** The fastest that moves it, m/s: cloth caught across the pole slides around, it doesn't jump. */
    slides: 3,
    /** How far above the ground it lies, m, and how fast the turf takes its sliding, per second. */
    ground: 0.045,
    grip: 14,
} as const;

/** Strips down the hoist and segments out to the fly, by detail. */
export interface SilkNet {
    rows: number;
    segments: number;
}
export const SILK_NET: SilkNet = { rows: 4, segments: 5 };
/** The low tier's: a little over half the work. */
export const SILK_NET_LOW: SilkNet = { rows: 3, segments: 4 };

/**
 * Floats in one read of the pole: the top of the hoist (3), the way up the
 * pole (3) and out to the fly's side (3) as the frame has them, not unit
 * length; the heading's cosine and sine; the performer's travel over the
 * ground (x, z), m/s. All in the performer's space as they faced then.
 */
export const SILK_READ_FLOATS = 13;

/** Writes the pole as it was at show time `seconds` into `out` from `o` ({@link SILK_READ_FLOATS}). */
export type SilkReader = (
    seconds: number,
    out: Float64Array,
    o: number,
) => void;

/** One of {@link SILK_SPRINGS}' lists at segment `k` of `n`, between its own five. */
function along(list: readonly number[], k: number, n: number): number {
    const x = n > 1 ? (k / (n - 1)) * (list.length - 1) : 0;
    const i = Math.min(Math.floor(x), list.length - 2);
    return list[i] + (x - i) * (list[i + 1] - list[i]);
}

/** A segment's pulls and spring. */
interface Segment {
    rate: number;
    fade: number;
    square: number;
    open: number;
    follow: number;
    narrow: number;
    clear: number;
}

const sq = (x: number) => x * x;

/** Smooth from 0 at `a` to 1 at `b`. */
function ramp(a: number, b: number, x: number): number {
    const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
    return t * t * (3 - 2 * t);
}

/** Where {@link offBody} put the end of a segment, the way it pushed it (unit) and how far. */
const OFF = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, by: 0 };

/**
 * Keeps the segment from `a` to `b` (in the body's own space: X across, Z
 * out the front) out of a body `h` m tall: where it would pass through, its
 * end goes along the surface instead. The cloth is joined to its pole, so
 * what decides the side is where the segment comes from, not how deep its
 * end is. Into {@link OFF}.
 */
function offBody(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    h: number,
    skin: number,
): void {
    const B = SILK_BODY;
    OFF.x = bx;
    OFF.y = by;
    OFF.z = bz;
    OFF.by = 0;
    // the trunk and legs: an upright oval column with a rounded top
    const deepest = B.trunk[1] * h + skin;
    const top = B.shoulders * h;
    const roof = top + deepest;
    if (!(ay > roof && by > roof)) {
        // the part of it under the column's top
        let t0 = 0;
        let t1 = 1;
        if (ay > roof) t0 = (roof - ay) / (by - ay);
        else if (by > roof) t1 = (roof - ay) / (by - ay);
        // nearest the upright, in the column's own widths
        const wide = 1 / (B.trunk[0] * h + skin);
        const deep = 1 / deepest;
        const dx = (bx - ax) * wide;
        const dz = (bz - az) * deep;
        const dd = dx * dx + dz * dz;
        let t = dd > 1e-12 ? -(ax * wide * dx + az * deep * dz) / dd : t1;
        t = Math.min(Math.max(t, t0), t1);
        const y = ay + t * (by - ay);
        // how wide it is there: the legs', the trunk's, or its rounded top's
        const blend = ramp(B.hips[0] * h, B.hips[1] * h, y);
        let A = (B.legs[0] + (B.trunk[0] - B.legs[0]) * blend) * h + skin;
        let D = (B.legs[1] + (B.trunk[1] - B.legs[1]) * blend) * h + skin;
        if (y > top) {
            const round = Math.sqrt(Math.max(1 - sq((y - top) / deepest), 0));
            A *= round;
            D *= round;
        }
        if (A > 1e-4) pushOut(ax, az, t, A, D);
    }
    // the head, a ball
    const r = B.headSize * h + skin;
    const cy = B.head * h;
    const ex = OFF.x - ax;
    const ey = OFF.y - ay;
    const ez = OFF.z - az;
    const ee = ex * ex + ey * ey + ez * ez;
    const gy = ay - cy;
    const t = Math.min(
        Math.max(ee > 1e-12 ? -(ax * ex + gy * ey + az * ez) / ee : 1, 0),
        1,
    );
    let nx = ax + t * ex;
    let ny = gy + t * ey;
    let nz = az + t * ez;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < r && t > 0.02) {
        const w = (1 - l / r) * SIDE_FROM_START;
        const la = Math.sqrt(ax * ax + gy * gy + az * az) || 1;
        nx = nx / r + (w * ax) / la;
        ny = ny / r + (w * gy) / la;
        nz = nz / r + (w * az) / la;
        const ln = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        const by = (r - l) / Math.max(t, 0.25);
        OFF.nx = nx / ln;
        OFF.ny = ny / ln;
        OFF.nz = nz / ln;
        OFF.x += by * OFF.nx;
        OFF.y += by * OFF.ny;
        OFF.z += by * OFF.nz;
        OFF.by = Math.max(OFF.by, by);
    }
}

/** How much the side a segment comes from says which way it is pushed, the deeper it goes. */
const SIDE_FROM_START = 1.5;

/** {@link offBody}'s push off an upright oval `A` by `D`, the segment nearest its middle at `t`. */
function pushOut(
    ax: number,
    az: number,
    t: number,
    A: number,
    D: number,
): void {
    const cx = (ax + t * (OFF.x - ax)) / A;
    const cz = (az + t * (OFF.z - az)) / D;
    const l = Math.sqrt(cx * cx + cz * cz);
    if (l >= 1 || t < 0.02) return;
    const sx = ax / A;
    const sz = az / D;
    const ls = Math.sqrt(sx * sx + sz * sz) || 1;
    const w = (1 - l) * SIDE_FROM_START;
    let nx = cx + (w * sx) / ls;
    let nz = cz + (w * sz) / ls;
    const ln = Math.sqrt(nx * nx + nz * nz) || 1;
    nx /= ln;
    nz /= ln;
    // out until it just touches: |c + k n| = 1, k grown by how near the start the touch is
    const cn = cx * nx + cz * nz;
    const k =
        (-cn + Math.sqrt(Math.max(cn * cn + 1 - l * l, 0))) / Math.max(t, 0.25);
    const px = k * nx * A;
    const pz = k * nz * D;
    const by = Math.sqrt(px * px + pz * pz);
    if (by < 1e-9) return;
    OFF.x += px;
    OFF.z += pz;
    // the surface's own way out there
    const mx = nx / A;
    const mz = nz / D;
    const lm = Math.sqrt(mx * mx + mz * mz) || 1;
    OFF.nx = mx / lm;
    OFF.ny = 0;
    OFF.nz = mz / lm;
    OFF.by = by;
}

/** What one silk is: its size, the bare pole below it, and how tall its performer stands in their own space (m; 0 for no body). */
export interface SilkCloth {
    fly: number;
    header: number;
    bare: number;
    body: number;
}

/** One silk's replays, kept between frames: from one start, and from the next. */
export interface SilkReplay {
    /** The step the two end at; NaN for none yet. */
    at: number;
    /** Directions, their speeds, and where each segment ends: 9 floats a segment. */
    older: Float64Array;
    newer: Float64Array;
    /** Reads of the pole by step, in a ring, and the step each is of. */
    reads: Float64Array;
    readAt: Float64Array;
}

const READS = SILK_SPRINGS.steps + SILK_SPRINGS.stay + 4;

/** Replays silks on one net. Its scratch is shared: one silk at a time. */
export class SilkSprings {
    readonly nodes: number;
    private readonly segs: Segment[];
    private readonly frame: Float64Array;
    private readonly ends: Float64Array;
    private readonly now = new Float64Array(SILK_READ_FLOATS);
    private readonly before: Float64Array;
    /** How many whole steps have been replayed: what the cache saves. */
    replayed = 0;
    /** The last silk solved: how fast its sleeve went through the air just before, m/s. */
    air = 0;

    constructor(readonly net: SilkNet = SILK_NET) {
        const { rows, segments } = net;
        this.nodes = rows * segments;
        const P = SILK_SPRINGS;
        this.segs = Array.from({ length: segments }, (_, k) => ({
            rate: along(P.rate, k, segments),
            fade: along(P.fade, k, segments),
            square: along(P.square, k, segments),
            open: along(P.open, k, segments),
            follow: along(P.follow, k, segments),
            narrow: along(P.narrow, k, segments),
            clear: along(P.clear, k, segments),
        }));
        this.frame = new Float64Array(this.nodes * 9);
        this.ends = new Float64Array(this.nodes * 3);
        this.before = new Float64Array(this.nodes * 3);
    }

    /** Room for one silk's replays. */
    replay(): SilkReplay {
        return {
            at: NaN,
            older: new Float64Array(this.nodes * 9),
            newer: new Float64Array(this.nodes * 9),
            reads: new Float64Array(READS * SILK_READ_FLOATS),
            readAt: new Float64Array(READS).fill(NaN),
        };
    }

    /** Forgets what `r` holds: where its pole was is to be read again. */
    static forget(r: SilkReplay): void {
        r.at = NaN;
        r.readAt.fill(NaN);
    }

    /**
     * Where the silk's segments end at show time `seconds`, into `out`:
     * strip by strip from the top of the hoist, 3 floats a segment, in the
     * performer's space as they face now. `read` gives the pole at any
     * moment; `stagger` (0 or more) shifts the silk's steps, so a band's
     * replays don't all fall on one frame.
     */
    solve(
        cloth: SilkCloth,
        seconds: number,
        stagger: number,
        read: SilkReader,
        r: SilkReplay,
        out: Float64Array,
    ): void {
        const P = SILK_SPRINGS;
        const n = P.steps;
        const g = seconds / P.step + stagger;
        const m = Math.floor(g);
        const part = g - m;
        // (a read may only be asked for within the ring: the last `READS` steps)
        const pole = (i: number): number => {
            const slot = ((i % READS) + READS) % READS;
            const o = slot * SILK_READ_FLOATS;
            if (r.readAt[slot] !== i) {
                read((i - stagger) * P.step, r.reads, o);
                r.readAt[slot] = i;
            }
            return o;
        };
        const { stay } = P;
        const start = Math.floor(m / stay) * stay - n;
        this.catchUp(cloth, m, start, pole, r);
        this.air =
            (1 - part) *
                this.airOver(cloth, r.reads, pole(m - 2), pole(m - 1)) +
            part * this.airOver(cloth, r.reads, pole(m - 1), pole(m));
        read(seconds, this.now, 0);
        // each goes on to the moment itself, and the silk from the one to the other
        const at = ramp(0, 1, (g - start - n) / stay);
        const h = part * P.step;
        const { ends, frame: f } = this;
        ends.fill(0);
        for (let k = 0; k < 2; k++) {
            const weight = k ? at : 1 - at;
            if (weight === 0) continue;
            f.set(k ? r.newer : r.older);
            if (h > 1e-5)
                this.advance(
                    cloth,
                    r.reads,
                    pole(m - 1),
                    pole(m),
                    this.now,
                    0,
                    h,
                    f,
                );
            for (let i = 0, o = 0; i < this.nodes; i++, o += 3) {
                ends[o] += weight * f[i * 9 + 6];
                ends[o + 1] += weight * f[i * 9 + 7];
                ends[o + 2] += weight * f[i * 9 + 8];
            }
        }
        // turned from the field's way round to the performer's
        const c = this.now[9];
        const s = this.now[10];
        for (let i = 0, o = 0; i < this.nodes; i++, o += 3) {
            const x = ends[o];
            const z = ends[o + 2];
            out[o] = c * x - s * z;
            out[o + 1] = ends[o + 1];
            out[o + 2] = s * x + c * z;
        }
    }

    /** Brings both of `r`'s replays to step `m`, the first from step `start` on. */
    private catchUp(
        cloth: SilkCloth,
        m: number,
        start: number,
        pole: (i: number) => number,
        r: SilkReplay,
    ): void {
        const { stay, steps } = SILK_SPRINGS;
        if (r.at === m) return;
        const was = Math.floor(r.at / stay) * stay - steps;
        // farther on from the step before, or from its start
        const on = (from: number, after: number, state: Float64Array) => {
            for (let i = after + 1; i <= m; i++)
                this.step(cloth, from, i, pole, r.reads, state);
        };
        if (r.at < m && was === start) {
            on(start, r.at, r.older);
            on(start + stay, r.at, r.newer);
        } else if (r.at < m && was === start - stay) {
            const spare = r.older;
            r.older = r.newer;
            r.newer = spare;
            on(start, r.at, r.older);
            this.run(cloth, start + stay, m, pole, r.reads, r.newer);
        } else {
            this.run(cloth, start, m, pole, r.reads, r.older);
            this.run(cloth, start + stay, m, pole, r.reads, r.newer);
        }
        r.at = m;
    }

    /** Replays from step `from`, where the silk is taken as hanging still, to step `to`, into `state`. */
    private run(
        cloth: SilkCloth,
        from: number,
        to: number,
        pole: (i: number) => number,
        reads: Float64Array,
        state: Float64Array,
    ): void {
        const h = SILK_SPRINGS.step;
        // hanging: let go from straight out of the pole, the springs dead
        const o = pole(from);
        this.start(cloth, reads, o, state);
        for (let k = 0; k < SETTLE; k++) {
            this.advance(cloth, reads, o, o, reads, o, h, state);
            for (let i = 0; i < this.nodes; i++)
                state[i * 9 + 3] = state[i * 9 + 4] = state[i * 9 + 5] = 0;
        }
        for (let i = from + 1; i <= to; i++)
            this.step(cloth, from, i, pole, reads, state);
    }

    /** Replays the step to `i` into `state`, of a window that started at `from`. */
    private step(
        cloth: SilkCloth,
        from: number,
        i: number,
        pole: (i: number) => number,
        reads: Float64Array,
        state: Float64Array,
    ): void {
        this.advance(
            cloth,
            reads,
            pole(Math.max(i - 2, from)),
            pole(i - 1),
            reads,
            pole(i),
            SILK_SPRINGS.step,
            state,
        );
        this.replayed++;
    }

    /** How fast the middle of the hoist went through the air over the step between two reads, m/s. */
    private airOver(
        cloth: SilkCloth,
        reads: Float64Array,
        oA: number,
        oB: number,
    ): number {
        const P = SILK_SPRINGS;
        const half = 0.5 * cloth.header;
        const at = (o: number, k: number) =>
            reads[o + k] - half * reads[o + 3 + k];
        const ax = reads[oA + 9] * at(oA, 0) + reads[oA + 10] * at(oA, 2);
        const az = -reads[oA + 10] * at(oA, 0) + reads[oA + 9] * at(oA, 2);
        const bx = reads[oB + 9] * at(oB, 0) + reads[oB + 10] * at(oB, 2);
        const bz = -reads[oB + 10] * at(oB, 0) + reads[oB + 9] * at(oB, 2);
        const x = (bx - ax) / P.step + P.travelAir * reads[oB + 11];
        const y = (at(oB, 1) - at(oA, 1)) / P.step;
        const z = (bz - az) / P.step + P.travelAir * reads[oB + 12];
        return Math.sqrt(x * x + y * y + z * z);
    }

    /** Lays `state` straight out from the pole read at `o`, toward the fly's side and down. */
    private start(
        cloth: SilkCloth,
        reads: Float64Array,
        o: number,
        state: Float64Array,
    ): void {
        const { rows, segments } = this.net;
        const c = reads[o + 9];
        const s = reads[o + 10];
        const xl =
            Math.sqrt(sq(reads[o + 6]) + sq(reads[o + 7]) + sq(reads[o + 8])) ||
            1;
        const fx = (c * reads[o + 6] + s * reads[o + 8]) / xl;
        const fy = reads[o + 7] / xl;
        const fz = (-s * reads[o + 6] + c * reads[o + 8]) / xl;
        let dx = 0.6 * fx;
        let dy = 0.6 * fy - 0.8;
        let dz = 0.6 * fz;
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        dx /= l;
        dy /= l;
        dz /= l;
        const seg = cloth.fly / segments;
        for (let r = 0; r < rows; r++) {
            const down = (r / (rows - 1)) * cloth.header;
            const x = reads[o] - down * reads[o + 3];
            const y = reads[o + 1] - down * reads[o + 4];
            const z = reads[o + 2] - down * reads[o + 5];
            const sx = c * x + s * z;
            const sz = -s * x + c * z;
            for (let k = 0; k < segments; k++) {
                const i = (r * segments + k) * 9;
                state[i] = dx;
                state[i + 1] = dy;
                state[i + 2] = dz;
                state[i + 3] = state[i + 4] = state[i + 5] = 0;
                state[i + 6] = sx + (k + 1) * seg * dx;
                state[i + 7] = y + (k + 1) * seg * dy;
                state[i + 8] = sz + (k + 1) * seg * dz;
            }
        }
    }

    /**
     * Moves `state` on by `h` s, over which the pole went from the read at
     * `oA` of `reads` to the one at `oB` of `to`; `oP` is the read a whole
     * step before `oA` (or `oA` itself: it stood still).
     */
    // eslint-disable-next-line max-lines-per-function -- one pass over the cloth, its scalars kept off the heap
    private advance(
        cloth: SilkCloth,
        reads: Float64Array,
        oP: number,
        oA: number,
        to: Float64Array,
        oB: number,
        h: number,
        state: Float64Array,
    ): void {
        const P = SILK_SPRINGS;
        const { rows, segments } = this.net;
        const { segs, before } = this;
        const whole = cloth.fly / segments;
        const H = cloth.header;
        const tall = cloth.body;
        for (let i = 0; i < this.nodes; i++) {
            before[i * 3] = state[i * 9];
            before[i * 3 + 1] = state[i * 9 + 1];
            before[i * 3 + 2] = state[i * 9 + 2];
        }
        // the two reads turned the way the field is
        const cA = reads[oA + 9];
        const sA = reads[oA + 10];
        const cB = to[oB + 9];
        const sB = to[oB + 10];
        const aTx = cA * reads[oA] + sA * reads[oA + 2];
        const aTy = reads[oA + 1];
        const aTz = -sA * reads[oA] + cA * reads[oA + 2];
        const aYx = cA * reads[oA + 3] + sA * reads[oA + 5];
        const aYy = reads[oA + 4];
        const aYz = -sA * reads[oA + 3] + cA * reads[oA + 5];
        const bTx = cB * to[oB] + sB * to[oB + 2];
        const bTy = to[oB + 1];
        const bTz = -sB * to[oB] + cB * to[oB + 2];
        const bYx = cB * to[oB + 3] + sB * to[oB + 5];
        const bYy = to[oB + 4];
        const bYz = -sB * to[oB + 3] + cB * to[oB + 5];
        const yl = 1 / (Math.sqrt(bYx * bYx + bYy * bYy + bYz * bYz) || 1);
        const Yx = bYx * yl;
        const Yy = bYy * yl;
        const Yz = bYz * yl;
        const Xx0 = cB * to[oB + 6] + sB * to[oB + 8];
        const Xy0 = to[oB + 7];
        const Xz0 = -sB * to[oB + 6] + cB * to[oB + 8];
        const xl = 1 / (Math.sqrt(Xx0 * Xx0 + Xy0 * Xy0 + Xz0 * Xz0) || 1);
        const Xx = Xx0 * xl;
        const Xy = Xy0 * xl;
        const Xz = Xz0 * xl;
        const vx = to[oB + 11];
        const vz = to[oB + 12];

        // the cloth's weight, less what the pole's own acceleration takes of
        // it: the acceleration of the pole's middle, which a spin turns about
        // and a toss carries
        const mid = 0.5 * (H + cloth.bare);
        const cP = reads[oP + 9];
        const sP = reads[oP + 10];
        const px = reads[oP] - mid * reads[oP + 3];
        const pz = reads[oP + 2] - mid * reads[oP + 5];
        const pMx = cP * px + sP * pz;
        const pMy = reads[oP + 1] - mid * reads[oP + 4];
        const pMz = -sP * px + cP * pz;
        const aMx = aTx - mid * aYx;
        const aMy = aTy - mid * aYy;
        const aMz = aTz - mid * aYz;
        const stood = oP === oA ? Infinity : P.step;
        const span = P.inertia / (P.gravity * 0.5 * (h + P.step));
        let gx =
            -span *
            ((bTx - mid * bYx - aMx) / h +
                vx -
                (aMx - pMx) / stood -
                reads[oA + 11]);
        let gy = -span * ((bTy - mid * bYy - aMy) / h - (aMy - pMy) / stood);
        let gz =
            -span *
            ((bTz - mid * bYz - aMz) / h +
                vz -
                (aMz - pMz) / stood -
                reads[oA + 12]);
        const gl = Math.sqrt(gx * gx + gy * gy + gz * gz);
        const most = 1 / Math.sqrt(1 + sq(gl / P.inertiaMost));
        gx *= most;
        gy = gy * most - 1;
        gz *= most;

        // out from the performer, where the hoist's middle is
        const half = 0.5 * H;
        const hx = bTx - half * bYx;
        const hz = bTz - half * bYz;
        const out = tall > 0 ? P.away / Math.sqrt(hx * hx + hz * hz + 0.04) : 0;
        // toward its own side of the pole, but never up: the sleeve turns
        // freely on a pole that leans, and the cloth falls to its low side
        const lean = 1 - Yy * Yy;
        const climbs =
            lean > 1e-6
                ? (Math.max(Xy, 0) * ramp(P.leans[0], P.leans[1], lean)) / lean
                : 0;
        const ox = P.ownSide * (Xx + climbs * Yy * Yx) + out * hx;
        const oy = P.ownSide * (Xy - climbs * lean);
        const oz = P.ownSide * (Xz + climbs * Yy * Yz) + out * hz;

        for (let k = 0; k < segments; k++) {
            const K = segs[k];
            const w2 = h * K.rate * K.rate;
            const dies = Math.exp(-K.fade * h);
            for (let r = 0; r < rows; r++) {
                const i = (r * segments + k) * 9;
                const b = (r * segments + k) * 3;
                // the air on this strip: against where its part of the sleeve goes
                const at = r / (rows - 1);
                const q = (at + (0.5 - at) * P.together) * H;
                const wx =
                    (bTx - q * bYx - aTx + q * aYx) / h + P.travelAir * vx;
                const wy = (bTy - q * bYy - aTy + q * aYy) / h;
                const wz =
                    (bTz - q * bYz - aTz + q * aYz) / h + P.travelAir * vz;
                const w = Math.sqrt(wx * wx + wy * wy + wz * wz) / P.airSpeed;
                const air = -w / ((1 + w) * P.airSpeed);
                let Fx = gx + air * wx;
                let Fy = gy + air * wy;
                let Fz = gz + air * wz;
                const F = Math.sqrt(Fx * Fx + Fy * Fy + Fz * Fz);
                // the body holds it off
                let hold = 0;
                let nx = 0;
                let nz = 0;
                if (tall > 0) {
                    const x = state[i + 6];
                    const y = state[i + 7];
                    const z = state[i + 8];
                    if (y < tall + 0.1) {
                        const bx = cB * x - sB * z;
                        const bz = sB * x + cB * z;
                        const A = SILK_BODY.trunk[0] * tall;
                        const D = SILK_BODY.trunk[1] * tall;
                        const size = Math.sqrt(sq(bx / A) + sq(bz / D));
                        const far = Math.sqrt(bx * bx + bz * bz);
                        const clear = size > 1e-6 ? far * (1 - 1 / size) : -D;
                        if (clear < P.cushion) {
                            hold =
                                P.cushionPull *
                                ramp(P.cushion, 0, clear) *
                                ramp(tall + 0.1, tall - 0.1, y);
                            const ex = bx / (A * A);
                            const ez = bz / (D * D);
                            const el =
                                hold / (Math.sqrt(ex * ex + ez * ez) || 1);
                            nx = el * (cB * ex + sB * ez);
                            nz = el * (-sB * ex + cB * ez);
                        }
                    }
                }
                // square to the pole at the sleeve, and open
                const Fp = Fx * Yx + Fy * Yy + Fz * Yz;
                const f = 1 / (F + P.slack);
                let qx = (Fx - Fp * Yx) * f + ox;
                let qy = (Fy - Fp * Yy) * f + oy;
                let qz = (Fz - Fp * Yz) * f + oz;
                const qp = qx * Yx + qy * Yy + qz * Yz;
                qx -= qp * Yx;
                qy -= qp * Yy;
                qz -= qp * Yz;
                const ql =
                    K.open / Math.sqrt(qx * qx + qy * qy + qz * qz + 0.05);
                const sleeve = K.square * Fp;
                Fx = (Fx - sleeve * Yx) * f;
                Fy = (Fy - sleeve * Yy) * f;
                Fz = (Fz - sleeve * Yz) * f;
                let Tx = Fx + ql * qx + nx;
                let Ty = Fy + ql * qy;
                let Tz = Fz + ql * qz + nz;
                let pull = F * f + K.open + hold;
                if (k > 0) {
                    Tx += K.follow * before[b - 3];
                    Ty += K.follow * before[b - 2];
                    Tz += K.follow * before[b - 1];
                    pull += K.follow;
                }
                const step = segments * 3;
                if (r > 0) {
                    Tx += P.weave * before[b - step];
                    Ty += P.weave * before[b - step + 1];
                    Tz += P.weave * before[b - step + 2];
                    pull += P.weave;
                }
                if (r < rows - 1) {
                    Tx += P.weave * before[b + step];
                    Ty += P.weave * before[b + step + 1];
                    Tz += P.weave * before[b + step + 2];
                    pull += P.weave;
                }
                // the pull turns it, and it swings on: a direction on a ball,
                // so it goes around its pole and never through it
                const dx = before[b];
                const dy = before[b + 1];
                const dz = before[b + 2];
                const all =
                    1 / (1 + K.open + (k > 0 ? K.follow : 0) + 2 * P.weave);
                const firm = (Math.min(pull * all, 1) / pull) * w2;
                const Td = Tx * dx + Ty * dy + Tz * dz;
                let sx = (state[i + 3] + firm * (Tx - Td * dx)) * dies;
                let sy = (state[i + 4] + firm * (Ty - Td * dy)) * dies;
                let sz = (state[i + 5] + firm * (Tz - Td * dz)) * dies;
                let ex = dx + h * sx;
                let ey = dy + h * sy;
                let ez = dz + h * sz;
                let el = 1 / Math.sqrt(ex * ex + ey * ey + ez * ez);
                ex *= el;
                ey *= el;
                ez *= el;
                // not along the pole: around it
                const up = ex * Yx + ey * Yy + ez * Yz;
                let ax = ex - up * Yx;
                let ay = ey - up * Yy;
                let az = ez - up * Yz;
                const off = Math.sqrt(ax * ax + ay * ay + az * az);
                if (off < K.narrow) {
                    // (toward the side it opens to, the nearer the pole it is)
                    const lean = (K.narrow - off) / K.narrow;
                    ax += lean * lean * ox * 0.5;
                    ay += lean * lean * oy * 0.5;
                    az += lean * lean * oz * 0.5;
                    const ap = ax * Yx + ay * Yy + az * Yz;
                    ax -= ap * Yx;
                    ay -= ap * Yy;
                    az -= ap * Yz;
                    const al =
                        1 / (Math.sqrt(ax * ax + ay * ay + az * az) || 1);
                    ax *= al;
                    ay *= al;
                    az *= al;
                    const along =
                        Math.sign(up) * Math.sqrt(1 - K.narrow * K.narrow);
                    ex = K.narrow * ax + along * Yx;
                    ey = K.narrow * ay + along * Yy;
                    ez = K.narrow * az + along * Yz;
                    // what it was closing on the pole with is gone
                    const into = (sx * Yx + sy * Yy + sz * Yz) * Math.sign(up);
                    if (into > 0) {
                        sx -= into * Math.sign(up) * Yx;
                        sy -= into * Math.sign(up) * Yy;
                        sz -= into * Math.sign(up) * Yz;
                    }
                }
                // its speed stays across it
                el = sx * ex + sy * ey + sz * ez;
                state[i] = ex;
                state[i + 1] = ey;
                state[i + 2] = ez;
                state[i + 3] = sx - el * ex;
                state[i + 4] = sy - el * ey;
                state[i + 5] = sz - el * ez;
            }
        }

        // laid out from the pole, kept off the body and the ground
        const apart = (H / (rows - 1)) * 1.03;
        const grip = 1 - Math.exp(-P.grip * h);
        for (let k = 0; k < segments; k++) {
            for (let r = 0; r < rows; r++) {
                const i = (r * segments + k) * 9;
                let ax: number;
                let ay: number;
                let az: number;
                if (k === 0) {
                    const down = (r / (rows - 1)) * H;
                    ax = bTx - down * bYx;
                    ay = bTy - down * bYy;
                    az = bTz - down * bYz;
                } else {
                    ax = state[i - 3];
                    ay = state[i - 2];
                    az = state[i - 1];
                }
                // where it was, over the ground
                const wasX = state[i + 6] - vx * h;
                const wasZ = state[i + 8] - vz * h;
                const wasY = state[i + 7];
                // (as far as the cloth reaches, bent from the segment before)
                const bent =
                    k === 0
                        ? 0
                        : 1 -
                          state[i] * state[i - 9] -
                          state[i + 1] * state[i - 8] -
                          state[i + 2] * state[i - 7];
                const seg = whole * (1 - bent / 12);
                let x = ax + seg * state[i];
                let y = ay + seg * state[i + 1];
                let z = az + seg * state[i + 2];
                let moved = false;
                const { clear } = segs[k];
                if (clear > 0) {
                    // off its own pole, on the side the cloth comes from
                    const qx = x - bTx;
                    const qy = y - bTy;
                    const qz = z - bTz;
                    const up = qx * Yx + qy * Yy + qz * Yz;
                    if (up < 0 && up > -H - cloth.bare) {
                        let nx = qx - up * Yx;
                        let ny = qy - up * Yy;
                        let nz = qz - up * Yz;
                        const off = Math.sqrt(nx * nx + ny * ny + nz * nz);
                        if (off < clear) {
                            const from = (clear - off) / clear;
                            const back =
                                (ax - bTx) * Yx +
                                (ay - bTy) * Yy +
                                (az - bTz) * Yz;
                            nx += from * (ax - bTx - back * Yx);
                            ny += from * (ay - bTy - back * Yy);
                            nz += from * (az - bTz - back * Yz);
                            const nl =
                                1 /
                                (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
                            nx *= nl;
                            ny *= nl;
                            nz *= nl;
                            const ex = bTx + up * Yx + clear * nx - x;
                            const ey = bTy + up * Yy + clear * ny - y;
                            const ez = bTz + up * Yz + clear * nz - z;
                            const e = Math.sqrt(ex * ex + ey * ey + ez * ez);
                            const part = Math.min(1, (P.slides * h) / e);
                            x += part * ex;
                            y += part * ey;
                            z += part * ez;
                            this.stop(state, i, nx, ny, nz);
                            moved = true;
                        }
                    }
                }
                for (let pass = 0; pass < 2; pass++) {
                    let touched = false;
                    if (tall > 0) {
                        offBody(
                            cB * ax - sB * az,
                            ay,
                            sB * ax + cB * az,
                            cB * x - sB * z,
                            y,
                            sB * x + cB * z,
                            tall,
                            P.skin,
                        );
                        if (OFF.by > 0) {
                            touched = true;
                            // (no faster than cloth slides around)
                            const part = Math.min(1, (P.yields * h) / OFF.by);
                            x += part * (cB * OFF.x + sB * OFF.z - x);
                            y += part * (OFF.y - y);
                            z += part * (-sB * OFF.x + cB * OFF.z - z);
                            this.stop(
                                state,
                                i,
                                cB * OFF.nx + sB * OFF.nz,
                                OFF.ny,
                                -sB * OFF.nx + cB * OFF.nz,
                            );
                            const ex = x - ax;
                            const ey = y - ay;
                            const ez = z - az;
                            const e = Math.sqrt(ex * ex + ey * ey + ez * ez);
                            if (e > seg) {
                                x = ax + (ex * seg) / e;
                                y = ay + (ey * seg) / e;
                                z = az + (ez * seg) / e;
                            }
                        }
                    }
                    if (y < P.ground) {
                        touched = true;
                        // it lies out along the ground the way it was going,
                        // its whole length
                        const drop = Math.min(Math.max(ay - P.ground, 0), seg);
                        const reach = Math.sqrt(seg * seg - drop * drop);
                        let lx =
                            x - ax + 0.04 * seg * state[i + 3] + 0.1 * seg * ox;
                        let lz =
                            z - az + 0.04 * seg * state[i + 5] + 0.1 * seg * oz;
                        // and drags: the turf holds what was lying on it
                        if (wasY < P.ground + 0.02) {
                            lx += grip * (wasX - ax - lx);
                            lz += grip * (wasZ - az - lz);
                        }
                        const ll = Math.sqrt(lx * lx + lz * lz) || 1;
                        x = ax + (reach * lx) / ll;
                        y = P.ground;
                        z = az + (reach * lz) / ll;
                        this.stop(state, i, 0, 1, 0);
                        state[i + 3] *= 1 - grip;
                        state[i + 5] *= 1 - grip;
                    }
                    if (!touched) break;
                    moved = true;
                }
                if (moved) {
                    const ex = x - ax;
                    const ey = y - ay;
                    const ez = z - az;
                    const e = Math.sqrt(ex * ex + ey * ey + ez * ez);
                    if (e > 1e-6) {
                        state[i] = ex / e;
                        state[i + 1] = ey / e;
                        state[i + 2] = ez / e;
                    }
                }
                state[i + 6] = x;
                state[i + 7] = y;
                state[i + 8] = z;
            }
            // the strips no farther apart than the cloth between them
            for (let r = 1; r < rows; r++) {
                const i = (r * segments + k) * 9;
                const j = i - segments * 9;
                const ex = state[i + 6] - state[j + 6];
                const ey = state[i + 7] - state[j + 7];
                const ez = state[i + 8] - state[j + 8];
                const e = Math.sqrt(ex * ex + ey * ey + ez * ez);
                if (e <= apart) continue;
                const half = (0.5 * (e - apart)) / e;
                state[i + 6] -= half * ex;
                state[i + 7] -= half * ey;
                state[i + 8] -= half * ez;
                state[j + 6] += half * ex;
                state[j + 7] += half * ey;
                state[j + 8] += half * ez;
            }
        }
    }

    /** Takes what the segment at `i` was swinging into a surface with out of its speed; the surface faces (nx, ny, nz). */
    private stop(
        state: Float64Array,
        i: number,
        nx: number,
        ny: number,
        nz: number,
    ): void {
        const into = state[i + 3] * nx + state[i + 4] * ny + state[i + 5] * nz;
        if (into >= 0) return;
        state[i + 3] -= into * nx;
        state[i + 4] -= into * ny;
        state[i + 5] -= into * nz;
    }
}

/** Steps of the cloth falling still into its hang before a window starts. */
const SETTLE = 12;
