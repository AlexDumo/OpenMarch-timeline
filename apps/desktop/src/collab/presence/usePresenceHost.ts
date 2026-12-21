import { useEffect, useRef, type RefObject } from "react";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { useSelectedMarchersStore } from "@/stores/SelectedMarchersStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { useFieldViewStore } from "@/field/three/fieldView";
import type { CountClock } from "@/timeline/countGrid";
import type { FlagPage } from "@/timeline/timelinePlayhead";
import {
    jumpTimelinePlayback,
    pauseTimelinePlayback,
    startTimelinePlayOn,
} from "@/timeline/timelineTransport";
import {
    createActivityTracker,
    createPresencePublisher,
} from "./presencePublisher";
import {
    localFieldPointer,
    localPlayhead,
    samplePresence,
} from "./localPresence";
import {
    endsFollowing,
    followLost,
    followStep,
    getFollowing,
    setFollowing,
    useFollowStore,
} from "./follow";
import { remotePlayheadBeat } from "./remotePlayhead";
import { useWatchFollow } from "./watchFollow";
import { useClaimsStore, watchBusy } from "@/collab/claims/claimsStore";
import type { PresenceEngine, PresenceRoster } from "./presenceRoster";

/** How often following checks your timeline against theirs, besides on every change */
const FOLLOW_CHECK_MS = 400;
/** After following starts or moves playback, it lets it run this long before correcting it again */
const FOLLOW_SETTLE_MS = 750;

/**
 * Runs presence for a live session: sends this person's state (`createPresencePublisher`) and
 * carries out following (`follow.ts`). Mounted once, with the facepile, only while a session is
 * connected.
 */
export function usePresenceHost(
    engine: PresenceEngine,
    roster: PresenceRoster,
): void {
    const timing = useTimingObjects();
    const clockRef = useRef<CountClock | null>(null);
    const pagesRef = useRef<readonly FlagPage[]>([]);
    clockRef.current = timing.beats.length > 0 ? timing.countGrid : null;
    pagesRef.current = timing.pages;
    const changedRef = useRef<() => void>(() => {});
    usePublishPresence(engine, clockRef, pagesRef, changedRef);
    useFollowEnding(roster);
    useFollowTimeline(roster, clockRef);
    // A watcher follows the main writer by default
    useWatchFollow(roster);
    // Someone else changing the timing dims the field and holds edits (collab/claims)
    useEffect(() => watchBusy(roster), [roster]);

    // A new tempo map or page list can change the page you're on
    useEffect(() => {
        changedRef.current();
    }, [timing.pages, timing.countGrid]);
}

/** Sends this person's state on every change (`createPresencePublisher`) */
function usePublishPresence(
    engine: PresenceEngine,
    clockRef: RefObject<CountClock | null>,
    pagesRef: RefObject<readonly FlagPage[]>,
    changedRef: RefObject<() => void>,
) {
    useEffect(() => {
        const activity = createActivityTracker({
            onChange: () => publisher.changed(),
            hidden: document.hidden,
        });
        const publisher = createPresencePublisher({
            sample: () =>
                samplePresence({
                    clock: clockRef.current,
                    pages: pagesRef.current,
                    activity: activity.activity(),
                    following: getFollowing(),
                }),
            send: (state) => engine.setPresence(state),
        });
        const changed = () => publisher.changed();
        changedRef.current = changed;
        const unsubscribe = [
            useTimelineSelectionStore.subscribe(changed),
            useIsPlayingStore.subscribe(changed),
            useSelectedMarchersStore.subscribe(changed),
            useFieldViewStore.subscribe(changed),
            useFollowStore.subscribe(changed),
            localFieldPointer.subscribe(changed),
            useClaimsStore.subscribe(changed),
        ];
        const onInput = () => activity.input();
        const onVisibility = () => activity.setHidden(document.hidden);
        const inputs = ["pointermove", "pointerdown", "keydown", "wheel"];
        for (const type of inputs)
            window.addEventListener(type, onInput, {
                capture: true,
                passive: true,
            });
        document.addEventListener("visibilitychange", onVisibility);
        publisher.changed();
        return () => {
            changedRef.current = () => {};
            unsubscribe.forEach((off) => off());
            for (const type of inputs)
                window.removeEventListener(type, onInput, { capture: true });
            document.removeEventListener("visibilitychange", onVisibility);
            activity.dispose();
            publisher.dispose();
        };
    }, [engine, clockRef, pagesRef, changedRef]);
}

