/**
 * Writes that don't go through `transactionWithHistory`, and so can't be sent as a command or a
 * replacement, are refused in a collaborative session where they start (ADR 0026 §9): show
 * settings, 3D View cameras, music files, flags, imported models and other show assets. See
 * docs/collaboration/write-policy.md, "Writes outside history".
 *
 * No React or UI imports: db-functions call it, and so does the headless harness. The session UI
 * installs the notifier that says "Not available in a collaborative session yet".
 *
 * Its flag is set and cleared together with the engine's write gate (`isSessionActive()` in
 * `db-functions/history.ts`) by `sessionRuntime.ts`. It stays separate so the db-functions that
 * call it don't import `history.ts`.
 */

let active = false;
let notify: ((what: string) => void) | null = null;

/** Set by the session mount while this window's show is a session's */
export function setCollabSessionActive(value: boolean): void {
    active = value;
}

export function collabSessionActive(): boolean {
    return active;
}

/** Installs what tells the person a write was refused; returns the uninstall */
export function setSessionRefusalNotifier(
    next: (what: string) => void,
): () => void {
    notify = next;
    return () => {
        if (notify === next) notify = null;
    };
}

/**
 * True, after telling the person, when a session is active and `what` (a short name, for the log)
 * must not write. Outside a session it is one boolean read.
 */
export function refuseInCollabSession(what: string): boolean {
    if (!active) return false;
    console.warn(`Refused in a collaborative session: ${what}`);
    notify?.(what);
    return true;
}

/** Thrown by a write that was refused in a session, for callers that need to stop */
export class CollabSessionBlockedError extends Error {
    constructor(what: string) {
        super(`Not available in a collaborative session yet: ${what}`);
        this.name = "CollabSessionBlockedError";
    }
}

/** Throws `CollabSessionBlockedError` (after telling the person) when `what` is refused in a session */
export function blockInCollabSession(what: string): void {
    if (refuseInCollabSession(what)) throw new CollabSessionBlockedError(what);
}
