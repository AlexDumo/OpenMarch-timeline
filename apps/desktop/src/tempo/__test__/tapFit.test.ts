import { describe, expect, it } from "vitest";
import { fitTaps, type FollowTaps, type TapFit, type TapTake } from "../tapFit";
import { MIN_COUNT_SECONDS } from "../tempoMath";
import { laneTempos, stretchesOf, type StretchShape } from "../tempoShape";

// ---- a deterministic synthetic tapper (after the tap tempo council's sim.ts) ------------------

function rng(seed: number) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const gauss = (mu = 0, sd = 1) => {
        const u = Math.max(1e-12, next());
        return (
            mu +
            sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next())
        );
    };
    return { next, gauss };
}

interface Truth {
    /** Seconds per count */
    durations: number[];
    holds: Set<number>;
    /** Tempo points a designer would draw, holds excluded */
    points: number;
}

const steady = (n: number, bpm: number) => Array<number>(n).fill(60 / bpm);
const ramp = (n: number, a: number, b: number) =>
    Array.from({ length: n }, (_, i) => 60 / (a + ((b - a) * i) / (n - 1)));

const SCENARIOS = {
    steady: { durations: steady(64, 120), holds: new Set(), points: 1 },
    ritFermata: {
        durations: [
            ...steady(32, 132),
            ...ramp(8, 132, 96),
            3.5,
            ...steady(32, 132),
        ],
        holds: new Set([40]),
        points: 3,
    },
    applause: {
        durations: [...steady(32, 144), 6.0, ...steady(32, 100)],
        holds: new Set([32]),
        points: 2,
    },
    jump: {
        durations: [...steady(32, 120), ...steady(32, 160)],
        holds: new Set(),
        points: 2,
    },
    accel: {
        durations: [...steady(16, 112), ...ramp(48, 112, 126)],
        holds: new Set(),
        points: 2,
    },
    rampThenJump: {
        durations: [
            ...steady(16, 100),
            ...ramp(16, 100, 120),
            ...steady(24, 150),
        ],
        holds: new Set(),
        points: 3,
    },
} satisfies Record<string, Truth>;

const START = 2;
const onsetsOf = (durations: readonly number[]) => {
    const out = [START];
    for (const d of durations) out.push(out[out.length - 1]! + d);
    return out;
};

interface Tapper {
    sigma: number;
    alpha: number;
    beta: number;
    familiarity: number;
    offset: number;
}
const CAREFUL: Tapper = {
    sigma: 0.015,
    alpha: 0.5,
    beta: 0.4,
    familiarity: 0.7,
    offset: 0.01,
};
const CASUAL: Tapper = {
    sigma: 0.035,
    alpha: 0.4,
    beta: 0.3,
    familiarity: 0.4,
    offset: 0.02,
};

interface Tapped extends TapTake {
    taps: number[];
    holdTaps: Set<number>;
    /** The true count of each tap, -1 for a double */
    countOf: number[];
}

/**
 * A phase- and period-correcting tapper who half knows the recording. The first tap after a hold
 * is a reaction, late. Missed taps and doubles never fall next to a hold or at the ends.
 */
function tap(
    truth: Truth,
    t: Tapper,
    seed: number,
    opt: { missed?: number; doubles?: number; holdKey?: boolean } = {},
): Tapped {
    const r = rng(seed);
    const on = onsetsOf(truth.durations);
    let P = on[1]! - on[0]!;
    const taps: number[] = [];
    const countOf: number[] = [];
    let prevTap = NaN;
    for (let k = 0; k < truth.durations.length; k++) {
        let human: number;
        const afterHold = truth.holds.has(k - 1);
        if (k === 0) human = on[0]! + r.gauss(0, t.sigma);
        else if (afterHold) human = on[k]! + r.gauss(0.07, 0.04);
        else {
            const predicted = prevTap + P - t.alpha * (prevTap - on[k - 1]!);
            human =
                (1 - t.familiarity) * predicted +
                t.familiarity * on[k]! +
                r.gauss(0, t.sigma);
            P += t.beta * (on[k]! - on[k - 1]! - P);
        }
        taps.push(human + t.offset);
        countOf.push(k);
        prevTap = human;
    }
    const avoid = (i: number) =>
        i < 3 ||
        i > taps.length - 4 ||
        [...truth.holds].some((h) => Math.abs(countOf[i]! - h) <= 3);
    for (let m = 0; m < (opt.missed ?? 0); m++) {
        let i: number;
        do i = 2 + Math.floor(r.next() * (taps.length - 4));
        while (avoid(i));
        taps.splice(i, 1);
        countOf.splice(i, 1);
    }
    for (let d = 0; d < (opt.doubles ?? 0); d++) {
        let i: number;
        do i = 2 + Math.floor(r.next() * (taps.length - 4));
        while (avoid(i));
        taps.splice(i + 1, 0, taps[i]! + r.gauss(0.07, 0.02));
        countOf.splice(i + 1, 0, -1);
    }
    const holdTaps = new Set<number>();
    if (opt.holdKey)
        countOf.forEach((c, i) => truth.holds.has(c) && holdTaps.add(i));
    return { taps, holdTaps, countOf };
}