/** Your own input ends following, and so does their leaving */
function useFollowEnding(roster: PresenceRoster) {
    useEffect(() => {
        const onInput = (event: Event) => {
            if (getFollowing() !== null && endsFollowing(event))
                setFollowing(null);
        };
        const inputs = ["pointerdown", "wheel", "keydown"];
        for (const type of inputs)
            window.addEventListener(type, onInput, {
                capture: true,
                passive: true,
            });
        const checkLost = () => {
            if (followLost(getFollowing(), roster.people())) setFollowing(null);
        };
        const offRoster = roster.subscribe(checkLost);
        checkLost();
        return () => {
            for (const type of inputs)
                window.removeEventListener(type, onInput, { capture: true });
            offRoster();
            // Leaving the session ends following
            setFollowing(null);
        };
    }, [roster]);
}

/** While you follow someone, your timeline and playback go where theirs are */
function useFollowTimeline(
    roster: PresenceRoster,
    clockRef: RefObject<CountClock | null>,
) {
    useEffect(() => {
        let timer = 0;
        /** When following last started or moved playback: the audio takes a moment to start */
        let movedAt = -Infinity;
        const reconcile = () => {
            const following = getFollowing();
            if (following === null) return;
            const person = roster
                .people()
                .find((p) => p.clientId === following);
            const presence = person?.presence;
            if (!person || !presence) return;
            const clock = clockRef.current;
            const theirs = {
                playing: presence.playing,
                beat: remotePlayheadBeat(
                    presence,
                    person.receivedAt,
                    performance.now(),
                    clock,
                ),
            };
            const step = followStep(theirs, localPlayhead(clock));
            const setIsPlaying = useIsPlayingStore.getState().setIsPlaying;
            const timeline = useTimelineSelectionStore.getState();
            switch (step.kind) {
                case "seek": {
                    if (timeline.isolation) timeline.exitIsolation();
                    const range = presence.range;
                    // Their edit window when it ends at their playhead, else their beat
                    if (
                        range &&
                        Math.abs(range.end - step.beat) < 1e-6 &&
                        range.start < step.beat
                    )
                        timeline.selectRange(range.start, range.end);
                    else timeline.seek(step.beat);
                    break;
                }
                case "play":
                    if (timeline.isolation) timeline.exitIsolation();
                    startTimelinePlayOn(setIsPlaying, step.beat);
                    movedAt = performance.now();
                    break;
                case "jump":
                    if (performance.now() - movedAt < FOLLOW_SETTLE_MS) break;
                    if (clock) jumpTimelinePlayback(clock, step.beat);
                    movedAt = performance.now();
                    break;
                case "stop":
                    pauseTimelinePlayback(setIsPlaying);
                    break;
                case "none":
                    break;
            }
        };
        // After the pause lands (the playback driver writes the window then), not before it
        const later = () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(reconcile, 120);
        };
        const offRoster = roster.subscribe(reconcile);
        const offFollow = useFollowStore.subscribe(reconcile);
        const offPlaying = useIsPlayingStore.subscribe(later);
        const interval = window.setInterval(reconcile, FOLLOW_CHECK_MS);
        return () => {
            offRoster();
            offFollow();
            offPlaying();
            window.clearInterval(interval);
            window.clearTimeout(timer);
        };
    }, [roster, clockRef]);
}
