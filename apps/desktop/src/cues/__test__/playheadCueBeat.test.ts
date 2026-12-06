import { describe, expect, it } from "vitest";
import { endlessIdOf } from "@/timeline/endlessTimeline";
import { playheadCueBeat, playheadCueCount } from "../useCueCommands";

/** Beat 0 (home, no duration) and stored counts 1 to 8 */
const beats = Array.from({ length: 9 }, (_, i) => ({ id: 100 + i }));
/** The compile's counts: the timed beats, 1 to 8 */
const show = {
    beatIds: beats.slice(1).map((b) => b.id),
    countOfBeat: new Map(beats.slice(1).map((b, c) => [b.id, c])),
};

describe("playheadCueBeat", () => {
    it("is the stored beat whose click is the playhead, home counting as the first", () => {
        expect(playheadCueBeat(beats, 0)).toEqual({ id: 101 });
        expect(playheadCueBeat(beats, 4.2)).toEqual({ id: 104 });
        expect(playheadCueBeat(beats, 8)).toEqual({ id: 108 });
    });

    it("past the stored counts is the endless beat there, which the write stores (#338)", () => {
        expect(playheadCueBeat(beats, 9)).toEqual({ id: endlessIdOf(9) });
        expect(playheadCueBeat(beats, 16.4)).toEqual({ id: endlessIdOf(16) });
    });

    it("is none with no beats", () => {
        expect(playheadCueBeat([], 3)).toBeNull();
    });
});

describe("playheadCueCount", () => {
    it("is the compile's count of a stored beat", () => {
        expect(playheadCueCount(show, beats, { id: 101 })).toBe(0);
        expect(playheadCueCount(show, beats, { id: 108 })).toBe(7);
    });

    it("goes on past the compile's last count for an endless beat (#338)", () => {
        expect(playheadCueCount(show, beats, { id: endlessIdOf(9) })).toBe(8);
        expect(playheadCueCount(show, beats, { id: endlessIdOf(16) })).toBe(15);
    });

    it("is null for a beat the compile doesn't time", () => {
        expect(playheadCueCount(show, beats, { id: 100 })).toBeNull();
        expect(playheadCueCount(show, beats, null)).toBeNull();
    });
});