// ---- reading the fit back the way the lane does ----------------------------------------------

/** The shapes the lane reads from the fit: counts as spec beats 1.., quarter-note counts */
function laneShapes(fit: TapFit): StretchShape[] {
    const lengths = [0, ...fit.durations];
    const units = lengths.map(() => 2);
    const holds = new Set([...fit.holds].map((c) => c + 1));
    const bpms = laneTempos(lengths, units, holds, lengths.length);
    const changes = new Set([...fit.changes].map((c) => c + 1));
    return stretchesOf(bpms, changes, bpms.length).map((s) => s.shape);
}

/** Average distance (s) from each fitted count to where it really starts */
const meanError = (fit: TapFit, truth: Truth) => {
    const on = onsetsOf(truth.durations);
    return (
        fit.onsets.reduce((s, x, i) => s + Math.abs(x - on[i]!), 0) /
        fit.onsets.length
    );
};

const points = (fit: TapFit) =>
    [...fit.changes].filter((c) => !fit.holds.has(c)).length;

const SEEDS = [1, 2, 3, 4, 5, 6];
const LEVELS: FollowTaps[] = ["one", "loose", "close"];

const everyLength = (fit: TapFit) => {
    fit.durations.forEach((d, c) => {
        expect(d).toBeGreaterThanOrEqual(MIN_COUNT_SECONDS - 1e-12);
        if (!fit.holds.has(c)) expect(d).toBeLessThanOrEqual(3 + 1e-12);
    });
    expect(fit.durations.length).toBe(fit.onsets.length);
    for (let c = 1; c < fit.onsets.length; c++)
        expect(fit.onsets[c]).toBeCloseTo(
            fit.onsets[c - 1]! + fit.durations[c - 1]!,
            9,
        );
};

describe("fitTaps: every level", () => {
    for (const [name, truth] of Object.entries(SCENARIOS) as [string, Truth][])
        for (const follow of LEVELS)
            it(`${name}, ${follow}: one count a tap, holds where they are`, () => {
                for (const seed of SEEDS) {
                    const take = tap(truth, CAREFUL, seed, {
                        holdKey: name === "ritFermata",
                    });
                    const fit = fitTaps(take, { follow });
                    expect(fit.onsets.length).toBe(truth.durations.length);
                    expect(fit.holds).toEqual(truth.holds);
                    expect(fit.changes.has(0)).toBe(true);
                    everyLength(fit);
                }
            });
});

