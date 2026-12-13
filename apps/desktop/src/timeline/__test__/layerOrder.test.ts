import { describe, expect, it } from "vitest";
import {
    deriveLayers,
    MAX_LAYER,
    winnerAt,
    type LayerRow,
} from "../layerOrder";

let nextId = 1;
const row = (
    start: number,
    end: number,
    opts: { base?: boolean; layer?: number; marcherId?: number } = {},
): LayerRow => ({
    id: nextId++,
    marcherId: opts.marcherId ?? 1,
    start,
    end,
    base: opts.base ?? false,
    layer: opts.layer ?? 0,
});

/** Who plays at `beat`, read straight off the rule (ADR 0012 §8.2), with no layers. */
function ruleWinner(
    rows: readonly LayerRow[],
    beat: number,
): LayerRow | undefined {
    const running = rows.filter((r) => r.start <= beat && beat < r.end);
    const drawn = running.filter((r) => !r.base);
    const pool = drawn.length > 0 ? drawn : running;
    return [...pool].sort(
        (a, b) => b.start - a.start || a.end - b.end || b.layer - a.layer,
    )[0];
}

describe("deriveLayers (L-1 to L-5)", () => {
    it("puts a move drawn by hand over a page's own move, whatever their starts (L-1)", () => {
        const page = row(0, 8, { base: true });
        const drawn = row(0, 16);
        const { layers } = deriveLayers([page, drawn]);
        expect(layers.get(page.id)).toBe(0);
        expect(layers.get(drawn.id)).toBe(1);
        // A page move that starts later still sits under the drawn one
        const later = row(4, 12, { base: true });
        const both = deriveLayers([drawn, later]);
        expect(both.layers.get(later.id)).toBe(0);
        expect(both.layers.get(drawn.id)).toBe(1);
    });

    it("plays the later start between two drawn moves, whatever layers they had (L-2)", () => {
        const early = row(0, 16, { layer: 5 });
        const late = row(4, 8, { layer: 0 });
        const { layers } = deriveLayers([early, late]);
        expect(layers.get(early.id)).toBe(0);
        expect(layers.get(late.id)).toBe(1);
    });

    it("plays the shorter of two moves with the same start; the longer resumes after it (L-3)", () => {
        const long = row(0, 16);
        const short = row(0, 6);
        const rows = [long, short];
        const { layers } = deriveLayers(rows);
        expect(layers.get(short.id)).toBe(1);
        expect(layers.get(long.id)).toBe(0);
        expect(winnerAt(rows, layers, 3)?.id).toBe(short.id);
        expect(winnerAt(rows, layers, 10)?.id).toBe(long.id);
    });

    it("ranks base rows among themselves by the same rule", () => {
        const box = row(0, 8, { base: true });
        const half = row(4, 8, { base: true });
        const { layers } = deriveLayers([box, half]);
        expect(layers.get(half.id)).toBe(1);
        expect(layers.get(box.id)).toBe(0);
    });

    it("reports two rows of the same kind over the same counts, ranked by their layers now (L-4)", () => {
        const a = row(0, 8, { layer: 1 });
        const b = row(0, 8, { layer: 0 });
        const { layers, clashes } = deriveLayers([a, b]);
        expect(clashes).toEqual([
            {
                marcherId: 1,
                start: 0,
                end: 8,
                base: false,
                rowIds: [b.id, a.id],
            },
        ]);
        // The one on top before stays on top
        expect(layers.get(a.id)).toBe(1);
        expect(layers.get(b.id)).toBe(0);
    });

    it("doesn't call a page move and a drawn move over the same counts a clash", () => {
        const page = row(0, 8, { base: true });
        const drawn = row(0, 8);
        const { layers, clashes } = deriveLayers([drawn, page]);
        expect(clashes).toEqual([]);
        expect(layers.get(drawn.id)).toBe(1);
    });

    it("gives a row that beats nothing layer 0 and one more than the highest it beats otherwise (L-5)", () => {
        const a = row(0, 4);
        const b = row(8, 12);
        const over = row(2, 10);
        const top = row(3, 5);
        const { layers } = deriveLayers([a, b, over, top]);
        expect(layers.get(a.id)).toBe(0);
        expect(layers.get(over.id)).toBe(1);
        // b starts later than over, so it beats over
        expect(layers.get(b.id)).toBe(2);
        expect(layers.get(top.id)).toBe(2);
    });

    it("ranks each marcher on their own", () => {
        const one = row(0, 8, { marcherId: 1 });
        const two = row(4, 8, { marcherId: 2 });
        const { layers } = deriveLayers([one, two]);
        expect(layers.get(one.id)).toBe(0);
        expect(layers.get(two.id)).toBe(0);
    });

    it("reports a row that would need a layer above the limit", () => {
        const rows = Array.from({ length: MAX_LAYER + 2 }, (_, i) =>
            row(i, MAX_LAYER + 10),
        );
        const { tooHigh, layers } = deriveLayers(rows);
        expect(tooHigh.map((r) => r.id)).toEqual([rows.at(-1)!.id]);
        expect(layers.get(rows.at(-1)!.id)).toBe(MAX_LAYER);
    });

    it("always plays the move the rule names, for random stacks", () => {
        // A small seeded generator so a failure repeats
        let seed = 1458;
        const rand = (n: number) => {
            seed = (seed * 1103515245 + 12345) % 2 ** 31;
            return seed % n;
        };
        for (let round = 0; round < 300; round++) {
            const rows: LayerRow[] = [];
            const count = 1 + rand(7);
            for (let i = 0; i < count; i++) {
                const start = rand(20);
                rows.push(
                    row(start, start + 1 + rand(12), {
                        base: rand(3) === 0,
                        layer: rand(4),
                    }),
                );
            }
            const { layers, clashes } = deriveLayers(rows);
            for (let beat = 0; beat < 34; beat++) {
                const expected = ruleWinner(rows, beat);
                const got = winnerAt(rows, layers, beat);
                if (expected === undefined) {
                    expect(got).toBeUndefined();
                    continue;
                }
                // Rows L-4 can't rank play by their layers now: either is right
                const tied = clashes.some(
                    (c) =>
                        c.rowIds.includes(expected.id) &&
                        c.rowIds.includes(got!.id),
                );
                if (!tied) expect(got?.id).toBe(expected.id);
            }
        }
    });
});
