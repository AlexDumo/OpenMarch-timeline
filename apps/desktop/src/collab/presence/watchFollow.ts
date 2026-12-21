import { useEffect } from "react";
import { create } from "zustand";
import { mainWriterOf } from "@/collab/session/watchMode";
import {
    canFollow,
    getFollowing,
    setFollowing,
    useFollowStore,
} from "./follow";
import type { PresencePerson, PresenceRoster } from "./presenceRoster";

/**
 * A watcher follows the main writer by default (the session's creator, or the first editor
 * present): when they join, and again whenever the writer they followed leaves and another is
 * there. Their own input ends following as it does for anyone (`follow.ts`); after that it stays
 * off until they press "Follow Alex" in the watch bar.
 */
interface WatchFollowState {
    /** The watcher stopped following on purpose (scrolled, clicked a page, pressed Stop) */
    readonly released: boolean;
}

export const useWatchFollowStore = create<WatchFollowState>(() => ({
    released: false,
}));

/** Whether I joined this session to watch */
export const iWatch = (people: readonly PresencePerson[]): boolean =>
    people.some((p) => p.isMe && p.role === "watch");

/** The step that keeps a watcher on the writer: who to follow now, or null to leave it */
export function watchFollowTarget(
    people: readonly PresencePerson[],
    following: string | null,
    released: boolean,
): string | null {
    if (!iWatch(people) || released || following !== null) return null;
    return mainWriterOf(people)?.clientId ?? null;
}

/**
 * Whether following `was` just ended by the watcher's own doing: the person is still there to
 * follow (when they leave or drop out, following ends without anyone choosing it)
 */
export function endedByWatcher(
    people: readonly PresencePerson[],
    was: string,
): boolean {
    const person = people.find((p) => p.clientId === was);
    return person !== undefined && canFollow(person);
}

/** "Follow Alex": back to following the writer, and on by default again */
export function followWriter(roster: PresenceRoster): void {
    useWatchFollowStore.setState({ released: false });
    const writer = mainWriterOf(roster.people());
    if (writer) setFollowing(writer.clientId);
}

/** Carries out the rules above while a session is live. Does nothing for an editor */
export function useWatchFollow(roster: PresenceRoster): void {
    useEffect(() => {
        useWatchFollowStore.setState({ released: false });
        const reconcile = () => {
            const target = watchFollowTarget(
                roster.people(),
                getFollowing(),
                useWatchFollowStore.getState().released,
            );
            if (target !== null) setFollowing(target);
        };
        const offFollow = useFollowStore.subscribe((state, previous) => {
            if (
                previous.following !== null &&
                state.following === null &&
                iWatch(roster.people()) &&
                endedByWatcher(roster.people(), previous.following)
            )
                useWatchFollowStore.setState({ released: true });
            reconcile();
        });
        const offRoster = roster.subscribe(reconcile);
        reconcile();
        return () => {
            offFollow();
            offRoster();
        };
    }, [roster]);
}
