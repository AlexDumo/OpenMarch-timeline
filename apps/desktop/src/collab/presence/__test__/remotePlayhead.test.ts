import { describe, expect, it } from "vitest";
import { createCountGrid } from "@/timeline/countGrid";
import {
    remotePlayheadBeat,
    REMOTE_PLAYHEAD_MAX_RUN_MS,
} from "../remotePlayhead";

/** Beat 0 (zero length), then 8 beats at 120 bpm (0.5 s), then 8 at 60 bpm (1 s) */
const beats = [
    { timestamp: 0, duration: 0 },
    ...Array.from({ length: 8 }, (_, i) => ({
        timestamp: i * 0.5,
        duration: 0.5,
    })),
    ...Array.from({ length: 8 }, (_, i) => ({ timestamp: 4 + i, duration: 1 })),
];
const clock = createCountGrid({ beats, measureStarts: [] });

const state = (at: number, playing: boolean, speed?: number) => ({
    time: { at, pageId: null },
    playing,
    ...(speed ? { speed } : {}),
});

describe("remotePlayheadBeat", () => {
    it("stays where they are while they're paused", () => {
        expect(remotePlayheadBeat(state(5, false), 1000, 9000, clock)).toBe(5);
    });

    it("runs on from where they were, through the show's tempo map", () => {
        // 120 bpm: a second is two beats
        expect(
            remotePlayheadBeat(state(1, true), 1000, 2000, clock),
        ).toBeCloseTo(3);
        // Across the tempo change: beat 8 at 3.5 s, 1 s on is beat 9 (half a beat at 120)
        // then half a beat at 60
        expect(remotePlayheadBeat(state(8, true), 0, 1000, clock)).toBeCloseTo(
            9.5,
        );
        // 60 bpm: a second is one beat
        expect(remotePlayheadBeat(state(10, true), 0, 1000, clock)).toBeCloseTo(
            11,
        );
    });

    it("runs at their playback speed", () => {
        expect(
            remotePlayheadBeat(state(1, true, 0.5), 0, 1000, clock),
        ).toBeCloseTo(2);
    });

    it("holds still after a while without a correction", () => {
        const far = remotePlayheadBeat(state(1, true), 0, 60_000, clock);
        expect(far).toBeCloseTo(1 + (REMOTE_PLAYHEAD_MAX_RUN_MS / 1000) * 2);
    });

    it("never runs backwards from a clock that's behind, nor without a clock", () => {
        expect(remotePlayheadBeat(state(4, true), 5000, 1000, clock)).toBe(4);
        expect(remotePlayheadBeat(state(4, true), 0, 1000, null)).toBe(4);
    });
});
