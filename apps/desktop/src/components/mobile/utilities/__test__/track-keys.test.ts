// @vitest-environment node
import { describe, expect, it } from "vitest";
import { checkTrack, linearAt } from "@openmarch/schema";
import { linearKeys, stepKeys } from "../track-keys";

/** Plays keys back as a reader does, for value 0 */
const play = (
    keys: ReturnType<typeof linearKeys>,
    tick: number,
    fallback: number,
) =>
    linearAt(
        keys.map((k) => ({ ...k, v: k.value[0]! })),
        tick,
        (k) => k.v,
        fallback,
    );

/** Every tick from 0 to `beats` beats, the worst gap between the keys and `at` */
const worstGap = (
    at: (beat: number) => number,
    keys: ReturnType<typeof linearKeys>,
    beats: number,
    fallback: number,
) => {
    let worst = 0;
    for (let t = 0; t <= beats * 480; t++)
        worst = Math.max(
            worst,
            Math.abs(play(keys, t, fallback) - at(t / 480)),
        );
    return worst;
};

describe("linearKeys", () => {
    it("writes nothing for a value that stays at its default", () => {
        expect(linearKeys(() => [0], 10, [0])).toEqual([]);
    });

    it("writes a tick-0 key for a value that starts elsewhere", () => {
        expect(linearKeys(() => [90], 10, [0])).toEqual([
            { tick: 0, easeTicks: 0, value: [90] },
        ]);
    });

    it("always writes a tick-0 key for a type with no default", () => {
        expect(linearKeys(() => [2, 3], 5, undefined)).toEqual([
            { tick: 0, easeTicks: 0, value: [2, 3] },
        ]);
    });

    it("writes one key per turn, its ease the turn's length", () => {
        // Turns from 0 to 180 over beats 4 to 7, then snaps to 270 on beat 10
        const at = (b: number) =>
            b < 4 ? 0 : b < 7 ? (180 * (b - 4)) / 3 : b < 10 ? 180 : 270;
        const keys = linearKeys((b) => [at(b)], 12, [0]);
        expect(keys).toEqual([
            { tick: 7 * 480, easeTicks: 3 * 480, value: [180] },
            { tick: 10 * 480, easeTicks: 0, value: [270] },
        ]);
        expect(checkTrack(keys)).toEqual([]);
        expect(worstGap(at, keys, 12, 0)).toBeLessThan(1e-9);
    });

    it("splits a turn whose speed changes, and keeps eases from overlapping", () => {
        // A turn cut by the next: 0 to 90 over beats 2-6, cut at 4 (45°) and turned to -30 by 8
        const at = (b: number) =>
            b < 2
                ? 0
                : b < 4
                  ? 22.5 * (b - 2)
                  : b < 8
                    ? 45 - 18.75 * (b - 4)
                    : -30;
        const keys = linearKeys((b) => [at(b)], 10, [0]);
        expect(keys.map((k) => k.tick)).toEqual([4 * 480, 8 * 480]);
        expect(checkTrack(keys)).toEqual([]);
        expect(worstGap(at, keys, 10, 0)).toBeLessThan(1e-9);
    });

    it("lands a turn a tick early when another snaps on its landing beat", () => {
        const at = (b: number) => (b < 2 ? 0 : b < 4 ? 45 * (b - 2) : 0);
        const keys = linearKeys((b) => [at(b)], 6, [0]);
        expect(checkTrack(keys)).toEqual([]);
        expect(keys.map((k) => k.tick)).toEqual([4 * 480 - 1, 4 * 480]);
        expect(worstGap(at, keys, 6, 0)).toBeLessThan(0.2);
    });

    it("reads a value that isn't straight within a beat in smaller pieces", () => {
        const at = (b: number) =>
            b < 1 ? 1 : b < 3 ? Math.sqrt(b) : Math.sqrt(3);
        const keys = linearKeys((b) => [at(b)], 4, undefined);
        expect(checkTrack(keys)).toEqual([]);
        expect(worstGap(at, keys, 4, 1)).toBeLessThan(1e-3);
    });
});

describe("stepKeys", () => {
    it("writes a key on each beat the value changes, none while it stays at the default", () => {
        expect(stepKeys(() => true, 10, true)).toEqual([]);
        expect(stepKeys((b) => !(b >= 3 && b < 7), 10, true)).toEqual([
            { tick: 3 * 480, easeTicks: 0, value: false },
            { tick: 7 * 480, easeTicks: 0, value: true },
        ]);
    });
});
