/**
 * The seams between the parts of the collaboration client (ADR 0026). Written first so the
 * engine, the desktop UI and the convergence harness can be built in parallel; change it only
 * with all three in mind.
 *
 * - `@openmarch/collab` (packages/collab): protocol types, the referee, its transports.
 * - The engine (src/collab/engine): the client state machine of ADR 0026 §5–§9. No React, no
 *   Electron, no DOM: it runs in the app and headless in the harness.
 * - The host (`CollabHost`): everything that touches this client's show. The app's host talks to
 *   the open show through the renderer's db; the harness's host uses a node:sqlite database.
 * - The transport (`CollabTransport`): a WebSocket in the app, an in-process pipe in the harness.
 */

import type { CommentOp, SessionComment } from "@openmarch/collab";

/** An entry as the protocol carries it (mirrors `SubmittedEntry` in @openmarch/collab) */
export type EntryPayload =
    | {
          kind: "command";
          command: { id: string; params: unknown; context?: unknown };
      }
    | { kind: "undo"; targetSeq: number; expectGroup: number }
    | { kind: "redo"; targetSeq: number; expectGroup: number }
    | { kind: "replace"; byteHash: string; checksum: string }
    | {
          kind: "changes";
          label: string;
          changes: [string, string][];
          sequences: [string, number][];
          history?: "undo" | "redo";
      };

/** What one edit changed, as a host captured it (`electron/database/showChanges.ts`) */
export interface HostCapturedChanges {
    readonly changes: [string, string][];
    readonly sequences: [string, number][];
    /** The id counters as they were before the edit, to take it back */
    readonly sequencesBefore: [string, number | null][];
}

/** What running one entry on this client's show did (ADR 0026 §5) */
export type RunOutcome =
    /** It wrote one step; `group` is the undo group it made */
    | {
          readonly kind: "applied";
          readonly group: number | null;
          readonly commandOutcome?: unknown;
      }
    /** Its own checks refused it, or it changed nothing: a no-op on every client */
    | {
          readonly kind: "noop";
          readonly reason: string;
          readonly commandOutcome?: unknown;
      }
    /** Anything else (a throw, internal_error, two transactions): this client may differ */
    | {
          readonly kind: "failed";
          readonly error: unknown;
          readonly commandOutcome?: unknown;
      };
// `commandOutcome`: in-process only, never sent: the host's own result of a command run
// (`runCommand`'s CommandOutcome in the app), which the engine hands back to the sender's caller
// from `submitCommand` so the person's surface can say it as it always has.

/**
 * Everything the engine needs from the show it runs on. Every method is called with the engine's
 * session lock held (ADR 0026 §5.1); the host must not take it again.
 */
export interface CollabHost {
    /** Runs a command entry as surface `session` in one transactionWithHistory */
    runCommand(command: {
        id: string;
        params: unknown;
        context?: unknown;
    }): Promise<RunOutcome>;
    /** Undo / redo of the top group, only if it equals `expectGroup` (else a no-op) */
    runHistory(
        action: "undo" | "redo",
        expectGroup: number,
    ): Promise<RunOutcome>;
    /**
     * Replaces the whole show with these bytes (a snapshot or an ordered replace). Afterwards
     * `checksum()` must equal the checksum of the bytes as given: no open-time writes that touch
     * the authored tables or the undo and redo stacks (the app's open-time data moves, undo
     * trigger setup and default rows must be skipped, or leave no trace the checksum sees). The
     * engine checks this after every load and reports a mismatch (ADR 0026 §7).
     */
    loadShow(bytes: Uint8Array): Promise<void>;
    /** The whole show as bytes (VACUUM INTO), for a snapshot or a replace */
    copyShow(): Promise<Uint8Array>;
    /** ADR 0026 §8 checksum of the show as it is now */
    checksum(): Promise<string>;
    /** Top group of the undo and redo stacks (for offering Undo/Redo) */
    historyTops(): Promise<{ undo: number | null; redo: number | null }>;
    /**
     * Row changes (council 2's verdict). A host that has all four sends each finished edit as
     * its row changes instead of a whole show; its `checksum()` then leaves each client's own
     * undo and redo stacks out, since they no longer match between clients.
     *
     * `captureStart` begins recording the row changes of the show's own tables; `captureEnd`
     * stops and returns them (null: nothing changed).
     */
    captureStart?(): Promise<void>;
    captureEnd?(): Promise<HostCapturedChanges | null>;
    /**
     * Applies another client's changes in one transaction and refreshes what reads the show,
     * without loading it again. Throws when they don't fit this show.
     */
    applyChanges?(changes: {
        readonly changes: [string, string][];
        readonly sequences: [string, number][];
    }): Promise<void>;
    /** Puts id counters back (a rewound edit's `sequencesBefore`) */
    restoreSequences?(
        sequences: readonly (readonly [string, number | null])[],
    ): Promise<void>;
}

