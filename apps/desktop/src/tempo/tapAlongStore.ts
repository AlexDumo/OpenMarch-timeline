/**
 * Tap along (fork #1555): the take in progress and its review, shared by the tempo lanes, the tap
 * panel and the keys.
 *
 * In Edit music, T while the music plays taps along: each press is a count at that spot in the
 * music (owner, 2026-12-07: no arming step). Stopping the music ends the take and opens its
 * review; Keep writes it, Discard drops it. T while the music is stopped finds a tempo as before
 * (`tapTempoMath.ts`).
 */
import { create } from "zustand";
import type { FollowTaps } from "./tapFit";

export type TapAlongPhase = "idle" | "tapping" | "review";

/** Follow my taps, remembered (owner, 2026-12-07: Loosely to start) */
const FOLLOW_KEY = "tempoMode.followTaps";
/** How late this person taps on this computer, ms (Clicks earlier / later) */
const LAG_KEY = "tempoMode.tapLagMs";

const readFollow = (): FollowTaps => {
    try {
        const v = localStorage.getItem(FOLLOW_KEY);
        return v === "one" || v === "loose" || v === "close" ? v : "loose";
    } catch {
        return "loose";
    }
};
const readLag = (): number => {
    try {
        const v = Number(localStorage.getItem(LAG_KEY));
        return Number.isFinite(v) ? v : 0;
    } catch {
        return 0;
    }
};
const remember = (key: string, value: string) => {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* a per-computer convenience only */
    }
};

/** Steps of Clicks earlier / later, ms: Bluetooth lag is large, so the steps aren't fine */
export const LAG_STEP_MS = 20;

export interface TapAlongState {
    phase: TapAlongPhase;
    /** The take's taps, seconds on the show's clock */
    taps: number[];
    /** Tap indices where Hold was pressed */
    holdTaps: Set<number>;
    /** Playback started at or before count 1 */
    fromShowStart: boolean;
    follow: FollowTaps;
    /** How late this person taps, ms; taken off every tap */
    lagMs: number;
    /** Review choices: a gap read as a hold or as missed counts, by the tap before it */
    gapReadings: Map<number, "hold" | "missed">;
    /** Review choices: fixes (filled-in or dropped taps) undone, by tap index */
    keepAsTapped: Set<number>;
    /** Start a take with its first tap */
    begin: (time: number, fromShowStart: boolean) => void;
    /** One more tap; a tap before the last (a loop went round) starts the take over */
    tap: (time: number) => void;
    /** Hold: the count you're on (or the one just tapped) lasts until the next tap */
    hold: (time: number) => void;
    /** The music stopped: review the take, or drop it if it's too short */
    stop: () => void;
    discard: () => void;
    setFollow: (follow: FollowTaps) => void;
    nudgeLag: (ms: number) => void;
    setGapReading: (tap: number, reading: "hold" | "missed") => void;
    toggleFix: (tap: number) => void;
}

const fresh = {
    taps: [] as number[],
    holdTaps: new Set<number>(),
    gapReadings: new Map<number, "hold" | "missed">(),
    keepAsTapped: new Set<number>(),
};

export const useTapAlong = create<TapAlongState>((set, get) => ({
    phase: "idle",
    ...fresh,
    fromShowStart: false,
    follow: readFollow(),
    lagMs: readLag(),
    begin: (time, fromShowStart) =>
        set({
            phase: "tapping",
            ...fresh,
            holdTaps: new Set(),
            taps: [time],
            fromShowStart,
        }),
    tap: (time) => {
        const { taps, phase } = get();
        if (phase !== "tapping") return;
        const last = taps[taps.length - 1];
        // a loop went round, or the playhead jumped back: a new take from here
        if (last !== undefined && time < last - 0.05) {
            set({ ...fresh, holdTaps: new Set(), taps: [time] });
            return;
        }
        // a key bounce, not a count
        if (last !== undefined && time - last < 0.08) return;
        set({ taps: [...taps, time] });
    },
    hold: (time) => {
        const { taps, phase, holdTaps } = get();
        if (phase !== "tapping" || taps.length === 0) return;
        const i = taps.length - 1;
        const next = new Set(holdTaps);
        // pressed soon after a tap: that tap's count is held. Later: the count you're on is
        // held, from here (Hold is the tap that starts it)
        const gap = taps.length > 1 ? taps[i]! - taps[i - 1]! : 0.5;
        if (time - taps[i]! <= gap / 2) next.add(i);
        else {
            set({ taps: [...taps, time], holdTaps: next.add(taps.length) });
            return;
        }
        set({ holdTaps: next });
    },
    stop: () => {
        const { phase, taps } = get();
        if (phase !== "tapping") return;
        set(
            taps.length >= 3
                ? { phase: "review" }
                : { phase: "idle", ...fresh },
        );
    },
    discard: () => set({ phase: "idle", ...fresh, holdTaps: new Set() }),
    setFollow: (follow) => {
        remember(FOLLOW_KEY, follow);
        set({ follow });
    },
    nudgeLag: (ms) => {
        const lagMs = get().lagMs + ms;
        remember(LAG_KEY, String(lagMs));
        set({ lagMs });
    },
    setGapReading: (tap, reading) => {
        const gapReadings = new Map(get().gapReadings);
        gapReadings.set(tap, reading);
        set({ gapReadings });
    },
    toggleFix: (tap) => {
        const keepAsTapped = new Set(get().keepAsTapped);
        if (!keepAsTapped.delete(tap)) keepAsTapped.add(tap);
        set({ keepAsTapped });
    },
}));
