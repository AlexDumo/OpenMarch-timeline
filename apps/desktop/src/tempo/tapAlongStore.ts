/**
 * Tap along (fork #1555): the take in progress and its review, shared by the tempo lanes, the tap
 * panel and the keys.
 *
 * The Tap tempo panel's Tap along tab arms it (owner, 2026-12-08: an arming step, after trying it
 * without one). Armed, pressing Play starts the take: the moment you press it is the count at the
 * playhead, or the start of a hold on that count until your first tap (`playIs`), so you don't
 * have to tap the instant the music starts. Then each T is the next count. Stopping the music
 * ends the take and opens its review; Keep writes it, Discard drops it and stays armed for
 * another try. The Find a tempo tab is tap tempo as before (`tapTempoMath.ts`).
 */
import { create } from "zustand";
import type { FollowTaps } from "./tapFit";

export type TapAlongPhase = "idle" | "armed" | "tapping" | "review";
/** What pressing Play is, armed: the count at the playhead, or a hold on it until your first tap */
export type PlayIs = "count" | "hold";
/** Why a T press didn't count, shown while tapping so a lost press isn't a mystery */
export type IgnoredPress = "tooClose" | "noMusic";

/** Follow my taps, remembered (owner, 2026-12-07: Loosely to start) */
const FOLLOW_KEY = "tempoMode.followTaps";
/** How late this person taps on this computer, ms (Clicks earlier / later) */
const LAG_KEY = "tempoMode.tapLagMs";
/** What pressing Play is, remembered */
const PLAY_KEY = "tempoMode.tapPlayIs";
/** The Tap tempo panel's tab, remembered: Tap along (armed when it opens; the first one), or Find a tempo */
const TAB_KEY = "tempoMode.tapTab";
export type TapTab = "find" | "along";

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
const readPlayIs = (): PlayIs => {
    try {
        return localStorage.getItem(PLAY_KEY) === "hold" ? "hold" : "count";
    } catch {
        return "count";
    }
};
const readTab = (): TapTab => {
    try {
        return localStorage.getItem(TAB_KEY) === "find" ? "find" : "along";
    } catch {
        return "along";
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
/** Presses closer than this to the last tap are a key bounce, not a count (s) */
const BOUNCE = 0.08;
/** A tap this far before the last one is the playhead going back (a loop, a seek): a new take (s) */
const WENT_BACK = 0.5;

export interface TapAlongState {
    phase: TapAlongPhase;
    /** The take's taps, seconds on the show's clock */
    taps: number[];
    /** Tap indices where Hold was pressed */
    holdTaps: Set<number>;
    /** Playback started at or before count 1 */
    fromShowStart: boolean;
    follow: FollowTaps;
    playIs: PlayIs;
    /** The Tap tempo panel's tab */
    tab: TapTab;
    /** Presses this take that didn't count, and why the last one didn't */
    ignored: number;
    ignoredWhy: IgnoredPress | null;
    /** How late this person taps, ms; taken off every tap */
    lagMs: number;
    /** Review choices: a gap read as a hold or as missed counts, by the tap before it */
    gapReadings: Map<number, "hold" | "missed">;
    /** Review choices: fixes (filled-in or dropped taps) undone, by tap index */
    keepAsTapped: Set<number>;
    /** Ready a take: pressing Play starts it */
    arm: () => void;
    /** Back to no take at all */
    disarm: () => void;
    /** Start a take with its first tap; `held`: that first count is a hold until the next tap */
    begin: (time: number, fromShowStart: boolean, held?: boolean) => void;
    /** One more tap; a tap before the last (a loop went round) starts the take over */
    tap: (time: number) => void;
    /** Hold: the count you're on (or the one just tapped) lasts until the next tap */
    hold: (time: number) => void;
    /** The music stopped: review the take, or (too short) wait for another */
    stop: () => void;
    /** Drop the take and stay armed for another */
    discard: () => void;
    /** A T press that didn't count, and why */
    ignore: (why: IgnoredPress) => void;
    setPlayIs: (playIs: PlayIs) => void;
    setTab: (tab: TapTab) => void;
    setFollow: (follow: FollowTaps) => void;
    nudgeLag: (ms: number) => void;
    setGapReading: (tap: number, reading: "hold" | "missed") => void;
    toggleFix: (tap: number) => void;
}

const fresh = {
    taps: [] as number[],
    holdTaps: new Set<number>(),
    ignored: 0,
    ignoredWhy: null as IgnoredPress | null,
    gapReadings: new Map<number, "hold" | "missed">(),
    keepAsTapped: new Set<number>(),
};

/**
 * Hold pressed at `time`. Soon after a tap: that tap's count is held. Later: the count you're on
 * is held from here (Hold is the tap that starts it)
 */
function holdAt(
    taps: number[],
    holdTaps: Set<number>,
    time: number,
): Pick<TapAlongState, "taps" | "holdTaps"> {
    const i = taps.length - 1;
    const next = new Set(holdTaps);
    const gap = taps.length > 1 ? taps[i]! - taps[i - 1]! : 0.5;
    if (time - taps[i]! <= gap / 2) return { taps, holdTaps: next.add(i) };
    return { taps: [...taps, time], holdTaps: next.add(taps.length) };
}

export const useTapAlong = create<TapAlongState>((set, get) => ({
    phase: "idle",
    ...fresh,
    fromShowStart: false,
    follow: readFollow(),
    playIs: readPlayIs(),
    tab: readTab(),
    lagMs: readLag(),
    arm: () => set({ phase: "armed", ...fresh, holdTaps: new Set() }),
    disarm: () => set({ phase: "idle", ...fresh, holdTaps: new Set() }),
    begin: (time, fromShowStart, held = false) =>
        set({
            phase: "tapping",
            ...fresh,
            holdTaps: held ? new Set([0]) : new Set(),
            taps: [time],
            fromShowStart,
        }),
    tap: (time) => {
        const { taps, phase } = get();
        if (phase !== "tapping") return;
        const last = taps[taps.length - 1];
        // a loop went round, or the playhead jumped back: a new take from here
        if (last !== undefined && time < last - WENT_BACK) {
            set({ ...fresh, holdTaps: new Set(), taps: [time] });
            return;
        }
        // a key bounce (or a press on top of Play), not a count
        if (last !== undefined && time - last < BOUNCE) {
            get().ignore("tooClose");
            return;
        }
        set({ taps: [...taps, time] });
    },
    hold: (time) => {
        const { taps, phase, holdTaps } = get();
        if (phase !== "tapping" || taps.length === 0) return;
        set(holdAt(taps, holdTaps, time));
    },
    stop: () => {
        const { phase, taps } = get();
        if (phase !== "tapping") return;
        set(
            taps.length >= 3
                ? { phase: "review" }
                : { phase: "armed", ...fresh, holdTaps: new Set() },
        );
    },
    discard: () => set({ phase: "armed", ...fresh, holdTaps: new Set() }),
    ignore: (why) => set((s) => ({ ignored: s.ignored + 1, ignoredWhy: why })),
    setPlayIs: (playIs) => {
        remember(PLAY_KEY, playIs);
        set({ playIs });
    },
    setTab: (tab) => {
        remember(TAB_KEY, tab);
        set({ tab });
    },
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
