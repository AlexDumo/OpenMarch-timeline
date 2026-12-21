import type { PresenceActivity, PresenceStateV1 } from "@/collab/presence";

/**
 * Sending this person's presence (PRESENCE-SPEC "Presence state"): on change only, at most one
 * state per {@link PRESENCE_MIN_INTERVAL_MS} (the referee drops more than 30 a second), the newest
 * winning; and while playing, again every {@link PRESENCE_PLAYING_RESEND_MS} so others' copies of
 * the playhead stay in step. Pure: the clock and the timers are passed in, for tests.
 */

/** 30 states a second at most (ADR 0026 §10) */
export const PRESENCE_MIN_INTERVAL_MS = 34;
/** While playing, the correction others' playheads run from */
export const PRESENCE_PLAYING_RESEND_MS = 500;
/** No input for this long and you're idle (Excalidraw and tldraw use 60 s) */
export const PRESENCE_IDLE_MS = 60_000;

export interface PublisherTimers {
    readonly now: () => number;
    readonly setTimeout: (run: () => void, ms: number) => unknown;
    readonly clearTimeout: (handle: unknown) => void;
}

export const browserTimers: PublisherTimers = {
    now: () => performance.now(),
    setTimeout: (run, ms) => window.setTimeout(run, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
};

export interface PresencePublisher {
    /** Something this person's state is made of changed: sample it and send it if it differs */
    readonly changed: () => void;
    readonly dispose: () => void;
}

/**
 * What decides whether a state is new. While playing the playhead moves every frame; that alone
 * isn't news (the re-send every 500 ms carries it), so `time.at` is left out then.
 */
export function presenceKey(state: PresenceStateV1): string {
    return JSON.stringify(
        state.playing
            ? { ...state, time: { pageId: state.time.pageId } }
            : state,
    );
}

export function createPresencePublisher({
    sample,
    send,
    timers = browserTimers,
}: {
    /** This person's state now */
    readonly sample: () => PresenceStateV1;
    readonly send: (state: PresenceStateV1) => void;
    readonly timers?: PublisherTimers;
}): PresencePublisher {
    let lastKey: string | null = null;
    let lastSentAt = -Infinity;
    let lastPlaying = false;
    let trailing: unknown = null;
    let resend: unknown = null;
    let disposed = false;

    const scheduleResend = () => {
        if (resend !== null) timers.clearTimeout(resend);
        resend = null;
        if (!lastPlaying || disposed) return;
        resend = timers.setTimeout(() => {
            resend = null;
            sendNow(sample());
        }, PRESENCE_PLAYING_RESEND_MS);
    };

    const sendNow = (state: PresenceStateV1) => {
        if (disposed) return;
        lastKey = presenceKey(state);
        lastSentAt = timers.now();
        lastPlaying = state.playing;
        send(state);
        scheduleResend();
    };

    const flush = () => {
        trailing = null;
        const state = sample();
        if (presenceKey(state) !== lastKey) sendNow(state);
    };

    return {
        changed: () => {
            if (disposed || trailing !== null) return;
            const state = sample();
            if (presenceKey(state) === lastKey) return;
            const wait = lastSentAt + PRESENCE_MIN_INTERVAL_MS - timers.now();
            if (wait <= 0) sendNow(state);
            // The newest wins: the trailing send samples again when it runs
            else trailing = timers.setTimeout(flush, wait);
        },
        dispose: () => {
            disposed = true;
            if (trailing !== null) timers.clearTimeout(trailing);
            if (resend !== null) timers.clearTimeout(resend);
            trailing = resend = null;
        },
    };
}

/**
 * Whether this person is active, idle (no input for {@link PRESENCE_IDLE_MS}) or away (their
 * window hidden). `input()` on any pointer, key or wheel input; `setHidden` from the document's
 * visibility.
 */
export interface ActivityTracker {
    readonly activity: () => PresenceActivity;
    readonly input: () => void;
    readonly setHidden: (hidden: boolean) => void;
    readonly dispose: () => void;
}

export function createActivityTracker({
    onChange,
    hidden = false,
    timers = browserTimers,
}: {
    readonly onChange: () => void;
    readonly hidden?: boolean;
    readonly timers?: PublisherTimers;
}): ActivityTracker {
    let isHidden = hidden;
    let idle = false;
    let lastInput = timers.now();
    let timer: unknown = null;
    const current = (): PresenceActivity =>
        isHidden ? "away" : idle ? "idle" : "active";
    // One timer, not one per pointer move: when it runs early it waits out the rest
    const arm = (ms: number) => {
        timer = timers.setTimeout(() => {
            timer = null;
            const quiet = timers.now() - lastInput;
            if (quiet < PRESENCE_IDLE_MS) {
                arm(PRESENCE_IDLE_MS - quiet);
                return;
            }
            const before = current();
            idle = true;
            if (current() !== before) onChange();
        }, ms);
    };
    arm(PRESENCE_IDLE_MS);
    return {
        activity: current,
        input: () => {
            lastInput = timers.now();
            if (!idle) return;
            const before = current();
            idle = false;
            arm(PRESENCE_IDLE_MS);
            if (current() !== before) onChange();
        },
        setHidden: (next) => {
            const before = current();
            isHidden = next;
            if (current() !== before) onChange();
        },
        dispose: () => {
            if (timer !== null) timers.clearTimeout(timer);
            timer = null;
        },
    };
}
