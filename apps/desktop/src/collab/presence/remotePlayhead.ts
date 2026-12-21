import type { CountClock } from "@/timeline/countGrid";
import type { PresenceStateV1 } from "@/collab/presence";

/**
 * Someone else's playhead while they play (PRESENCE-SPEC item 3; ux-precedents rec. 11): we don't
 * stream positions and there is no clock sync. A state says where they were (`time.at`) and that
 * they are playing; from the moment it arrived, their playhead runs on here at their speed, through
 * the show's own tempo map (beats aren't all the same length). They re-send every 500 ms, which
 * corrects any drift.
 */

/**
 * How long a playing playhead runs on without a new state before it holds still: a few missed
 * corrections, not a stalled connection carrying it across the show
 */
export const REMOTE_PLAYHEAD_MAX_RUN_MS = 2000;

/**
 * Where their playhead is now, in spec beats: `time.at` while paused; while playing, `time.at`
 * plus the show time since `receivedAt` (at their `speed`), mapped back to beats by `clock`.
 * Without a clock it stays at `time.at`.
 */
export function remotePlayheadBeat(
    presence: Pick<PresenceStateV1, "time" | "playing" | "speed">,
    receivedAt: number,
    now: number,
    clock: CountClock | null,
): number {
    const at = presence.time.at;
    if (!presence.playing || !clock) return at;
    const elapsedMs = Math.min(
        Math.max(now - receivedAt, 0),
        REMOTE_PLAYHEAD_MAX_RUN_MS,
    );
    const seconds =
        clock.timeAtBeat(at) + (elapsedMs / 1000) * (presence.speed ?? 1);
    const beat = clock.beatAtTime(seconds);
    return Number.isFinite(beat) ? Math.max(beat, at) : at;
}
