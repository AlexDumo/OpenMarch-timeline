/**
 * Frames (R-21, spec Appendix N; ADR 0016 amendment of 2026-12-13): saved motion that a walk
 * rides. A frame `{at, to, turn, scale?, axis?}` on a route says the form the walk belongs to
 * turns, drifts and stretches over the move:
 *
 *     push(p, x) = at + (to − at)·p
 *                + R(turn·p) · R(axis) · diag(1 + (kx − 1)·p, 1 + (ky − 1)·p) · R(−axis) · (x − at)
 *     pull(y)    = the inverse of push(1, ·)
 *
 * A walk from `A` to `B` in a frame is `push(p, walk(A, pull(B), p))`: the walk is worked out in
 * the form as it stands at the move's start, to where the end spot sits in it, and then carried
 * along. `push(0, ·)` changes nothing, so the walk starts at `A`; `push(1, pull(B))` is `B`, so it
 * ends on its spot. The resolver returns both ends exactly (8.10), so a frame shapes only the
 * middle of a walk and never moves a spot.
 *
 * Every 0 < p < 1 keeps `1 + (k − 1)·p` between 1 and `k`, which validation holds in
 * [1/64, 64], so `push(p, ·)` is always invertible.
 */
import type { RouteFrame, XY } from "./types";

/** A frame ready to walk in: `push` and `pull` with its constant parts worked out once. */
export interface FrameMotion {
    readonly frame: RouteFrame;
    /** Where the point `x` of the start pose is at progress `p`; `x` itself for `p <= 0` */
    push(p: number, x: XY): XY;
    /** The point of the start pose that `push(1, ·)` carries to `y` */
    pull(y: XY): XY;
}

/** The stretch factors `[kx, ky]` of a frame; `[1, 1]` without `scale`. */
export const frameScale = (frame: RouteFrame): XY => frame.scale ?? [1, 1];

/** Whether the frame stretches at all. */
export const frameStretches = (frame: RouteFrame): boolean => {
    const [kx, ky] = frameScale(frame);
    return kx !== 1 || ky !== 1;
};

/** `push` and `pull` for `frame` (R-21). */
export function frameMotion(frame: RouteFrame): FrameMotion {
    const [ax, ay] = frame.at;
    const [tx, ty] = frame.to;
    const dx = tx - ax;
    const dy = ty - ay;
    const { turn } = frame;
    const [kx, ky] = frameScale(frame);
    const scaled = kx !== 1 || ky !== 1;
    const uniform = kx === ky;
    const axis = frame.axis ?? 0;
    const ca = Math.cos(axis);
    const sa = Math.sin(axis);
    const cEnd = Math.cos(turn);
    const sEnd = Math.sin(turn);

    /** `R(axis) · diag(fx, fy) · R(−axis) · v` */
    const stretch = (fx: number, fy: number, vx: number, vy: number): XY => {
        if (uniform) return [vx * fx, vy * fx];
        const u = (ca * vx + sa * vy) * fx;
        const w = (-sa * vx + ca * vy) * fy;
        return [ca * u - sa * w, sa * u + ca * w];
    };

    return {
        frame,
        push(p, x) {
            if (p <= 0) return x;
            let vx = x[0] - ax;
            let vy = x[1] - ay;
            if (scaled)
                [vx, vy] = stretch(1 + (kx - 1) * p, 1 + (ky - 1) * p, vx, vy);
            const c = Math.cos(turn * p);
            const s = Math.sin(turn * p);
            return [
                ax + dx * p + c * vx - s * vy,
                ay + dy * p + s * vx + c * vy,
            ];
        },
        pull(y) {
            const ex = y[0] - tx;
            const ey = y[1] - ty;
            // R(−turn)
            let vx = cEnd * ex + sEnd * ey;
            let vy = -sEnd * ex + cEnd * ey;
            if (scaled) [vx, vy] = stretch(1 / kx, 1 / ky, vx, vy);
            return [ax + vx, ay + vy];
        },
    };
}

/** An angle wrapped into (−π, π]. */
function wrapAngle(a: number): number {
    const w = a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
    return w <= -Math.PI ? w + 2 * Math.PI : w;
}

/**
 * R-21: a frame cut at share `s` of its move (0 < s < 1) into the frames of the two parts. With
 * `c = at + (to − at)·s` and `k₁ = 1 + (k − 1)·s` per axis:
 *
 * - first part: `(at, c, turn·s, k₁, axis)`
 * - second part: `(c, to, turn·(1 − s), k / k₁, axis + turn·s)`
 *
 * The first part's `push(u, ·)` is the whole frame's `push(s·u, ·)`, and the second part's is the
 * whole frame's `push(s + (1 − s)·u, ·)` after `push(s, ·)`'s inverse, so a walk that is a line
 * inside the frame (a rider, or any direct walk) plays the same in the two parts as in the whole:
 * the first part ends where the whole is at `s`, and each part's walk is again a line in its
 * frame. Both parts stay valid (|turn| shrinks, each k stays between 1 and the whole's k).
 */
export function splitFrame(
    frame: RouteFrame,
    s: number,
): [RouteFrame, RouteFrame] {
    if (!(s > 0 && s < 1))
        throw new RangeError(`splitFrame needs 0 < s < 1, got ${s}`);
    const { at, to, turn } = frame;
    const c: XY = [at[0] + (to[0] - at[0]) * s, at[1] + (to[1] - at[1]) * s];
    const [kx, ky] = frameScale(frame);
    const k1: XY = [1 + (kx - 1) * s, 1 + (ky - 1) * s];
    const needAxis = frame.axis !== undefined || kx !== ky;
    const axis = frame.axis ?? 0;
    const first: RouteFrame = {
        at: [at[0], at[1]],
        to: c,
        turn: turn * s,
        ...(frame.scale ? { scale: k1 } : {}),
        ...(needAxis ? { axis } : {}),
    };
    const second: RouteFrame = {
        at: [c[0], c[1]],
        to: [to[0], to[1]],
        turn: turn * (1 - s),
        ...(frame.scale ? { scale: [kx / k1[0], ky / k1[1]] as XY } : {}),
        ...(needAxis ? { axis: wrapAngle(axis + turn * s) } : {}),
    };
    return [first, second];
}

/**
 * The circle a point of the start pose rides when the frame only turns about a pivot that stays
 * put (`at` equals `to`, no stretch): its center, radius and starting angle. null for any other
 * frame, or for the pivot itself (radius 0). Exports draw such a rider as true arcs (R-20).
 */
export function frameCircle(
    frame: RouteFrame,
    x: XY,
    minRadius: number,
): { center: XY; radius: number; startAngle: number } | null {
    if (frame.at[0] !== frame.to[0] || frame.at[1] !== frame.to[1]) return null;
    if (frameStretches(frame)) return null;
    const center = frame.at;
    const radius = Math.hypot(x[0] - center[0], x[1] - center[1]);
    if (!(radius >= minRadius)) return null;
    return {
        center,
        radius,
        startAngle: Math.atan2(x[1] - center[1], x[0] - center[0]),
    };
}
