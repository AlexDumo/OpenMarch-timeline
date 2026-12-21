import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PresenceStateV1 } from "@/collab/presence";
import {
    createActivityTracker,
    createPresencePublisher,
    PRESENCE_IDLE_MS,
    PRESENCE_MIN_INTERVAL_MS,
    PRESENCE_PLAYING_RESEND_MS,
    type PublisherTimers,
} from "../presencePublisher";

const timers: PublisherTimers = {
    now: () => Date.now(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as number),
};

const base: PresenceStateV1 = {
    v: 1,
    time: { at: 1, pageId: 1 },
    playing: false,
    range: null,
    selection: { ids: [], count: 0 },
    cursor: null,
    activity: "active",
    following: null,
};

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

/** A publisher over a state the test changes */
function setup() {
    let state = base;
    const sent: PresenceStateV1[] = [];
    const sentAt: number[] = [];
    const publisher = createPresencePublisher({
        sample: () => state,
        send: (s) => {
            sent.push(s);
            sentAt.push(Date.now());
        },
        timers,
    });
    return {
        sent,
        sentAt,
        publisher,
        set(change: Partial<PresenceStateV1>) {
            state = { ...state, ...change };
            publisher.changed();
        },
    };
}

describe("createPresencePublisher", () => {
    it("sends the first state at once, and nothing when nothing changed", () => {
        const { sent, publisher } = setup();
        publisher.changed();
        expect(sent).toHaveLength(1);
        vi.advanceTimersByTime(100);
        publisher.changed();
        expect(sent).toHaveLength(1);
    });

    it("sends pointer moves at most 30 times a second, the newest winning", () => {
        const { sent, sentAt, set } = setup();
        set({ cursor: { x: 0, y: 0 } });
        // 60 moves a second for one second
        for (let i = 1; i <= 60; i++) {
            vi.advanceTimersByTime(1000 / 60);
            set({ cursor: { x: i, y: 0 } });
        }
        vi.advanceTimersByTime(PRESENCE_MIN_INTERVAL_MS);
        expect(sent.length).toBeLessThanOrEqual(31);
        expect(sent.length).toBeGreaterThan(20);
        // The last move arrives, after the rest
        expect(sent.at(-1)!.cursor).toEqual({ x: 60, y: 0 });
        // Never two within the interval
        for (let i = 1; i < sentAt.length; i++)
            expect(sentAt[i]! - sentAt[i - 1]!).toBeGreaterThanOrEqual(
                PRESENCE_MIN_INTERVAL_MS,
            );
    });

    it("sends a change that comes too soon once the interval is up", () => {
        const { sent, set } = setup();
        set({ cursor: { x: 1, y: 1 } });
        set({ activity: "idle" });
        expect(sent).toHaveLength(1);
        vi.advanceTimersByTime(PRESENCE_MIN_INTERVAL_MS);
        expect(sent).toHaveLength(2);
        expect(sent[1]!.activity).toBe("idle");
    });

    it("re-sends every 500 ms while playing, and stops when playback stops", () => {
        const { sent, set } = setup();
        set({ playing: true, time: { at: 1, pageId: 1 } });
        expect(sent).toHaveLength(1);
        vi.advanceTimersByTime(PRESENCE_PLAYING_RESEND_MS * 4);
        expect(sent).toHaveLength(5);
        set({ playing: false, time: { at: 9, pageId: 2 } });
        // Right after a re-send: it goes once the interval is up
        vi.advanceTimersByTime(PRESENCE_MIN_INTERVAL_MS);
        const stopped = sent.length;
        expect(stopped).toBe(6);
        vi.advanceTimersByTime(PRESENCE_PLAYING_RESEND_MS * 4);
        expect(sent).toHaveLength(stopped);
        expect(sent.at(-1)!.playing).toBe(false);
    });

    it("doesn't send a playing playhead's every move: the re-send carries it", () => {
        const { sent, set } = setup();
        set({ playing: true, time: { at: 1, pageId: 1 } });
        vi.advanceTimersByTime(100);
        set({ time: { at: 1.4, pageId: 1 } });
        vi.advanceTimersByTime(100);
        expect(sent).toHaveLength(1);
        // A new page is news
        set({ time: { at: 9, pageId: 2 } });
        expect(sent).toHaveLength(2);
    });

    it("sends nothing after it's disposed", () => {
        const { sent, set, publisher } = setup();
        set({ playing: true });
        publisher.dispose();
        set({ cursor: { x: 3, y: 3 } });
        vi.advanceTimersByTime(PRESENCE_PLAYING_RESEND_MS * 3);
        expect(sent).toHaveLength(1);
    });
});

describe("createActivityTracker", () => {
    it("goes idle after a minute without input, and active again on input", () => {
        const onChange = vi.fn();
        const tracker = createActivityTracker({ onChange, timers });
        expect(tracker.activity()).toBe("active");
        vi.advanceTimersByTime(PRESENCE_IDLE_MS - 1000);
        tracker.input();
        vi.advanceTimersByTime(PRESENCE_IDLE_MS - 1000);
        expect(tracker.activity()).toBe("active");
        vi.advanceTimersByTime(2000);
        expect(tracker.activity()).toBe("idle");
        expect(onChange).toHaveBeenCalledTimes(1);
        tracker.input();
        expect(tracker.activity()).toBe("active");
        expect(onChange).toHaveBeenCalledTimes(2);
        tracker.dispose();
    });

    it("is away while the window is hidden", () => {
        const onChange = vi.fn();
        const tracker = createActivityTracker({ onChange, timers });
        tracker.setHidden(true);
        expect(tracker.activity()).toBe("away");
        tracker.setHidden(false);
        expect(tracker.activity()).toBe("active");
        expect(onChange).toHaveBeenCalledTimes(2);
        tracker.dispose();
    });
});
