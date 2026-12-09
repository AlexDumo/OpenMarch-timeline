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

    it("puts the wait before a show-start hold before the show: the first tap is count 1", () => {
        // Play at the show start as a hold; 3 s of applause; then taps at ♩120
        const taps = [0, ...Array.from({ length: 8 }, (_, i) => 3 + i * 0.5)];
        const result = planTapAlong(
            show(),
            {
                ...take(taps, true, new Set([0])),
                firstExact: true,
                playHeld: true,
            },
            { follow: "loose" },
        );
        if (!result.ok) throw new Error(result.reason);
        const p = result.plan;
        expect(p.from).toBe(1);
        expect(p.audioOffset).toBeCloseTo(-3, 6);
        expect(p.holds.has(1)).toBe(false);
        for (let b = 1; b < 8; b++) expect(p.durations[b]).toBeCloseTo(0.5, 2);
    });

    it("doesn't move the music for a first tap just after a show-start Play (no ratchet)", () => {
        // the start is already on the downbeat; the first tap comes 0.15 s late
        const taps = [
            0,
            ...Array.from({ length: 8 }, (_, i) => 0.15 + i * 0.5),
        ];
        const result = planTapAlong(
            show(),
            {
                ...take(taps, true, new Set([0])),
                firstExact: true,
                playHeld: true,
            },
            { follow: "loose" },
        );
        if (!result.ok) throw new Error(result.reason);
        expect(result.plan.audioOffset ?? 0).toBeCloseTo(0, 6);
        expect(result.plan.holds.has(1)).toBe(false);
    });

    describe("a late first tap after a show-start hold (you can't hear the first beat coming)", () => {
        const intro = (gap: number, wait: number, late: number) => {
            const taps = [
                0,
                wait + late,
                ...Array.from({ length: 10 }, (_, i) => wait + (i + 1) * gap),
            ];
            const s = show({
                durations: [0, ...Array.from({ length: 64 }, () => gap)],
            });
            const result = planTapAlong(
                s,
                {
                    ...take(taps, true, new Set([0])),
                    firstExact: true,
                    playHeld: true,
                },
                { follow: "loose" },
            );
            if (!result.ok) throw new Error(result.reason);
            return result.plan;
        };
        for (const bpm of [100, 120, 144, 160, 180, 200])
            for (const late of [0.1, 0.2, 0.3, 0.36, 0.4, 0.45]) {
                const gap = 60 / bpm;
                // a first tap on (or past) beat 2 isn't a late count 1
                if (late >= 0.9 * gap) continue;
                it(`♩${bpm}, ${late} s late: a lined-up start stays put`, () => {
                    const p = intro(gap, 0, late);
                    expect(p.audioOffset ?? 0).toBeCloseTo(0, 2);
                    expect(p.durations[1]).toBeCloseTo(gap, 2);
                    expect(p.fit.fixes).toEqual([]);
                });
                it(`♩${bpm}, ${late} s late: after 3 s of applause count 1 is the downbeat`, () => {
                    const p = intro(gap, 3, late);
                    expect(p.audioOffset).toBeCloseTo(-3, 2);
                    expect(p.durations[1]).toBeCloseTo(gap, 2);
                    expect(p.fit.fixes).toEqual([]);
                });
            }
    });

    const introTake = (taps: number[], holds: number[] = [0]) => ({
        ...take(taps, true, new Set(holds)),
        firstExact: true,
        playHeld: true,
    });

    it("says how far the first tap was moved, and undoes it", () => {
        const taps = [
            0,
            3.2,
            ...Array.from({ length: 8 }, (_, i) => 3.5 + i * 0.5),
        ];
        const moved = planTapAlong(show(), introTake(taps), {
            follow: "loose",
        });
        if (!moved.ok) throw new Error(moved.reason);
        expect(moved.plan.firstTapMoved).toBeCloseTo(0.2, 2);
        expect(moved.plan.audioOffset).toBeCloseTo(-3, 2);
        const undone = planTapAlong(show(), introTake(taps), {
            follow: "loose",
            keepAsTapped: new Set([0]),
        });
        if (!undone.ok) throw new Error(undone.reason);
        expect(undone.plan.firstTapMoved).toBeNull();
        expect(undone.plan.audioOffset).toBeCloseTo(-3.2, 2);
    });

    it("a lined-up start taken again 0.4 s late stays put", () => {
        const taps = [
            0,
            0.4,
            ...Array.from({ length: 8 }, (_, i) => 0.5 + i * 0.5),
        ];
        const result = planTapAlong(show(), introTake(taps), {
            follow: "loose",
        });
        if (!result.ok) throw new Error(result.reason);
        expect(result.plan.audioOffset ?? 0).toBeCloseTo(0, 2);
        expect(result.plan.durations[1]).toBeCloseTo(0.5, 2);
        expect(result.plan.fit.fixes).toEqual([]);
    });

    it("reads count 1 from the smallest take (Play and three taps)", () => {
        const result = planTapAlong(show(), introTake([0, 3.2, 3.5, 4]), {
            follow: "loose",
        });
        if (!result.ok) throw new Error(result.reason);
        expect(result.plan.audioOffset).toBeCloseTo(-3, 2);
        expect(result.plan.holds.size).toBe(0);
        expect(result.plan.durations[1]).toBeCloseTo(0.5, 2);
    });

    it("reads count 1 past a hold on count 2", () => {
        // the first tap 0.2 s late, count 2 held from 3.5 s to 5.5 s, then ♩120
        const taps = [0, 3.2, 3.5, 5.5, 6, 6.5, 7, 7.5];
        const result = planTapAlong(show(), introTake(taps, [0, 2]), {
            follow: "loose",
        });
        if (!result.ok) throw new Error(result.reason);
        expect(result.plan.audioOffset).toBeCloseTo(-3, 2);
        expect(result.plan.holds.has(2)).toBe(true);
        expect(result.plan.durations[1]).toBeCloseTo(0.5, 2);
        expect(result.plan.durations[2]).toBeCloseTo(2, 2);
    });

    it("leaves the first tap as tapped when count 2 was double-tapped", () => {
        const taps = [0, 3.2, 3.5, 3.56, 4, 4.5, 5, 5.5, 6];
        const result = planTapAlong(show(), introTake(taps), {
            follow: "loose",
        });
        if (!result.ok) throw new Error(result.reason);
        expect(result.plan.firstTapMoved).toBeNull();
        expect(result.plan.audioOffset).toBeCloseTo(-3.2, 2);
    });

    it("holds count 1 when H comes on the first tap after a show-start hold", () => {
        // Play (a hold), applause, the first chord at 3 s held until 5 s, then ♩120
        const taps = [0, 3, 5, 5.5, 6, 6.5, 7, 7.5];
        const result = planTapAlong(
            show(),
            {
                ...take(taps, true, new Set([0, 1])),
                firstExact: true,
                playHeld: true,
            },
            { follow: "loose" },
        );
        if (!result.ok) throw new Error(result.reason);
        expect(result.plan.audioOffset).toBeCloseTo(-3, 2);
        expect(result.plan.holds.has(1)).toBe(true);
        expect(result.plan.durations[1]).toBeCloseTo(2, 2);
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
