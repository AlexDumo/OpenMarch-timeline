import { describe, expect, it } from "vitest";
import { planTapAlong, type TapAlongShow } from "../tapAlongPlan";
import { startsOf } from "../tempoMath";

/** 64 counts at ♩120 (half a second each), beat 0 the fixed zero-length one */
const show = (overrides: Partial<TapAlongShow> = {}): TapAlongShow => ({
    durations: [0, ...Array.from({ length: 64 }, () => 0.5)],
    storedCount: 65,
    holds: new Set(),
    changes: new Set([1]),
    audioOffset: 0,
    range: null,
    ...overrides,
});

const take = (
    taps: number[],
    fromShowStart = false,
    holdTaps = new Set<number>(),
) => ({
    taps,
    holdTaps,
    fromShowStart,
    lag: 0,
});

const plan = (s: TapAlongShow, taps: number[], fromShowStart = false) => {
    const result = planTapAlong(s, take(taps, fromShowStart), {
        follow: "loose",
    });
    if (!result.ok) throw new Error(result.reason);
    return result.plan;
};

describe("planTapAlong", () => {
    it("makes the first tap count 1 from the start of the show, moving the music", () => {
        const taps = Array.from({ length: 16 }, (_, i) => 1.3 + i * 0.5);
        const p = plan(show(), taps, true);
        expect(p.from).toBe(1);
        expect(p.to).toBe(17);
        expect(p.start.kind).toBe("count1");
        expect(p.audioOffset).toBeCloseTo(-1.3, 6);
        for (let b = 1; b < 16; b++) expect(p.durations[b]).toBeCloseTo(0.5, 2);
        // the counts after it were on the music 1.3 s earlier: they move with the take
        expect(p.end.kind).toBe("moves");
    });

    it("pins a mid-show take to its count and moves the counts after it", () => {
        const s = show();
        const starts = startsOf(s.durations);
        const taps = Array.from(
            { length: 8 },
            (_, i) => starts[17]! + 0.01 + i * 0.45,
        );
        const p = plan(s, taps);
        expect(p.from).toBe(17);
        expect(p.start.kind).toBe("pinned");
        expect(p.audioOffset).toBeUndefined();
        // nothing before the take changes
        for (let b = 1; b < 17; b++) expect(p.durations[b]).toBe(0.5);
        // the first count absorbs the 10 ms the first tap was off its count
        expect(p.durations[17]).toBeCloseTo(0.46, 2);
        for (let b = 18; b < 24; b++)
            expect(p.durations[b]).toBeCloseTo(0.45, 2);
        expect(p.end).toMatchObject({ kind: "moves", at: 25 });
        expect(p.changes.has(17)).toBe(true);
        expect(p.changes.has(25)).toBe(true);
    });

    it("keeps the counts after a selected take on the music when it ends on them", () => {
        const s = show({ range: { from: 17, to: 25 } });
        const starts = startsOf(s.durations);
        // nine taps on the counts as they are: the ninth only judges the join
        const taps = Array.from(
            { length: 9 },
            (_, i) => starts[17 + i]! + 0.005,
        );
        const p = plan(s, taps);
        expect(p.from).toBe(17);
        expect(p.to).toBe(25);
        expect(p.extraTaps).toBe(1);
        expect(p.end).toMatchObject({ kind: "stays", at: 25 });
        const after = startsOf(p.durations);
        expect(after[25]).toBeCloseTo(starts[25]!, 9);
        for (let b = 25; b < 65; b++) expect(p.durations[b]).toBe(0.5);
    });

    it("re-spaces the counts before a take whose first tap is off its count", () => {
        const s = show();
        const starts = startsOf(s.durations);
        const taps = Array.from(
            { length: 8 },
            (_, i) => starts[17]! + 0.2 + i * 0.5,
        );
        const p = plan(s, taps);
        expect(p.start).toMatchObject({ kind: "leadIn", from: 13, to: 17 });
        const after = startsOf(p.durations);
        expect(after[13]).toBeCloseTo(starts[13]!, 9);
        expect(after[17]).toBeCloseTo(taps[0]!, 2);
    });

    it("never adds or removes counts", () => {
        const s = show({ range: { from: 9, to: 17 } });
        const starts = startsOf(s.durations);
        const taps = Array.from({ length: 12 }, (_, i) => starts[9]! + i * 0.5);
        const p = plan(s, taps);
        expect(p.durations.length).toBe(s.durations.length);
        expect(p.to - p.from).toBe(8);
    });

    it("holds the count Play started on until the first tap", () => {
        const s = show();
        const starts = startsOf(s.durations);
        // Play at count 17 is a hold; the taps come 3 s later, at ♩120
        const taps = [
            starts[17]!,
            ...Array.from({ length: 8 }, (_, i) => starts[17]! + 3 + i * 0.5),
        ];
        const result = planTapAlong(s, take(taps, false, new Set([0])), {
            follow: "loose",
        });
        if (!result.ok) throw new Error(result.reason);
        const p = result.plan;
        expect(p.from).toBe(17);
        expect(p.start.kind).toBe("pinned");
        expect(p.holds.has(17)).toBe(true);
        expect(p.durations[17]).toBeCloseTo(3, 2);
        for (let b = 18; b < 25; b++)
            expect(p.durations[b]).toBeCloseTo(0.5, 2);
    });

    it("moves taps by the tap timing, but not Play's own moment", () => {
        const s = show();
        const starts = startsOf(s.durations);
        // Play at count 17; the taps land 50 ms late
        const taps = [
            starts[17]!,
            ...Array.from({ length: 7 }, (_, i) => starts[18 + i]! + 0.05),
        ];
        const result = planTapAlong(
            s,
            { ...take(taps), lag: 0.05, firstExact: true },
            { follow: "loose" },
        );
        if (!result.ok) throw new Error(result.reason);
        expect(result.plan.start.kind).toBe("pinned");
        for (let b = 17; b < 24; b++)
            expect(result.plan.durations[b]).toBeCloseTo(0.5, 6);
    });

    describe("Play as a hold (owner, 2026-12-10: at the show start too)", () => {
        const steady = (from: number, n = 8) =>
            Array.from({ length: n }, (_, i) => from + i * 0.5);
        const held = (
            taps: number[],
            holds = [0],
            more: { fromShowStart?: boolean; lag?: number } = {},
        ) => ({
            ...take(taps, more.fromShowStart ?? true, new Set(holds)),
            firstExact: true,
            lag: more.lag ?? 0.1,
        });
        const planOf = (s: TapAlongShow, t: ReturnType<typeof held>) => {
            const result = planTapAlong(s, t, { follow: "loose" });
            if (!result.ok) throw new Error(result.reason);
            return result.plan;
        };

        it("holds count 1 through the wait at the show start, and the music stays", () => {
            // 3 s of applause, then ♩120: a long count 1, heard in playback; the first tap is count 2
            const p = planOf(show({ audioOffset: 2 }), held([0, ...steady(3)]));
            expect(p.from).toBe(1);
            expect(p.audioOffset).toBeUndefined();
            expect(p.start).toEqual({ kind: "pinned" });
            expect(p.holds.has(1)).toBe(true);
            expect(p.durations[1]).toBeCloseTo(2.9, 2);
            for (let b = 2; b < 8; b++)
                expect(p.durations[b]).toBeCloseTo(0.5, 2);
        });

        it("holds count 1 from where it is when Play starts partway into it", () => {
            // the playhead half a count into count 1 (not the show start): Play at 0.25 s
            const p = planOf(
                show({ audioOffset: 2 }),
                held([0.25, ...steady(3)], [0], { fromShowStart: false }),
            );
            expect(p.from).toBe(1);
            expect(p.audioOffset).toBeUndefined();
            expect(p.start).toEqual({ kind: "pinned" });
            expect(p.durations[1]).toBeCloseTo(2.9, 2);
        });

        it("holds the count Play started in mid-show, partway into it", () => {
            // Play at 2.2 s, inside count 5 (2–2.5 s); 1 s of wait, then ♩120
            const p = planOf(
                show(),
                held([2.2, ...steady(3.3)], [0], { fromShowStart: false }),
            );
            expect(p.from).toBe(5);
            expect(p.start).toEqual({ kind: "pinned" });
            expect(p.holds.has(5)).toBe(true);
            expect(p.durations[5]).toBeCloseTo(1.2, 2);
            for (let b = 1; b < 5; b++) expect(p.durations[b]).toBe(0.5);
        });

        it("holds count 1 and count 2 when H comes on the first tap too", () => {
            // the first chord at 3 s held until 5 s, then ♩120
            const p = planOf(
                show({ audioOffset: 2 }),
                held([0, 3, ...steady(5, 6)], [0, 1], { lag: 0 }),
            );
            expect(p.audioOffset).toBeUndefined();
            expect(p.holds.has(1)).toBe(true);
            expect(p.holds.has(2)).toBe(true);
            expect(p.durations[1]).toBeCloseTo(3, 2);
            expect(p.durations[2]).toBeCloseTo(2, 2);
        });

        it("holds the first selected count when the selection starts at count 1", () => {
            const p = planOf(
                show({ audioOffset: 2, range: { from: 1, to: 9 } }),
                held([0, ...steady(3)]),
            );
            expect(p.from).toBe(1);
            expect(p.audioOffset).toBeUndefined();
            expect(p.holds.has(1)).toBe(true);
            expect(p.durations[1]).toBeCloseTo(2.9, 2);
        });

        it("makes Play a count when the first tap lands on it: nothing to hold", () => {
            // tapped 0.1 s after Play by someone 0.2 s late: that tap is Play's own count
            const p = planOf(
                show({ audioOffset: 2 }),
                held([0, 0.1, ...steady(0.7)], [0], { lag: 0.2 }),
            );
            expect(p.audioOffset ?? 2).toBeCloseTo(2, 6);
            expect(p.holds.size).toBe(0);
            expect(p.fit.fixes).toMatchObject([{ tap: 1, kind: "dropped" }]);
            for (let b = 1; b < 7; b++)
                expect(p.durations[b]).toBeCloseTo(0.5, 2);
        });
    });

    it("keeps H pressed right after Play (A count) as a held count 1, the music staying", () => {
        const taps = [0, 2, 2.5, 3, 3.5, 4];
        const result = planTapAlong(
            show(),
            { ...take(taps, true, new Set([0])), firstExact: true },
            { follow: "loose" },
        );
        if (!result.ok) throw new Error(result.reason);
        expect(result.plan.audioOffset ?? 0).toBeCloseTo(0, 6);
        expect(result.plan.holds.has(1)).toBe(true);
        expect(result.plan.durations[1]).toBeCloseTo(2, 2);
    });

    it("refuses fewer than three taps", () => {
        const result = planTapAlong(show(), take([1, 1.5]), {
            follow: "loose",
        });
        expect(result).toEqual({ ok: false, reason: "tooFew" });
    });
});