describe("Loosely", () => {
    for (const [name, truth] of Object.entries(SCENARIOS) as [string, Truth][])
        it(`${name}: lands near the music, with about the true tempo points`, () => {
            for (const seed of SEEDS) {
                const take = tap(truth, CAREFUL, seed, {
                    holdKey: name === "ritFermata",
                });
                const fit = fitTaps(take, { follow: "loose" });
                expect(meanError(fit, truth)).toBeLessThan(0.035);
                expect(
                    Math.abs(points(fit) - truth.points),
                ).toBeLessThanOrEqual(1);
                if (name === "steady")
                    expect(fit.changes).toEqual(new Set([0]));
            }
        });

    it("finds the jump at the right count and the right tempos", () => {
        const fit = fitTaps(tap(SCENARIOS.jump, CAREFUL, 3), {
            follow: "loose",
        });
        expect(fit.changes.size).toBe(2);
        const jump = Math.max(...fit.changes);
        expect(Math.abs(jump - 32)).toBeLessThanOrEqual(1);
        expect(60 / fit.durations[10]!).toBeCloseTo(120, 0);
        expect(60 / fit.durations[50]!).toBeCloseTo(160, 0);
        expect(fit.tempoChanges).toBe(1);
    });

    it("every piece reads back in the lane as steady or a ramp, never uneven", () => {
        let checked = 0;
        for (const tapper of [CAREFUL, CASUAL])
            for (let seed = 1; seed <= 12; seed++)
                for (const [name, truth] of Object.entries(SCENARIOS) as [
                    string,
                    Truth,
                ][]) {
                    const take = tap(truth, tapper, seed * 31, {
                        holdKey: name === "ritFermata",
                        missed: seed % 3 === 0 ? 1 : 0,
                        doubles: seed % 4 === 0 ? 1 : 0,
                    });
                    const shapes = laneShapes(
                        fitTaps(take, { follow: "loose" }),
                    );
                    for (const s of shapes)
                        expect(s.kind, `${name} seed ${seed}`).not.toBe(
                            "uneven",
                        );
                    checked += shapes.length;
                }
        expect(checked).toBeGreaterThan(100);
    });

    it("a whole show (393 counts, missed and double taps) reads back without uneven stretches", () => {
        const show: Truth = {
            durations: [
                ...steady(64, 132),
                ...ramp(16, 132, 100),
                3.0,
                ...steady(48, 144),
                ...steady(64, 168),
                5.5,
                ...steady(40, 92),
                ...ramp(32, 92, 120),
                ...steady(64, 120),
                ...ramp(32, 120, 150),
                ...steady(31, 150),
            ],
            holds: new Set([80, 193]),
            points: 9,
        };
        expect(show.durations.length).toBe(393);
        for (const seed of [1, 2]) {
            const take = tap(show, CAREFUL, seed, {
                holdKey: true,
                missed: 2,
                doubles: 2,
            });
            const fit = fitTaps(take, { follow: "loose" });
            expect(fit.onsets.length).toBe(393);
            expect(fit.holds).toEqual(show.holds);
            expect(meanError(fit, show)).toBeLessThan(0.04);
            for (const s of laneShapes(fit)) expect(s.kind).not.toBe("uneven");
        }
    });

    it("a ramp into a hold keeps its shape: the hold gets a point of its own", () => {
        const take = tap(SCENARIOS.ritFermata, CAREFUL, 2, { holdKey: true });
        const fit = fitTaps(take, { follow: "loose" });
        expect(fit.changes.has(41)).toBe(true);
        expect(laneShapes(fit).some((s) => s.kind === "ramp")).toBe(true);
        // the rit. is the one change; the hold and the a tempo after it don't count
        expect(fit.tempoChanges).toBe(1);
    });
});

describe("One tempo", () => {
    it("is one steady tempo whose ends land on the first and last taps", () => {
        for (const name of ["steady", "jump", "accel"] as const) {
            const take = tap(SCENARIOS[name], CASUAL, 4);
            const fit = fitTaps(take, { follow: "one" });
            expect(fit.changes).toEqual(new Set([0]));
            expect(fit.tempoChanges).toBe(0);
            expect(fit.onsets[0]).toBe(take.taps[0]);
            expect(fit.onsets[fit.onsets.length - 1]).toBeCloseTo(
                take.taps[take.taps.length - 1]!,
                9,
            );
            expect(laneShapes(fit).map((s) => s.kind)).toEqual(["steady"]);
        }
        const fit = fitTaps(tap(SCENARIOS.steady, CAREFUL, 1), {
            follow: "one",
        });
        expect(meanError(fit, SCENARIOS.steady)).toBeLessThan(0.03);
    });

    it("keeps holds: the same tempo either side, still landing on the last tap", () => {
        const take = tap(SCENARIOS.applause, CAREFUL, 5);
        const fit = fitTaps(take, { follow: "one" });
        expect(fit.holds).toEqual(new Set([32]));
        expect(fit.durations[32]).toBeGreaterThan(3);
        const tempos = fit.durations.filter((_, c) => c !== 32);
        expect(Math.max(...tempos) - Math.min(...tempos)).toBeLessThan(1e-9);
        expect(fit.onsets[0]).toBe(take.taps[0]);
        expect(fit.onsets[64]).toBeCloseTo(take.taps[64]!, 9);
        expect(laneShapes(fit).every((s) => s.kind === "steady")).toBe(true);
    });
});

