/**
 * TEST ONLY. The slot spots a stored destination shape used to give its transition (R-13
 * sampling), from before stored shapes were removed from the resolver (ADR 0012 §8.8). Shows
 * written with shapes now store these spots as individual points (D-16), so their expected
 * positions stay the same.
 *
 * - Open paths (line, freehand): slot `i` of `n` at `i / (n - 1)` of the length (0 for one slot).
 * - Closed paths (box, circle): slot `i` at `i / n` of the length.
 * - Block: `origin + (i % cols, floor(i / cols)) * spacing`.
 */
import type { XY } from "../types";

export type ShapeSpotsKind = "line" | "freehand" | "box" | "circle" | "block";

export type ShapeSpotsGeometry =
    | { kind: "line" | "freehand"; geometry: { points: XY[] } }
    | {
          kind: "box";
          geometry: { origin: XY; width: number; height: number };
      }
    | {
          kind: "circle";
          geometry: {
              center: XY;
              radius: number;
              /** Radians */
              start_angle: number;
              clockwise: boolean;
          };
      }
    | {
          kind: "block";
          geometry: { origin: XY; rows: number; cols: number; spacing: XY };
      };

const lerp = (a: XY, b: XY, t: number): XY =>
    t <= 0
        ? a
        : t >= 1
          ? b
          : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** The point at arc length `d` along a polyline, as R-13 read it. */
function along(pts: readonly XY[], d: number): XY {
    const cum = [0];
    for (let i = 1; i < pts.length; i++)
        cum.push(
            cum[i - 1]! +
                Math.hypot(
                    pts[i]![0] - pts[i - 1]![0],
                    pts[i]![1] - pts[i - 1]![1],
                ),
        );
    const L = cum[cum.length - 1]!;
    if (d <= 0) return pts[0]!;
    if (d >= L) return pts[pts.length - 1]!;
    let lo = 1;
    let hi = cum.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid]! >= d) hi = mid;
        else lo = mid + 1;
    }
    return lerp(
        pts[lo - 1]!,
        pts[lo]!,
        (d - cum[lo - 1]!) / (cum[lo]! - cum[lo - 1]!),
    );
}

const lengthOf = (pts: readonly XY[]): number => {
    let L = 0;
    for (let i = 1; i < pts.length; i++)
        L += Math.hypot(
            pts[i]![0] - pts[i - 1]![0],
            pts[i]![1] - pts[i - 1]![1],
        );
    return L;
};

/** The corners of a box, walked from its origin and closed. */
export const boxCorners = (g: {
    origin: XY;
    width: number;
    height: number;
}): XY[] => {
    const [x, y] = g.origin;
    return [
        [x, y],
        [x + g.width, y],
        [x + g.width, y + g.height],
        [x, y + g.height],
        [x, y],
    ];
};

/** The `n` slot spots shape `s` gave its transition (R-13). */
export function shapeSpots(s: ShapeSpotsGeometry, n: number): XY[] {
    if (s.kind === "block") {
        const g = s.geometry;
        return Array.from(
            { length: n },
            (_, i): XY => [
                g.origin[0] + (i % g.cols) * g.spacing[0],
                g.origin[1] + Math.floor(i / g.cols) * g.spacing[1],
            ],
        );
    }
    if (s.kind === "circle") {
        const g = s.geometry;
        const L = 2 * Math.PI * g.radius;
        const dir = g.clockwise ? -1 : 1;
        return Array.from({ length: n }, (_, i): XY => {
            const d = Math.max(0, Math.min(L, (i / n) * L));
            const a = g.start_angle + dir * (d / g.radius);
            return [
                g.center[0] + g.radius * Math.cos(a),
                g.center[1] + g.radius * Math.sin(a),
            ];
        });
    }
    const closed = s.kind === "box";
    const pts = closed ? boxCorners(s.geometry) : s.geometry.points;
    const L = lengthOf(pts);
    return Array.from({ length: n }, (_, i) =>
        along(pts, (closed ? i / n : n === 1 ? 0 : i / (n - 1)) * L),
    );
}

/** The spots of a straight line from `a` to `b` with `n` slots, ends included. */
export const lineSpots = (a: XY, b: XY, n: number): XY[] =>
    shapeSpots({ kind: "line", geometry: { points: [a, b] } }, n);
