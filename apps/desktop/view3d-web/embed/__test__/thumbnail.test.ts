import { describe, expect, it } from "vitest";
import { pickSet } from "../thumbnail";

/** A `Math.random` stand-in that returns `values` in turn. */
const sequence = (...values: number[]) => {
    let i = 0;
    return () => values[i++ % values.length];
};

describe("pickSet", () => {
    it("shows the set asked for, or the last one past the end", () => {
        expect(pickSet(0, 5, 3)).toBe(0);
        expect(pickSet(4, 5, 3)).toBe(4);
        expect(pickSet(9, 5, 3)).toBe(4);
    });

    it("has only the one set to show in a one-set show", () => {
        expect(pickSet("random", 1, 0)).toBe(0);
        expect(pickSet(3, 1, 0)).toBe(0);
        expect(pickSet("random", 0, -1)).toBe(0);
    });

    it("never picks the set shown now at random", () => {
        const random = sequence(0, 0.2, 0.4, 0.6, 0.8, 0.999999);
        const picks = Array.from({ length: 6 }, () =>
            pickSet("random", 4, 1, random),
        );
        expect(picks).not.toContain(1);
        expect(new Set(picks)).toEqual(new Set([0, 2, 3]));
        // The two-set show alternates
        expect(pickSet("random", 2, 0, () => 0.7)).toBe(1);
        expect(pickSet("random", 2, 1, () => 0.1)).toBe(0);
    });

    it("gives every other set the same chance", () => {
        const counts = [0, 0, 0, 0, 0];
        const steps = 1000;
        for (let i = 0; i < steps; i++)
            counts[pickSet("random", 5, 2, () => i / steps)]++;
        expect(counts).toEqual([250, 250, 0, 250, 250]);
    });

    it("picks from every set when none is shown", () => {
        expect(pickSet("random", 3, -1, () => 0)).toBe(0);
        expect(pickSet("random", 3, -1, () => 0.5)).toBe(1);
        expect(pickSet("random", 3, -1, () => 0.9999)).toBe(2);
    });
});
