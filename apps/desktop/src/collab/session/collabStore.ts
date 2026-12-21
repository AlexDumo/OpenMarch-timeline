import { create } from "zustand";
import type {
    CollabEngineApi,
    CollabMember,
    CollabStatus,
} from "../engine/contract";
import type { CollabSessionInfo } from "./ipc";

/**
 * What the collaboration UI shows (ADR 0026): the setting, the session the open show belongs to,
 * the engine's status and members, and which dialog is open. Empty, and read by nothing that runs
 * per edit, while the setting is off and no session is open.
 */

/** A session's status before its engine says anything: nothing to undo or redo yet */
export const INITIAL_SESSION_STATUS: CollabStatus = {
    phase: "connecting",
    confirmed: 0,
    head: 0,
    pending: 0,
    canUndo: false,
    canRedo: false,
};

export type CollabDialog = "make" | "join" | "invite" | null;

interface CollabState {
    /** Settings > Experimental > Collaboration */
    readonly enabled: boolean;
    readonly serverUrl: string;
    readonly userName: string;
    /** The session the open show belongs to, as main keeps it */
    readonly session: CollabSessionInfo | null;
    readonly engine: CollabEngineApi | null;
    readonly status: CollabStatus | null;
    readonly members: readonly CollabMember[];
    readonly dialog: CollabDialog;
    setSettings(next: {
        enabled?: boolean;
        serverUrl?: string;
        userName?: string;
    }): void;
    setSession(
        session: CollabSessionInfo | null,
        engine: CollabEngineApi | null,
    ): void;
    setEngineState(
        status: CollabStatus | null,
        members: readonly CollabMember[],
    ): void;
    openDialog(dialog: CollabDialog): void;
}

export const useCollabStore = create<CollabState>((set) => ({
    enabled: false,
    serverUrl: "",
    userName: "",
    session: null,
    engine: null,
    status: null,
    members: [],
    dialog: null,
    setSettings: (next) => set(next),
    setSession: (session, engine) =>
        set({ session, engine, status: null, members: [] }),
    setEngineState: (status, members) => set({ status, members }),
    openDialog: (dialog) => set({ dialog }),
}));
