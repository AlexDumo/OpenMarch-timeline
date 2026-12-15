// cspell:words highp
/**
 * What moves a silk at a count ({@link SilkDriveInput}), worked out from
 * where its frame is now and where it was a short while ago: the guard moves
 * plan's "Silk". The frames come from the bake at the count and at five
 * earlier moments ({@link silkLagCounts}), never from the frames drawn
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
import {
    SILK_BODY,
    SILK_FIGURE,
    SILK_NO_GROUND,
    SILK_PHYSICS,
    silkHang,
    type SilkDriveInput,
} from "./silkWave";

type Matrix = ArrayLike<number>;

/** How far back each earlier read is, the nearest first, s. */
export const SILK_READ_SECONDS: readonly number[] = Array.from(
    { length: SILK_PHYSICS.reads },
    (_, j) => (j + 1) * SILK_PHYSICS.readStep,
);

/** How far back the earlier reads are, in counts that all last `secondsPerCount`. */
export function silkLagCounts(secondsPerCount: number): number[] {
    return SILK_READ_SECONDS.map((s) =>
        secondsPerCount > 0 ? s / secondsPerCount : 0,
    );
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
    drive: {
        tops: SILK_READ_SECONDS.map(() => [0, 0, 0]),
        bottoms: SILK_READ_SECONDS.map(() => [0, -1, 0]),
        down: [0, -1, 0],
        drift: [0, 0, 0],
        height: SILK_NO_GROUND,
        hang: [1, 0, 0],
        body: [0, 0, 0, 0],
        fan: 0,
        side: [1, 0, 0],
        wag: 0,
        spun: 0,
        around: [0, 1],
    } as SilkDriveInput,
    mean: [
        [0, 0, 0],
        [0, 0, 0],
    ],
    axes: [
        [0, 0, 0],
        [0, 0, 0],
    ],
    hang: [0, 0, 0],
    by: [0, 0, 0],
    bySum: [0, 0, 0],
    byNow: [0, 0, 0],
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
 * `past[j]` at each earlier read, the nearest first (`SILK_PHYSICS.reads`
 * of them). Its performer travels at (`vx`, `vz`) m/s in their own space and
 * turns at `turn` rad/s, counterclockwise seen from above. `mirror` is −1
 * for a mirror image, and `height` how tall the performer stands in their
 * own space (m; 0 gives the silk no body to go around). `travel` is how far
 * the performer is traveling and not standing, 0 to 1 ({@link silkTravel} of
 * the velocity when none is given). Into `out`, which it returns; the same
 * object every call when none is given.
 *
 * Its hang is the mean of how it would hang from the pole as the pole stood
 * at each read and stands now: a pole that leans over past upright takes
 * the silk to its other side over what the silk remembers, not at once.
 * At each it is pulled a little to the side of the body the pole was on
 * ({@link silkAroundBy}), so it hangs and comes around clear of its
 * performer, not over them.
 */
// eslint-disable-next-line max-lines-per-function -- one pass over the reads
export function silkDrive(
    now: Matrix,
    past: readonly Matrix[],
    header: number,
    vx = 0,
    vz = 0,
    turn = 0,
    mirror = 1,
    height = 0,
    travel = silkTravel(Math.hypot(vx, vz), turn),
    out: SilkDriveInput = S.drive,
): SilkDriveInput {
    const body = (out.body ??= [0, 0, 0, 0]) as number[];
    body[0] = body[1] = body[2] = body[3] = 0;
    out.fan = 0;
    out.wag = 0;
    out.spun = 0;
    out.travel = travel;
    const around = (out.around ??= [0, 1]) as number[];
    around[0] = 0;
    around[1] = mirror < 0 ? -1 : 1;
    const side = (out.side ??= [1, 0, 0]) as number[];
    side[0] = 1;
    side[1] = side[2] = 0;
    const faceBias = (mirror < 0 ? -1 : 1) * SILK_PHYSICS.faceBias;
    const hang = (out.hang ??= [0, 0, 0]) as number[];
    const tops = out.tops as number[][];
    const bottoms = out.bottoms as number[][];
    const down = out.down as number[];
    const drift = out.drift as number[];
    const inv = S.inv;
    const n = tops.length;
    let readable = finite(now) && invertAffine(now, inv);
    for (let j = 0; j < n && readable; j++)
        readable = j < past.length && finite(past[j]);
    if (!readable) {
        // nothing to read: a still pole standing up
        for (let j = 0; j < n; j++) {
            tops[j][0] = tops[j][1] = tops[j][2] = 0;
            bottoms[j][0] = bottoms[j][2] = 0;
            bottoms[j][1] = -header;
        }
        drift[0] = drift[1] = drift[2] = 0;
        down[0] = down[2] = 0;
        down[1] = -1;
        out.height = SILK_NO_GROUND;
        silkHang(down, faceBias, hang);
        return out;
    }
    for (let j = 0; j < n; j++) {
        pastPoint(inv, past[j], 0, tops[j]);
        pastPoint(inv, past[j], -header, bottoms[j]);
    }
    // the ground is under the performer's feet
    out.height = now[13];
    // and their body stands on it there
    body[0] = inv[9];
    body[1] = inv[10];
    body[2] = inv[11];
    body[3] = height;
    // shoulder to shoulder: the performer's own X
    turnInto(inv, 1, 0, 0, side, 0);
    const sl = Math.hypot(side[0], side[1], side[2]) || 1;
    for (let k = 0; k < 3; k++) side[k] /= sl;
    turnInto(inv, 0, -1, 0, down, 0);
    const l = Math.hypot(down[0], down[1], down[2]) || 1;
    for (let k = 0; k < 3; k++) down[k] /= l;
    // the travel, and the turn about the performer's own upright where the hoist's middle is
    const rx = now[12] - (now[4] * header) / 2;
    const rz = now[14] - (now[6] * header) / 2;
    turnInto(inv, vx + turn * rz, 0, vz - turn * rx, drift, 0);
    silkTurning(tops, bottoms, out);
    // how it hangs from the pole as it stands now, and as it stood at each
    // read: but not at one in a fast spin, where it does not hang at all
    const { by, bySum, byNow } = S;
    const bias = SILK_PHYSICS.faceBias;
    // (a performer who travels leaves it the side of its own face)
    const keep = 1 - travel;
    silkAroundBy(now, header, height, mirror, keep, inv, byNow);
    for (let k = 0; k < 3; k++) bySum[k] = byNow[k];
    silkHang(down, bias, hang, AXIS_X, AXIS_Y, byNow);
    const [ax, ay] = S.axes;
    const rates = TURN.rates;
    const MEAN = S.mean;
    for (let k = 0; k < 3; k++) {
        MEAN[0][k] = k === 0 ? 1 : 0;
        MEAN[1][k] = k === 1 ? 1 : 0;
    }
    for (let j = 0; j < n; j++) {
        const m = past[j];
        turnInto(inv, m[0], m[1], m[2], ax, 0);
        turnInto(inv, m[4], m[5], m[6], ay, 0);
        for (const a of S.axes) {
            const al = Math.hypot(a[0], a[1], a[2]) || 1;
            for (let k = 0; k < 3; k++) a[k] /= al;
        }
        silkAroundBy(m, header, height, mirror, keep, inv, by);
        silkHang(down, bias, S.hang, ax, ay, by);
        // (by two reads running, as `spun` is; the oldest has only its own)
        const spinning = spinGate(
            j + 1 < n ? Math.min(rates[j], rates[j + 1]) : rates[j],
        );
        for (let k = 0; k < 3; k++) hang[k] += (1 - spinning) * S.hang[k];
        for (let k = 0; k < 3; k++) {
            MEAN[0][k] += ax[k];
            MEAN[1][k] += ay[k];
            bySum[k] += by[k];
        }
    }
    // (a traveling performer's is the face of the pole's mean, at full length)
    const bl = Math.hypot(bySum[0], bySum[1], bySum[2]);
    const mean = keep / (n + 1) + travel / (bl || 1);
    for (let k = 0; k < 3; k++) bySum[k] *= mean;
    // what comes around now goes mostly by the side the pole is on now
    const late = keep * SILK_PHYSICS.aroundMemory;
    around[0] = byNow[0] + late * (bySum[0] - byNow[0]);
    around[1] = byNow[2] + late * (bySum[2] - byNow[2]);
    // A wagging pole passes upright faster than its silk can change sides:
    // it hangs from where the pole stands on the whole, not from each side
    // in turn.
    if (out.wag) {
        for (const a of MEAN) {
            const al = Math.hypot(a[0], a[1], a[2]) || 1;
            for (let k = 0; k < 3; k++) a[k] /= al;
        }
        // and, wagged about upright, is flung out to its own side
        const up = -(
            MEAN[1][0] * down[0] +
            MEAN[1][1] * down[1] +
            MEAN[1][2] * down[2]
        );
        const flung = keep * ramp(SILK_PHYSICS.wagUpright, up);
        for (let k = 0; k < 3; k++)
            by[k] =
                bySum[k] + (flung * SILK_PHYSICS.wagPull * MEAN[0][k]) / bias;
        silkHang(down, bias, S.hang, MEAN[0], MEAN[1], by);
        const open = out.wag * flung * SILK_PHYSICS.wagOpen;
        around[0] += open * (1 - around[0]);
        around[1] -= open * around[1];
        const hl0 = Math.hypot(hang[0], hang[1], hang[2]) || 1;
        for (let k = 0; k < 3; k++)
            hang[k] = (hang[k] / hl0) * (1 - out.wag) + S.hang[k] * out.wag;
    }
    const hl = Math.hypot(hang[0], hang[1], hang[2]);
    if (hl > 1e-6) for (let k = 0; k < 3; k++) hang[k] /= hl;
    else silkHang(down, faceBias, hang);
    return out;
}

const AXIS_X = [1, 0, 0];
const AXIS_Y = [0, 1, 0];
const TO_POLE = [0, 0, 0];

/**
 * The way a silk whose frame was `m` (in its performer's space) is pulled,
 * and comes around by, into `out` in the frame `inv` is the inverse of:
 * away from the performer, to the side of their body the pole is on. That
 * is the way from the body's upright to where the pole passes it nearest,
 * by how far clear of the body the pole is there
 * (`SILK_PHYSICS.aroundClear`). A pole over the body or through it, or a
 * performer with no height, is on no side: the way is then out of the
 * silk's own face (`mirror` −1: the other). A unit vector, or shorter
 * between the two. `keep` is the share of it left to the performer, the rest
 * the face's: all of it standing, none traveling (`SILK_PHYSICS.travelSpeed`).
 * Returns how far the pole is on a side, 0 to 1, times `keep`.
 *
 * The nearest place is held toward the hoist's middle and that middle's own
 * height (`NEAR_HOLD`), so it stays put where the pole stands along the
 * upright and every place is as near.
 */
function silkAroundBy(
    m: Matrix,
    header: number,
    height: number,
    mirror: number,
    keep: number,
    inv: number[],
    out: number[],
): number {
    const q = TO_POLE;
    q[0] = q[1] = q[2] = 0;
    const face = (mirror < 0 ? -1 : 1) / (Math.hypot(m[8], m[9], m[10]) || 1);
    let on = 0;
    if (height > 0) {
        const l = Math.hypot(m[4], m[5], m[6]) || 1;
        // from the upright, level out to the hoist's middle
        const x = m[12] - (m[4] * header) / 2;
        const z = m[14] - (m[6] * header) / 2;
        // then along the pole and up the upright to where they are nearest
        const c = m[5] / l;
        const h = 1 + NEAR_HOLD;
        const along = (-h * (x * m[4] + z * m[6])) / l / (h * h - c * c);
        q[0] = x + (along * m[4]) / l;
        q[1] = along * c - (c * along) / h;
        q[2] = z + (along * m[6]) / l;
        // in the trunk's half widths
        const [across, deep] = SILK_BODY.trunk;
        const clear =
            Math.hypot(q[0] / across, q[1] / deep, q[2] / deep) / height;
        // a level pole over the head needs to be clearer of them
        const y = m[13] - (m[5] * header) / 2 + along * c;
        const over =
            ramp(SILK_PHYSICS.overhead, y / height) *
            (1 - ramp(SILK_PHYSICS.level, Math.abs(c)));
        const under = SILK_PHYSICS.aroundClear;
        const above = SILK_PHYSICS.aroundClearOver;
        on = (1 - over) * ramp(under, clear) + over * ramp(above, clear);
        on *= keep;
    }
    const toPole = on / (Math.hypot(q[0], q[1], q[2]) || 1);
    const own = (1 - on) * face;
    turnInto(
        inv,
        q[0] * toPole + m[8] * own,
        q[1] * toPole + m[9] * own,
        q[2] * toPole + m[10] * own,
        out,
        0,
    );
    // `inv` undoes the silk's scale too
    const scale = Math.hypot(inv[0], inv[1], inv[2]) || 1;
    for (let k = 0; k < 3; k++) out[k] /= scale;
    return on;
}

/** How firmly the pole's nearest place to the body is held to the hoist's middle: 0 is the nearest place itself. */
const NEAR_HOLD = 0.15;

/** How far in front of the performer's upright a turn is taken to carry the pole, m. */
const TURN_REACH = 0.3;

/**
 * How far a performer at `speed` m/s over the ground, and turning at `turn`
 * rad/s, is traveling: 1, or 0 for one who stands
 * (`SILK_PHYSICS.travelSpeed`). A turn carries the pole through the air as
 * a step does.
 */
export function silkTravel(speed: number, turn = 0): number {
    const carried = Math.max(speed, Math.abs(turn) * TURN_REACH);
    return carried > SILK_PHYSICS.travelSpeed ? 1 : 0;
}

/** The counts before a move, and after it, that a silk is taken to need to itself (`silkTravelCounts`). */
const MOVE_ROOM = [1, 1.5];

/**
 * How far a performer is traveling over each count of a show, 0 to 1, for
 * {@link silkTravelAt}, from how far they are by their ground speed and turn
 * alone (`travels`, count by count) and what their hands play (`moves`: a
 * hold ends where it starts, and is passed over).
 *
 * The silk has two ways to come around, a standing performer's and a
 * traveling one's, and they can go around opposite sides of the body: one
 * that changed over half way around would have to jump. So it changes only
 * while the hands hold still. Through a move, and the counts beside it in
 * which its silk comes away from one hang and into the next, it keeps one
 * way: the traveling one if the performer travels at any time in it. Moves
 * with no hold between them long enough count as one.
 */
export function silkTravelCounts(
    travels: readonly number[],
    moves: readonly { from: number; to: number }[],
): Float64Array {
    const K = travels.length;
    const out = Float64Array.from(travels);
    let first = 0;
    let end = -1;
    const close = () => {
        let most = 0;
        for (let k = first; k <= end; k++) most = Math.max(most, travels[k]);
        for (let k = first; k <= end; k++) out[k] = most;
    };
    for (const { from, to } of moves) {
        if (!(to > from)) continue;
        const a = Math.max(Math.floor(from - MOVE_ROOM[0]), 0);
        const b = Math.min(Math.ceil(to + MOVE_ROOM[1]) - 1, K - 1);
        if (a <= end) {
            end = Math.max(end, b);
            continue;
        }
        close();
        first = a;
        end = b;
    }
    close();
    return out;
}

/** The travel of {@link silkTravelCounts} at count clock `c`: each count's at its middle, eased from one to the next. */
export function silkTravelAt(travels: Float64Array, c: number): number {
    const K = travels.length;
    if (K === 0) return 0;
    const m = Math.min(Math.max(c - 0.5, 0), K - 1);
    const k = Math.floor(m);
    const next = Math.min(k + 1, K - 1);
    return travels[k] + ramp([0, 1], m - k) * (travels[next] - travels[k]);
}

/** 0 up to the first of `between`, 1 from the second, smooth from one to the other. */
function ramp([from, to]: readonly [number, number], x: number): number {
    const t = Math.min(Math.max((x - from) / (to - from), 0), 1);
    return t * t * (3 - 2 * t);
}

/** How far a pole turning at `rate` rad/s is in a fast spin, 0 to 1 (`SILK_PHYSICS.spinRate`). */
function spinGate(rate: number): number {
    const [from, to] = SILK_PHYSICS.spinRate;
    return Math.min(Math.max((rate - from) / (to - from), 0), 1);
}

const TURN = {
    was: [0, 1, 0],
    now: [0, 0, 0],
    sum: [0, 0, 0],
    rates: SILK_READ_SECONDS.map(() => 0),
};

/** The turning (a sine, summed over the reads) under which a pole counts as not turning at all. */
const TURN_FLOOR = 0.1;

/**
 * How the pole has been turning, from where its hoist's ends were at each
 * read (in the frame it is in now, the nearest first), into `out`, and the
 * turn between each read and the one after it into `TURN.rates` (rad/s):
 *
 * - `wag`: the turns between its reads go one way and then the other
 *   (`SILK_PHYSICS.wagSteady`).
 * - `spun`: it is in a fast spin (`SILK_PHYSICS.spinRate`) over its last
 *   read, or was over two reads running at some time the silk remembers.
 *   One quick move between two reads is no spin once it is over.
 *
 * A wagging pole is in no spin.
 */
function silkTurning(
    tops: readonly ArrayLike<number>[],
    bottoms: readonly ArrayLike<number>[],
    out: SilkDriveInput,
): void {
    const P = SILK_PHYSICS;
    const { was, now, sum, rates } = TURN;
    // the pole as it stands is the frame's own Y
    was[0] = was[2] = 0;
    was[1] = 1;
    sum[0] = sum[1] = sum[2] = 0;
    let sizes = 0;
    for (let j = 0; j < tops.length; j++) {
        let l = 0;
        for (let k = 0; k < 3; k++) {
            now[k] = tops[j][k] - bottoms[j][k];
            l += now[k] * now[k];
        }
        l = Math.sqrt(l) || 1;
        for (let k = 0; k < 3; k++) now[k] /= l;
        // the turn from that read to the one after it: was × now, back in time
        const x = was[1] * now[2] - was[2] * now[1];
        const y = was[2] * now[0] - was[0] * now[2];
        const z = was[0] * now[1] - was[1] * now[0];
        const size = Math.hypot(x, y, z);
        sum[0] += x;
        sum[1] += y;
        sum[2] += z;
        sizes += size;
        rates[j] =
            Math.atan2(
                size,
                was[0] * now[0] + was[1] * now[1] + was[2] * now[2],
            ) / P.readStep;
        for (let k = 0; k < 3; k++) was[k] = now[k];
    }
    // a pole that hardly turns is not wagging: about a degree a read is nothing
    const steady =
        (Math.hypot(sum[0], sum[1], sum[2]) + TURN_FLOOR) /
        (sizes + TURN_FLOOR);
    const s = Math.min(
        Math.max(
            (steady - P.wagSteady[0]) / (P.wagSteady[1] - P.wagSteady[0]),
            0,
        ),
        1,
    );
    out.wag = 1 - s * s * (3 - 2 * s);
    let spun = spinGate(rates[0]);
    for (let j = 0; j + 1 < rates.length; j++)
        spun = Math.max(spun, spinGate(Math.min(rates[j], rates[j + 1])));
    out.spun = (1 - out.wag) * spun;
}

/** How far a 2D figure's silk is fanned about its pole (`SILK_FIGURE`). */
export const SILK_FIGURE_FAN = SILK_FIGURE.fan;

/**
 * Lays a drive's silk out for a picture from above (a 2D figure): hanging,
 * a silk is a sheet on edge and shows as a line. Its hang becomes the level
 * way square to the pole, on the side away from the performer (under an
 * upright pole, which has none, the level way out along its fly), and its
 * strips are fanned about the pole, so under an upright pole too it shows
 * its face: a wedge of its colors. The shader then draws it as a symbol,
 * short and near its performer (`SILK_FIGURE`).
 */
export function silkSpread(d: SilkDriveInput, header: number): void {
    d.fan = SILK_FIGURE_FAN;
    const hang = (d.hang ??= [0, 0, 0]) as number[];
    const down = d.down;
    // the pole (0, 1, 0) × down
    hang[0] = down[2];
    hang[1] = 0;
    hang[2] = -down[0];
    let l = Math.hypot(hang[0], hang[2]);
    if (l < 0.05) {
        // the fly's own way, less its part toward the ground
        for (let k = 0; k < 3; k++)
            hang[k] = (k === 0 ? 1 : 0) - down[0] * down[k];
        l = Math.hypot(hang[0], hang[1], hang[2]) || 1;
    }
    // away from the body: from where the feet stand toward the hoist's middle
    const b = d.body;
    const away =
        b && b[3] > 0
            ? -(hang[0] * b[0] + hang[1] * (b[1] + header / 2) + hang[2] * b[2])
            : hang[0];
    const k = (away < 0 ? -1 : 1) / l;
    hang[0] *= k;
    hang[1] *= k;
    hang[2] *= k;
}

/** Whether every entry of `m` is a number. */
function finite(m: Matrix): boolean {
    for (let k = 0; k < 16; k++) if (!Number.isFinite(m[k])) return false;
    return true;
}

/** RGBA texels a silk takes in the drive texture: one for each read's top, one for its bottom, one for the hang, two for the body and one for the way around it. */
export const SILK_DRIVE_TEXELS = 2 * SILK_PHYSICS.reads + 4;
/** Floats a silk takes in the drive texture. */
export const SILK_DRIVE_FLOATS = SILK_DRIVE_TEXELS * 4;

/**
 * Writes a silk's drive and phases into `data` from float `o`, as the shader
 * reads them: the five reads' tops, then their bottoms, the nearest read
 * first, with the rest in the fourth float of each.
 *
 * | Texel | xyz      | w           |     | Texel | xyz         | w      |
 * | ----- | -------- | ----------- | --- | ----- | ----------- | ------ |
 * | 0     | tops[0]  | drift x     |     | 5     | bottoms[0]  | down x |
 * | 1     | tops[1]  | drift y     |     | 6     | bottoms[1]  | down y |
 * | 2     | tops[2]  | drift z     |     | 7     | bottoms[2]  | down z |
 * | 3     | tops[3]  | wave phase  |     | 8     | bottoms[3]  | height |
 * | 4     | tops[4]  | belly phase |     | 9     | bottoms[4]  | fan    |
 *
 * in texel 10 the hang (and how far the pole wags, `wag`), in texel 11 the
 * body (where the feet stand, and the height in the fourth float; all 0 for
 * none), in texel 12 the way across the body (and how far the pole is or
 * was in a fast spin, `spun`), and in texel 13 the way around the body
 * (`around`, x and z, then `travel`; its last float is 0). `mirror` (−1 for
 * a mirror image) is for a drive with no hang of its own: it is given the
 * one from its pole as it stands.
 */
export function writeSilkDrive(
    data: Float32Array,
    o: number,
    d: SilkDriveInput,
    wavePhase: number,
    bellyPhase: number,
    mirror = 1,
): void {
    const n = SILK_PHYSICS.reads;
    for (let j = 0; j < n; j++)
        for (let k = 0; k < 3; k++) {
            data[o + j * 4 + k] = d.tops[j][k];
            data[o + (n + j) * 4 + k] = d.bottoms[j][k];
        }
    const h = d.height ?? SILK_NO_GROUND;
    for (let k = 0; k < 3; k++) {
        data[o + k * 4 + 3] = d.drift[k];
        data[o + (n + k) * 4 + 3] = d.down[k];
    }
    data[o + 15] = wavePhase;
    data[o + 19] = bellyPhase;
    data[o + (n + 3) * 4 + 3] = Number.isFinite(h) ? h : SILK_NO_GROUND;
    data[o + (n + 4) * 4 + 3] = d.fan ?? 0;
    const hang =
        d.hang ??
        silkHang(d.down, (mirror < 0 ? -1 : 1) * SILK_PHYSICS.faceBias, S.hang);
    for (let k = 0; k < 3; k++) data[o + 2 * n * 4 + k] = hang[k];
    data[o + 2 * n * 4 + 3] = d.wag ?? 0;
    for (let k = 0; k < 4; k++)
        data[o + (2 * n + 1) * 4 + k] = d.body?.[k] ?? 0;
    for (let k = 0; k < 3; k++)
        data[o + (2 * n + 2) * 4 + k] = d.side?.[k] ?? (k === 0 ? 1 : 0);
    data[o + (2 * n + 2) * 4 + 3] = d.spun ?? 0;
    const at = o + (2 * n + 3) * 4;
    data[at] = d.around?.[0] ?? 0;
    data[at + 1] = d.around?.[1] ?? (mirror < 0 ? -1 : 1);
    data[at + 2] = d.travel ?? 0;
    data[at + 3] = 0;
}

/** The drive and phases {@link writeSilkDrive} wrote at float `o` of `data`. */
export function readSilkDrive(
    data: ArrayLike<number>,
    o: number,
): { drive: SilkDriveInput; wavePhase: number; bellyPhase: number } {
    const n = SILK_PHYSICS.reads;
    const v = (t: number) => [
        data[o + t * 4],
        data[o + t * 4 + 1],
        data[o + t * 4 + 2],
    ];
    const w = (t: number) => data[o + t * 4 + 3];
    return {
        drive: {
            tops: Array.from({ length: n }, (_, j) => v(j)),
            bottoms: Array.from({ length: n }, (_, j) => v(n + j)),
            down: [w(n), w(n + 1), w(n + 2)],
            drift: [w(0), w(1), w(2)],
            height: w(n + 3),
            hang: v(2 * n),
            body: [...v(2 * n + 1), w(2 * n + 1)],
            fan: w(n + 4),
            side: v(2 * n + 2),
            wag: w(2 * n),
            spun: w(2 * n + 2),
            around: v(2 * n + 3).slice(0, 2),
            travel: v(2 * n + 3)[2],
        },
        wavePhase: w(3),
        bellyPhase: w(4),
    };
}

/** The shader's copy of {@link readSilkDrive}: `silkDriveAt(tex, silk, phases)`. */
export const silkDriveShader = (perRow: number) => /* glsl */ `
SilkDrive silkDriveAt(highp sampler2D tex, int silk, out vec2 phases) {
  const int READS = ${SILK_PHYSICS.reads};
  ivec2 at = ivec2((silk % ${perRow}) * ${SILK_DRIVE_TEXELS}, silk / ${perRow});
  SilkDrive d;
  float top[READS];
  float bottom[READS];
  for (int j = 0; j < READS; j++) {
    vec4 a = texelFetch(tex, at + ivec2(j, 0), 0);
    vec4 b = texelFetch(tex, at + ivec2(READS + j, 0), 0);
    d.top[j] = a.xyz;
    d.bottom[j] = b.xyz;
    top[j] = a.w;
    bottom[j] = b.w;
  }
  d.drift = vec3(top[0], top[1], top[2]);
  d.down = vec3(bottom[0], bottom[1], bottom[2]);
  d.height = bottom[3];
  d.fan = bottom[4];
  vec4 hang = texelFetch(tex, at + ivec2(2 * READS, 0), 0);
  d.hang = hang.xyz;
  d.wag = hang.w;
  d.body = texelFetch(tex, at + ivec2(2 * READS + 1, 0), 0);
  vec4 side = texelFetch(tex, at + ivec2(2 * READS + 2, 0), 0);
  d.side = side.xyz;
  d.spun = side.w;
  vec4 way = texelFetch(tex, at + ivec2(2 * READS + 3, 0), 0);
  d.around = way.xy;
  d.travel = way.z;
  phases = vec2(top[3], top[4]);
  return d;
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
