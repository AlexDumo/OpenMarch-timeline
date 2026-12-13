/**
 * R-21 parity: a show with no `frame` on any route never reaches the frame code. `frame.ts` is
 * replaced by spies for this file, every existing kind of show (the golden vectors, the notify
 * show, the random walked-path shows with routes, lanes, trails and Adjust) is resolved, walked
 * and converted to exact paths, and nothing in `frame.ts` is called. A show with a frame calls it,
 * so the spies do see the frame code when it runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOracle } from "../oracle";
import { createCachedResolver } from "../resolver";
import { createWalkedPaths } from "../walkedPath";
import { exactPathsOf } from "../exactPathConvert";
import type { TimelineSnapshot } from "../types";
import { GOLDEN } from "./fixtures";
import { beatsOf, clone, richShow } from "./resolverHarness";
import { walkedPathShow } from "./walkedPathShows";

const calls = { motion: 0, push: 0, pull: 0, split: 0, circle: 0 };

vi.mock("../frame", async (importOriginal) => {
    const real = await importOriginal<typeof import("../frame")>();
    return {
        ...real,
        frameMotion: (f: Parameters<typeof real.frameMotion>[0]) => {
            calls.motion++;
            const m = real.frameMotion(f);
            return {
                frame: m.frame,
                push: (p: number, x: readonly [number, number]) => {
                    calls.push++;
                    return m.push(p, x);
                },
                pull: (y: readonly [number, number]) => {
                    calls.pull++;
                    return m.pull(y);
                },
            };
        },
        splitFrame: (...a: Parameters<typeof real.splitFrame>) => {
            calls.split++;
            return real.splitFrame(...a);
        },
        frameCircle: (...a: Parameters<typeof real.frameCircle>) => {
            calls.circle++;
            return real.frameCircle(...a);
        },
    };
});

/** Resolves, walks and converts `show` the way playback and exports do. */
function exercise(show: TimelineSnapshot): boolean {
    let resolver;
    try {
        resolver = createCachedResolver(clone(show));
        resolver.warmAll();
    } catch {
        return false; // a show the resolver itself rejects
    }
    const oracle = createOracle(clone(show));
    for (const b of beatsOf(show))
        for (const m of resolver.marcherIds()) {
            resolver.positionAt(m, b);
            oracle.positionAt(m, b);
        }
    for (const t of Object.values(show.transitions))
        if (t.style === "follow_the_leader") resolver.ftlEntry(t.id);
    const walked = createWalkedPaths(show, resolver);
    for (const m of resolver.marcherIds()) walked.path(m, -10, 200);
    exactPathsOf(show, resolver);
    return true;
}

describe("shows with no frame never reach frame.ts (R-21 parity)", () => {
    beforeEach(() => {
        for (const k of Object.keys(calls) as (keyof typeof calls)[])
            calls[k] = 0;
    });

    it("the golden vectors, the notify show and 80 random shows with routes", () => {
        let shows = 0;
        for (const g of GOLDEN) if (exercise(g.db())) shows++;
        if (exercise(richShow())) shows++;
        let routes = 0;
        for (let seed = 1; seed <= 80; seed++) {
            const show = walkedPathShow(seed, 100);
            if (!exercise(show)) continue;
            shows++;
            routes += Object.keys(show.routes ?? {}).length;
        }
        expect(shows).toBeGreaterThan(60);
        expect(routes).toBeGreaterThan(80);
        expect(calls).toEqual({
            motion: 0,
            push: 0,
            pull: 0,
            split: 0,
            circle: 0,
        });
    });

    it("a show with a frame does call it (the spies work)", () => {
        const show = walkedPathShow(3, 100);
        const routes = Object.values(show.routes ?? {});
        expect(routes.length).toBeGreaterThan(0);
        for (const r of routes)
            r.geometry.frame = { at: [50, 50], to: [50, 50], turn: 1 };
        expect(exercise(show)).toBe(true);
        expect(calls.motion).toBeGreaterThan(0);
        expect(calls.push).toBeGreaterThan(0);
        expect(calls.pull).toBeGreaterThan(0);
    });
});
