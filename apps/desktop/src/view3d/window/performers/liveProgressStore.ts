/**
 * How far the 3D View has got building direction changes for this show
 * (`LiveChanges.progress`), for the overlay: a ring on the settings button
 * while they build, and the count in Settings > Performers. Until a change
 * is built, or when it can't be, its performers swap into the new direction
 * on the count (`planner.ts`, crossfade).
 */
import { create } from "zustand";
import type { LiveProgress } from "./marchers/liveChange";

/** No changes asked for: no ring, no count. */
export const NO_LIVE_PROGRESS: LiveProgress = Object.freeze({
    built: 0,
    waiting: 0,
    failed: 0,
    noRoom: 0,
});

export const useLiveProgressStore = create<LiveProgress>(() => ({
    ...NO_LIVE_PROGRESS,
}));

export function publishLiveProgress(p: LiveProgress): void {
    const s = useLiveProgressStore.getState();
    if (
        s.built !== p.built ||
        s.waiting !== p.waiting ||
        s.failed !== p.failed ||
        s.noRoom !== p.noRoom
    )
        useLiveProgressStore.setState(p);
}

/** Every change the show asked for: built, to build, or swapping for good. */
export const liveTotal = (p: LiveProgress) =>
    p.built + p.waiting + p.failed + p.noRoom;