describe("Closely", () => {
    it("leans on the taps: points only at the start, after holds and at jumps", () => {
        for (const [name, truth] of Object.entries(SCENARIOS) as [
            string,
            Truth,
        ][]) {
            const take = tap(truth, CAREFUL, 7, {
                holdKey: name === "ritFermata",
            });
            const fit = fitTaps(take, { follow: "close" });
            const jump =
                name === "jump" ? [32] : name === "rampThenJump" ? [32] : [];
            for (const c of fit.changes)
                expect(
                    c === 0 ||
                        truth.holds.has(c - 1) ||
                        jump.some((j) => Math.abs(c - j) <= 1),
                ).toBe(true);
            expect(meanError(fit, truth)).toBeLessThan(0.035);
        }
    });

    it("keeps a sudden jump sudden instead of smoothing it into a ramp", () => {
        for (const name of ["jump", "rampThenJump"] as const)
            for (const [tapper, seed] of SEEDS.flatMap((s) => [
                [CAREFUL, s] as const,
                [CASUAL, s] as const,
            ])) {
                const truth = SCENARIOS[name];
                const fit = fitTaps(tap(truth, tapper, seed), {
                    follow: "close",
                });
                const before = 120;
                const after = name === "jump" ? 160 : 150;
                // two counts either side of the jump already have their own tempo (a smoothed
                // jump would be near the middle, 10–15% off; a casual tapper's counts wobble more)
                const tol = tapper === CASUAL ? 0.08 : 0.05;
                expect(Math.abs(60 / fit.durations[29]! - before)).toBeLessThan(
                    before * tol,
                );
                expect(Math.abs(60 / fit.durations[34]! - after)).toBeLessThan(
                    after * tol,
                );
            }
    });

    it("tells a gradual change from the jump after it (Loosely)", () => {
        const fit = fitTaps(tap(SCENARIOS.rampThenJump, CAREFUL, 2), {
            follow: "loose",
        });
        // the rit... accel. from 100 to 120 is gradual: counts in the middle sit between
        const mid = 60 / fit.durations[24]!;
        expect(mid).toBeGreaterThan(104);
        expect(mid).toBeLessThan(116);
        // then a jump to 150 within a count
        expect(Math.abs(60 / fit.durations[31]! - 120)).toBeLessThan(6);
        expect(Math.abs(60 / fit.durations[33]! - 150)).toBeLessThan(6);
    });
});

describe("holds and gaps", () => {
    it("a long silence not near a whole number of counts reads as a hold", () => {
        const take = tap(SCENARIOS.applause, CAREFUL, 1);
        const fit = fitTaps(take, { follow: "loose" });
        expect(fit.gaps).toEqual([
            expect.objectContaining({
                tap: 32,
                count: 32,
                reading: "hold",
                missedCounts: 0,
            }),
        ]);
        expect(fit.durations[32]).toBeCloseTo(6, 0);
        expect(fit.changes.has(33)).toBe(true);
    });

    it("the user can read that gap as missed counts instead", () => {
        const take = tap(SCENARIOS.applause, CAREFUL, 1);
        const fit = fitTaps(take, {
            follow: "loose",
            gapReadings: new Map([[32, "missed"]]),
        });
        expect(fit.holds.size).toBe(0);
        const gap = fit.gaps[0]!;
        expect(gap.reading).toBe("missed");
        expect(gap.missedCounts).toBeGreaterThan(5);
        expect(fit.onsets.length).toBe(65 + gap.missedCounts);
        expect(fit.fixes.filter((f) => f.kind === "filled")).toHaveLength(
            gap.missedCounts,
        );
    });

    it("the Hold key always makes a hold, even a short one", () => {
        // a fermata two counts long: without the key it reads as a missed tap
        const truth: Truth = {
            durations: [...steady(24, 120), 1.0, ...steady(24, 120)],
            holds: new Set([24]),
            points: 1,
        };
        const plain = fitTaps(tap(truth, CAREFUL, 3), { follow: "loose" });
        expect(plain.holds.size).toBe(0);
        expect(plain.gaps[0]?.reading).toBe("missed");
        const keyed = fitTaps(tap(truth, CAREFUL, 3, { holdKey: true }), {
            follow: "loose",
        });
        expect(keyed.holds).toEqual(new Set([24]));
        expect(keyed.gaps).toEqual([]);
        expect(keyed.onsets.length).toBe(49);
    });

    it("Hold pressed right after a tap holds that tap's count", () => {
        const take = tap(SCENARIOS.ritFermata, CAREFUL, 1);
        const taps = [...take.taps];
        taps.splice(41, 0, taps[40]! + 0.08);
        const fit = fitTaps(
            { taps, holdTaps: new Set([41]) },
            { follow: "loose" },
        );
        expect(fit.onsets.length).toBe(73);
        expect(fit.holds).toEqual(new Set([40]));
    });
});

