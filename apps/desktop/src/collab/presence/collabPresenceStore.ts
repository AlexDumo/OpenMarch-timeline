import { create } from "zustand";
import {
    createPresenceRoster,
    type PresenceEngine,
    type PresenceRoster,
} from "./presenceRoster";

/**
 * The collaboration session presence draws, if there is one. The session code connects the
 * engine when a session starts and disconnects it when it ends:
 *
 *     connectCollabPresence(engine); // live
 *     connectCollabPresence(null); // left, ended, or the show closed
 *
 * With no engine connected (no session, or the Collaboration setting off) every presence
 * component renders nothing and runs nothing: they read this store first and stop there.
 */
interface CollabPresenceState {
    readonly engine: PresenceEngine | null;
    /** Everyone in the session, parsed from the engine; null with no engine */
    readonly roster: PresenceRoster | null;
}

export const useCollabPresenceStore = create<CollabPresenceState>(() => ({
    engine: null,
    roster: null,
}));

/**
 * Connects presence to a session's engine, or disconnects it with `null`. Connecting the engine
 * already connected does nothing.
 */
export function connectCollabPresence(engine: PresenceEngine | null): void {
    const current = useCollabPresenceStore.getState();
    if (current.engine === engine) return;
    current.roster?.dispose();
    useCollabPresenceStore.setState({
        engine,
        roster: engine ? createPresenceRoster(engine) : null,
    });
}

/** The session's engine, or null when there is no session */
export const useCollabEngine = (): PresenceEngine | null =>
    useCollabPresenceStore((s) => s.engine);

/** The session's people, or null when there is no session */
export const useCollabRoster = (): PresenceRoster | null =>
    useCollabPresenceStore((s) => s.roster);

/** The roster outside React */
export const getCollabRoster = (): PresenceRoster | null =>
    useCollabPresenceStore.getState().roster;

/*
 * Development only: `window.collabPresenceDemo()` connects a fake session with two people moving
 * about (`FakeCollabEngine`), and `window.collabPresenceDemo(false)` disconnects it. A production
 * build drops this block and the fake engine with it, unless it is built with
 * VITE_COLLAB_PRESENCE_DEMO=1 (for headless screenshots).
 */
if (import.meta.env.DEV || import.meta.env.VITE_COLLAB_PRESENCE_DEMO === "1") {
    if (typeof window !== "undefined") {
        (
            window as unknown as {
                collabPresenceDemo?: (on?: boolean) => Promise<void>;
            }
        ).collabPresenceDemo = async (on = true) => {
            const { startPresenceDemo } = await import("./FakeCollabEngine");
            startPresenceDemo(on);
        };
    }
}
