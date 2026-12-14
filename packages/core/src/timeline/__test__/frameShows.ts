/**
 * Random shows with frames (R-21) for the frame tests: `walkedPathShow`'s shows, every path style
 * the resolver walks, with frames on most routes and some own-lane routes turned into exact paths.
 * Deterministic per seed; `walkedPathShow`'s own draws are unchanged.
 */
import { MAX_FRAME_TURN } from "../validate";
import type { RouteFrame, TimelineSnapshot, XY } from "../types";
import { mulberry32, walkedPathShow } from "./walkedPathShows";

const d2 = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** A random frame near the show's field of `S` units, or null. */
export function randomFrame(R: () => number, S: number): RouteFrame | null {
    if (R() < 0.25) return null;
    const pt = (): XY => [
        Math.round(R() * S * 100) / 100,
        Math.round(R() * S * 100) / 100,
    ];
    const at = pt();
    const kind = R();
    const turn =
        kind < 0.3
            ? (Math.round(R() * 8 - 4) * Math.PI) / 2
            : (R() * 2 - 1) * MAX_FRAME_TURN;
    return {
        at,
        to: R() < 0.4 ? at : pt(),
        turn,
        ...(R() < 0.4
            ? { scale: [2 ** (R() * 4 - 2), 2 ** (R() * 4 - 2)] as XY }
            : {}),
        ...(R() < 0.3 ? { axis: (R() * 2 - 1) * Math.PI } : {}),
    };
}

/**
 * `walkedPathShow(seed, S)` with a random frame on most of its routes, and some routes walked only
 * by own lanes turned into exact paths (one arc each), so exact-path lanes ride frames too.
 */
export function framedShow(seed: number, S = 100): TimelineSnapshot {
    const show = walkedPathShow(seed, S);
    const R = mulberry32(seed * 31 + 7);
    const trails = new Set(
        Object.values(show.transitions).map((t) => t.route ?? null),
    );
    const lanes = Object.values(show.lanes ?? {});
    for (const [id, route] of Object.entries(show.routes ?? {})) {
        const frame = randomFrame(R, S);
        if (frame) route.geometry.frame = frame;
        const rid = Number(id);
        const own = lanes.filter((l) => l.route === rid);
        const { from, to } = route.geometry;
        if (
            R() < 0.3 &&
            !trails.has(rid) &&
            own.length > 0 &&
            own.every((l) => l.offset === null) &&
            d2(from, to) > 1e-3
        ) {
            const tid = own[0]!.transition;
            const t = show.transitions[tid]!;
            route.geometry = {
                v: 1,
                from,
                to,
                points: [],
                ...(frame ? { frame } : {}),
            };
            route.exact = {
                v: 1,
                from,
                shapes: [
                    {
                        kind: "arc",
                        to,
                        bend: (R() < 0.5 ? -1 : 1) * (0.05 + R() * 0.4),
                    },
                ],
                keys: [
                    { tick: 0, u: 0 },
                    {
                        tick: Math.max(1, Math.round((t.end - t.start) * 480)),
                        u: 1,
                    },
                ],
            };
        }
    }
    return show;
}

/** What the random framed shows cover: frames on each kind of walk. */
export function coverageOf(show: TimelineSnapshot) {
    const framed = (rid: number) => !!show.routes?.[rid]?.geometry.frame;
    const out = { own: 0, group: 0, exact: 0, trail: 0, along: 0 };
    for (const l of Object.values(show.lanes ?? {})) {
        if (!framed(l.route)) continue;
        if (show.routes![l.route]!.exact) out.exact++;
        else if (l.offset) out.group++;
        else out.own++;
    }
    for (const t of Object.values(show.transitions))
        if (
            t.style === "follow_the_leader" &&
            t.route != null &&
            framed(t.route)
        ) {
            out.trail++;
            if (t.params?.ends === "along") out.along++;
        }
    return out;
}
