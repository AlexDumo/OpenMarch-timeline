import { create } from "zustand";

/**
 * A watch-only seat (a director or instructor who joined to watch, not edit). While it is on,
 * every edit this window tries is refused before it runs, and the person is told why: "You're
 * watching. Ask Alex to let you edit." The referee refuses any edit that still reaches it
 * (`watch_only`), so this is the courtesy, not the guard.
 *
 * No React UI here: the session runtime turns it on, `db-functions` gates, the shortcut registry
 * and the dispatcher read it. The UI installs the notifier that shows the toast.
 */
interface WatchModeState {
    /** This window joined its session to watch */
    readonly watching: boolean;
    /** The main writer's name (the one a watcher follows and asks), when someone edits */
    readonly writerName: string | null;
}

export const useWatchModeStore = create<WatchModeState>(() => ({
    watching: false,
    writerName: null,
}));

let notify: (() => void) | null = null;

/** Turns watch mode on with what tells the person an edit was refused; returns the stop */
export function startWatchMode(notifier: () => void): () => void {
    notify = notifier;
    useWatchModeStore.setState({ watching: true });
    return () => {
        if (notify === notifier) notify = null;
        useWatchModeStore.setState({ watching: false, writerName: null });
    };
}

export const isWatchingOnly = (): boolean =>
    useWatchModeStore.getState().watching;

export const useIsWatchingOnly = (): boolean =>
    useWatchModeStore((state) => state.watching);

export function setWatchedWriter(name: string | null): void {
    if (useWatchModeStore.getState().writerName !== name)
        useWatchModeStore.setState({ writerName: name });
}

/**
 * True, after telling the person, when this window watches and `what` (a short name, for the log)
 * must not write. Outside watch mode it is one boolean read.
 */
export function refuseWhileWatching(what: string): boolean {
    if (!isWatchingOnly()) return false;
    console.warn(`Refused while watching: ${what}`);
    notify?.();
    return true;
}

type Translate = (
    key: string,
    params?: Record<string, string | number>,
) => string;

/** "You're watching. Ask Alex to let you edit." (or without a name when nobody edits) */
export function watchingRefusalText(t: Translate): string {
    const name = useWatchModeStore.getState().writerName;
    return name
        ? t("collab.watch.refusal", { name })
        : t("collab.watch.refusalNoWriter");
}

/**
 * The main writer a watcher follows: the first editor present, in join order (the referee lists
 * members by when they joined, so the session's creator comes first while connected). Never me,
 * never another watcher.
 */
export function mainWriterOf<
    T extends {
        readonly isMe: boolean;
        readonly connected: boolean;
        readonly role?: "edit" | "watch";
    },
>(members: readonly T[]): T | null {
    return (
        members.find((m) => !m.isMe && m.connected && m.role !== "watch") ??
        null
    );
}
