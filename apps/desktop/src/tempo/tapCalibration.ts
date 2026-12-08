/**
 * Tap along's calibration (fork #1555; owner, 2026-12-08: measured, not nudged by hand): the app
 * plays steady clicks and you tap along. How late your taps land after the clicks, as you hear
 * them, is your tap timing: every take's taps move that much earlier.
 *
 * It measures what the playback clock can't: how a person taps, and output delay the browser
 * doesn't report (Bluetooth). What the browser does report (`baseLatency`, `outputLatency`) is
 * taken off here as it is when tapping along, so it isn't counted twice.
 */

/** Clicks per calibration, the first few only to settle into the beat */
export const CALIBRATION_CLICKS = 16;
const SETTLE_CLICKS = 4;
/**
 * Seconds between clicks (♩60): far enough apart that a tap up to `ON_CLICK` late still matches
 * its own click, not the next one. Bluetooth alone can add 100–200 ms the browser doesn't report
 */
export const CLICK_GAP = 1;
/** Taps further than this from any click (s) aren't on it */
const ON_CLICK = 0.45;
/** Taps needed to trust the result */
export const CALIBRATION_MIN_TAPS = 8;

/**
 * How late the taps are (ms, positive = late), from taps and the clicks they followed, both as
 * performance.now() times of when they were pressed and heard. The median, so one stray tap
 * doesn't move it; null when too few taps were on a click.
 */
export function tapLag(
    taps: readonly number[],
    clicks: readonly number[],
): number | null {
    const offsets: number[] = [];
    for (const tap of taps) {
        let best = Infinity;
        for (let i = SETTLE_CLICKS; i < clicks.length; i++) {
            const d = tap - clicks[i]!;
            if (Math.abs(d) < Math.abs(best)) best = d;
        }
        if (Math.abs(best) <= ON_CLICK * 1000) offsets.push(best);
    }
    if (offsets.length < CALIBRATION_MIN_TAPS) return null;
    offsets.sort((a, b) => a - b);
    const mid = offsets.length / 2;
    const median =
        offsets.length % 2
            ? offsets[Math.floor(mid)]!
            : (offsets[mid - 1]! + offsets[mid]!) / 2;
    return Math.round(median);
}

/** A calibration running: its clicks are scheduled; taps are collected until it ends */
export interface Calibration {
    /** A tap, as performance.now() when the key or button went down */
    tap: (pressedAt: number) => void;
    /** Stop early: no result */
    cancel: () => void;
}

/**
 * Play the clicks and collect taps. `onTap` hears each tap counted; `onDone` gets the lag (ms),
 * or null when there weren't enough taps on the clicks.
 */
export function startCalibration(handlers: {
    onTap: (count: number) => void;
    onDone: (lagMs: number | null) => void;
}): Calibration {
    const context = new AudioContext();
    void context.resume();
    const start = context.currentTime + 0.5;
    const clickTimes: number[] = [];
    for (let i = 0; i < CALIBRATION_CLICKS; i++) {
        const at = start + i * CLICK_GAP;
        clickTimes.push(at);
        const osc = context.createOscillator();
        const gain = context.createGain();
        osc.frequency.value = i < SETTLE_CLICKS ? 880 : 1320;
        gain.gain.setValueAtTime(0.4, at);
        gain.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
        osc.connect(gain).connect(context.destination);
        osc.start(at);
        osc.stop(at + 0.06);
    }
    const taps: number[] = [];
    let finished = false;
    /** When each click is heard, on the performance.now() clock */
    const heardClicks = () => {
        const perfNow = performance.now();
        const output =
            (context.baseLatency || 0) + (context.outputLatency || 0);
        return clickTimes.map(
            (t) => perfNow + (t - context.currentTime + output) * 1000,
        );
    };
    const finish = (report: boolean) => {
        if (finished) return;
        finished = true;
        const lag = report ? tapLag(taps, heardClicks()) : null;
        void context.close();
        if (report) handlers.onDone(lag);
    };
    const end = start + CALIBRATION_CLICKS * CLICK_GAP + 0.3;
    const timer = window.setTimeout(
        () => finish(true),
        (end - context.currentTime) * 1000,
    );
    return {
        tap: (pressedAt) => {
            if (finished) return;
            taps.push(pressedAt);
            handlers.onTap(taps.length);
        },
        cancel: () => {
            window.clearTimeout(timer);
            finish(false);
        },
    };
}
