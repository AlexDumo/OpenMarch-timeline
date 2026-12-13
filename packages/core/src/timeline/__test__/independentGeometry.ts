/**
 * Geometry for the property tests (spec 12.5), written independently of
 * `../geom.ts` and ported from the independent half of
 * `docs/timeline/ref/props.mjs`. Expected values in `properties.test.ts` come
 * from here, so a bug in the model's shared geometry can't hide in both the
 * subject and the expectation.
 *
 * Do not import anything from `../geom` (or `../oracle`) into this file. Where
 * the model uses a chord-form arc or a trail object, this file deliberately
 * uses the textbook centre-and-radius arc and plain point-to-segment distances.
 */
import type { TimelineSnapshot, XY } from "../types";

/** Euclidean distance. */
export const d2 = (a: XY, b: XY): number =>
    Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Distance from `p` to the segment `ab`. */
export function distToSeg(p: XY, a: XY, b: XY): number {
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const L2 = vx * vx + vy * vy;
    const f =
        L2 === 0
            ? 0
            : Math.max(
                  0,
                  Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2),
              );
    return d2(p, [a[0] + f * vx, a[1] + f * vy]);
}

/** Distance from `p` to a polyline. */
export function distToPoly(p: XY, pts: readonly XY[]): number {
    if (pts.length === 1) return d2(p, pts[0]!);
    let best = Infinity;
    for (let i = 1; i < pts.length; i++)
        best = Math.min(best, distToSeg(p, pts[i - 1]!, pts[i]!));
    return best;
}

/**
 * The textbook centre-and-radius construction of the minor arc from A to B
 * with signed bulge k, at angular fraction p. Independent of R-8's chord
 * formula, and only well-conditioned at moderate inputs (spec R-8, Appendix
 * C), so it is used only as a cross-check there.
 */
export function arcCentreForm(A: XY, B: XY, k: number, p: number): XY {
    const c = d2(A, B);
    if (Math.abs(k) < 1e-9 || c === 0)
        return [A[0] + (B[0] - A[0]) * p, A[1] + (B[1] - A[1]) * p];
    const s = k * c;
    const R = (c * c) / 4 + s * s;
    const radius = R / (2 * Math.abs(s));
    const M: XY = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    const n: XY = [-(B[1] - A[1]) / c, (B[0] - A[0]) / c];
    const off = s - Math.sign(s) * radius;
    const C: XY = [M[0] + off * n[0], M[1] + off * n[1]];
    const a0 = Math.atan2(A[1] - C[1], A[0] - C[0]);
    const phi = Math.atan2(c / 2, radius - Math.abs(s));
    const a = a0 + p * (-Math.sign(k) * 2 * phi);
    return [C[0] + radius * Math.cos(a), C[1] + radius * Math.sin(a)];
}

/**
 * β (spec 8.11): the largest distance from the field origin to any authored
 * point: homes, waypoints and individual destinations.
 */
export function betaOf(db: TimelineSnapshot): number {
    let b = 0;
    const see = (q: XY) => {
        b = Math.max(b, Math.hypot(q[0], q[1]));
    };
    db.marchers.forEach((m) => see(m.home));
    for (const t of Object.values(db.transitions)) {
        (t.params?.waypoints ?? []).forEach(see);
        (t.points ?? []).forEach(see);
    }
    return b;
}