/** The engine's view of the network (one session, one socket) */
export interface CollabTransport {
    send(message: unknown): void;
    onMessage(listener: (message: unknown) => void): () => void;
    onClose(listener: (code: number, reason: string) => void): () => void;
    /** HTTP: download a snapshot (by seq) */
    getSnapshot(seq: number): Promise<Uint8Array>;
    /** HTTP: upload a snapshot the referee asked for */
    putSnapshot(seq: number, bytes: Uint8Array): Promise<void>;
    /** HTTP: upload the file of a replace */
    putUpload(clientSeq: number, bytes: Uint8Array): Promise<void>;
    close(): void;
}

/** What the UI shows about the session */
export interface CollabStatus {
    readonly phase:
        | "connecting"
        | "joining" // downloading the snapshot and catching up
        | "live"
        | "reloading" // ADR 0026 §5.2: editing blocked
        | "reconnecting"
        | "ended"; // refused, session gone, or left
    readonly confirmed: number;
    readonly head: number;
    readonly pending: number;
    /** Why it ended, as the protocol's refusal code, when it did */
    readonly endedBecause?: string;
    readonly canUndo: boolean;
    readonly canRedo: boolean;
}

/** One person in the session, for the presence UI */
export interface CollabMember {
    readonly clientId: string;
    readonly name: string;
    readonly color: number;
    readonly connected: boolean;
    readonly isMe: boolean;
    /** What they joined to do; absent means `edit` (a watcher is `watch`) */
    readonly role?: "edit" | "watch";
    /** Their newest presence state (shape: src/collab/presence.ts), or undefined */
    readonly presence?: unknown;
}

/** Notices the person should see (a toast), in protocol terms; the UI writes the words */
export type CollabNotice =
    | { kind: "rejected"; code: string; label: string }
    | { kind: "refused"; reason: string; label: string } // own command refused when it ran
    | { kind: "reloaded"; because: "reordered" | "diverged" | "replace" }
    // An own edit lost a race and couldn't be run again: it was taken back, do it again
    | { kind: "redo_needed"; because: "counts_changed"; label: string }
    | { kind: "ended"; code: string };

/** The engine, as the app and the harness use it */
export interface CollabEngineApi {
    /** Joins: downloads the snapshot, catches up, goes live */
    start(): Promise<void>;
    /**
     * A local command edit: the engine round-trips the params through JSON, runs the entry under
     * the session lock with the host, and submits it. Resolves with the run's outcome. Refused
     * (not sent) while reloading or while a replace is in flight.
     */
    submitCommand(command: {
        id: string;
        params: unknown;
        context?: unknown;
    }): Promise<RunOutcome | { kind: "blocked"; reason: string }>;
    /**
     * A local edit that isn't a command (ADR 0026 §9): `write` runs the edit on the show under the
     * session lock; the engine then copies the show and submits a replace.
     */
    submitReplace(
        write: () => Promise<void>,
    ): Promise<{ kind: "sent" } | { kind: "blocked"; reason: string }>;
    /**
     * A local edit that isn't a command, as its row changes: `write` runs on the show under the
     * session lock while the host captures what it changes; the engine submits that. If someone
     * else's entry got in first, the engine takes the edit back, applies theirs, runs `write`
     * again and resends. Falls back to `submitReplace` on a host that can't capture.
     */
    submitEdit(
        write: () => Promise<void>,
        label?: string,
    ): Promise<{ kind: "sent" } | { kind: "blocked"; reason: string }>;
    undo(): Promise<void>;
    redo(): Promise<void>;
    /** Sends this client's presence (throttled by the engine to ≤ 30/s, newest wins) */
    setPresence(state: unknown): void;
    leave(): void;
    status(): CollabStatus;
    members(): readonly CollabMember[];
    subscribe(listener: () => void): () => void;
    onNotice(listener: (notice: CollabNotice) => void): () => void;
    /** Runs `fn` under the session lock (for the harness and for snapshots of state) */
    withLock<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Comments on the session (council-3 comments track): session data the referee keeps beside the
 * log, never ordered or in a checksum. Every member may comment; an edit role doesn't gate it.
 */
export interface CollabCommentsApi {
    /** Every comment the referee has sent, oldest first (resolved ones too) */
    comments(): readonly SessionComment[];
    /**
     * Sends a comment op; the change shows when the referee broadcasts it back. "offline" while
     * the socket is down (nothing is queued), "ended" after the session ended.
     */
    sendComment(op: CommentOp): "sent" | "offline" | "ended";
    /** The referee refused one of this client's comment ops */
    onCommentRefused(
        listener: (refusal: { commentId: string; code: string }) => void,
    ): () => void;
}