describe("fixes", () => {
    it("fills in a missed tap, and keepAsTapped undoes it", () => {
        const take = tap(SCENARIOS.steady, CAREFUL, 2, { missed: 1 });
        expect(take.taps.length).toBe(63);
        const fit = fitTaps(take, { follow: "loose" });
        expect(fit.onsets.length).toBe(64);
        expect(fit.fixes).toHaveLength(1);
        const fix = fit.fixes[0]!;
        expect(fix.kind).toBe("filled");
        expect(take.countOf[fix.tap]! + 1).toBe(fix.count);
        expect(fit.changes).toEqual(new Set([0]));
        const kept = fitTaps(take, {
            follow: "loose",
            keepAsTapped: new Set([fix.tap]),
        });
        expect(kept.onsets.length).toBe(63);
        expect(kept.fixes).toEqual([]);
    });

    it("fills a missed tap at a tempo jump at either tempo", () => {
        let right = 0;
        for (const seed of SEEDS) {
            const take = tap(SCENARIOS.jump, CAREFUL, seed, { missed: 1 });
            if (fitTaps(take, { follow: "loose" }).onsets.length === 64)
                right++;
        }
        expect(right).toBeGreaterThanOrEqual(SEEDS.length - 1);
    });

    it("drops a double tap, and keepAsTapped undoes it", () => {
        const take = tap(SCENARIOS.steady, CAREFUL, 3, { doubles: 1 });
        expect(take.taps.length).toBe(65);
        const fit = fitTaps(take, { follow: "loose" });
        expect(fit.onsets.length).toBe(64);
        expect(fit.fixes).toEqual([
            expect.objectContaining({ kind: "dropped" }),
        ]);
        const fix = fit.fixes[0]!;
        expect(fit.countOfTap[fix.tap]).toBe(-1);
        expect(meanError(fit, SCENARIOS.steady)).toBeLessThan(0.03);
        const kept = fitTaps(take, {
            follow: "loose",
            keepAsTapped: new Set([fix.tap]),
        });
        expect(kept.onsets.length).toBe(65);
        expect(kept.fixes).toEqual([]);
        everyLength(kept);
    });

    it("maps every kept tap to its count", () => {
        const take = tap(SCENARIOS.jump, CAREFUL, 5, { missed: 1, doubles: 1 });
        const fit = fitTaps(take, { follow: "close" });
        expect(fit.onsets.length).toBe(64);
        take.countOf.forEach((c, i) => {
            if (c >= 0) expect(fit.countOfTap[i]).toBe(c);
        });
    });
});

describe("limits", () => {
    it("fewer than 3 taps make no fit", () => {
        for (const taps of [[], [1], [1, 1.5]])
            expect(fitTaps({ taps }, { follow: "loose" }).onsets).toEqual([]);
        expect(
            fitTaps({ taps: [1, 1.5, 2] }, { follow: "loose" }).onsets,
        ).toHaveLength(3);
    });

    it("keeps counts between 20 and 400 BPM, except holds", () => {
        const fast = Array.from({ length: 20 }, (_, i) => i * 0.1);
        for (const follow of LEVELS)
            everyLength(fitTaps({ taps: fast }, { follow }));
        const slow = Array.from({ length: 6 }, (_, i) => i * 4);
        for (const follow of LEVELS)
            everyLength(fitTaps({ taps: slow }, { follow }));
    });
});
