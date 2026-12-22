import { describe, expect, it } from "vitest";
import { readoutText, setBoundaries } from "../readout";

const at = (pageName: string, count: number, total: number) => ({
    pageId: 1,
    pageName,
    count,
    total,
});

describe("readoutText", () => {
    it("names the set and count, shorter for a narrow frame", () => {
        expect(readoutText(at("2A", 5, 16), false)).toEqual({
            set: "Set 2A",
            detail: "· count 5 of 16",
            shortSet: "2A",
            shortDetail: "· 5/16",
            spoken: "Set 2A, count 5 of 16",
        });
    });

    it("reads the first set, which has no counts, as the start", () => {
        const first = readoutText(at("0", 0, 0), true);
        expect(`${first.set} ${first.detail}`).toBe("Set 0 · start");
        expect(first.shortSet).toBe("Set 0");
        expect(first.shortDetail).toBe("");
        expect(first.spoken).toBe("Set 0, start of the show");
        // A later set without counts is just its name
        expect(readoutText(at("5", 0, 0), false).detail).toBe("");
    });

    it("is empty before the show loads", () => {
        expect(readoutText(null, false).set).toBe("");
    });
});

describe("setBoundaries", () => {
    it("marks where each set ends inside the show, in order", () => {
        const pages = [
            { order: 2, timestamp: 4, duration: 4 },
            { order: 0, timestamp: 0, duration: 0 },
            { order: 1, timestamp: 0, duration: 4 },
        ];
        // Set 0 ends at the start and the last set at the end: no ticks there
        expect(setBoundaries(pages, 8000)).toEqual([0.5]);
    });

    it("has none without a show", () => {
        expect(setBoundaries([], 0)).toEqual([]);
    });
});
