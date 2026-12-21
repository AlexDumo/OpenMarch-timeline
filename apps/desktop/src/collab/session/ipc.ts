/**
 * IPC between the editor window and the main process for collaborative sessions (ADR 0026).
 * Plain TypeScript: main, preload and renderer import it.
 *
 * The socket and every HTTP request live in the main process: the renderer's Content Security
 * Policy allows no outside connections (`src/security/appCsp.ts`), and main only ever talks to
 * the server of the session the person made or joined, so the renderer can't point it elsewhere.
 */

export const COLLAB_CHANNELS = {
    /** invoke → `CollabSessionInfo | null`: the session the open show belongs to */
    state: "collab:state",
    /** invoke → string: the name to offer before the person has chosen one (the OS user's) */
    defaultName: "collab:defaultName",
    /** invoke(serverUrl) → `CollabMakePrepared | CollabFlowError`: copy the show for a session */
    makePrepare: "collab:make:prepare",
    /** invoke(CollabMakeRequest) → `CollabFlowResult`: upload it and switch to the session */
    makeCreate: "collab:make:create",
    /** invoke → number: give up on making one; reopens the person's show */
    makeAbort: "collab:make:abort",
    /** invoke(CollabJoinRequest) → `CollabFlowResult` */
    join: "collab:join",
    /** invoke(bytes) → void: replace the session's show with these bytes, without a reload */
    loadShow: "collab:loadShow",
    /** invoke → Uint8Array: the session's show as bytes */
    copyShow: "collab:copyShow",
    /** invoke → void: start recording the row changes of the show's own tables */
    captureStart: "collab:changes:captureStart",
    /** invoke → `HostCapturedChanges | null`: stop recording; what the edit changed */
    captureEnd: "collab:changes:captureEnd",
    /** invoke(ShowChanges) → void: apply another client's changes, in one transaction */
    applyChanges: "collab:changes:apply",
    /** invoke(sequences) → void: put id counters back (a rewound edit's) */
    restoreSequences: "collab:changes:restoreSequences",
    /** invoke → "saved" | "cancelled" | "failed": Save a copy… */
    saveCopy: "collab:saveCopy",
    /** invoke → void: leave the session and close its show */
    leave: "collab:leave",
    /** invoke(seq) → Uint8Array */
    getSnapshot: "collab:http:getSnapshot",
    /** invoke(seq, bytes) → void */
    putSnapshot: "collab:http:putSnapshot",
    /** invoke(clientSeq, bytes) → void */
    putUpload: "collab:http:putUpload",
    /** invoke → number (socket id): opens a socket to the session's referee */
    socketOpen: "collab:socket:open",
    /** send(id, text) */
    socketSend: "collab:socket:send",
    /** send(id, code, reason) */
    socketClose: "collab:socket:close",
    /** main → renderer: (id, CollabSocketEvent) */
    socketEvent: "collab:socket:event",
} as const;

export type CollabSocketEvent =
    | { readonly kind: "open" }
    | { readonly kind: "message"; readonly text: string }
    | {
          readonly kind: "close";
          readonly code: number;
          readonly reason: string;
      };

/** The session the open show belongs to, as main keeps it (never the token's hash: the token) */
export interface CollabSessionInfo {
    readonly sessionId: string;
    readonly origin: string;
    readonly token: string;
    readonly joinUrl: string;
    /** This app run's id in the session, kept across reconnects (ADR 0026 §1) */
    readonly clientId: string;
    readonly userName: string;
    readonly showName: string;
    readonly appVersion: string;
    /** The session's pinned file version, sent on every `join` */
    readonly fileVersion: string;
    /** This app made the session (the join link is shown once after the switch) */
    readonly madeHere: boolean;
    /** Joined to watch only (absent: to edit). Chosen in Join session, told to the referee */
    readonly watchOnly?: boolean;
}

export interface CollabMakePrepared {
    readonly ok: true;
    readonly showName: string;
    readonly fileVersion: string;
}

export interface CollabMakeRequest {
    readonly serverUrl: string;
    readonly userName: string;
    /** ADR 0026 §8 checksum of the copy main prepared, as the renderer computed it */
    readonly checksum: string;
}

export interface CollabJoinRequest {
    readonly joinUrl: string;
    readonly userName: string;
    /** Joins a watch-only seat; absent or false joins to edit */
    readonly watchOnly?: boolean;
}

/** Why making or joining a session didn't happen; the renderer writes the words */
export type CollabFlowError =
    | { readonly ok: false; readonly kind: "badLink" }
    | { readonly ok: false; readonly kind: "noShow" }
    | { readonly ok: false; readonly kind: "cancelled" }
    | { readonly ok: false; readonly kind: "alreadyInSession" }
    | {
          readonly ok: false;
          readonly kind: "refused";
          /** The protocol's refusal code (`bad_token`, `version_mismatch`, …) */
          readonly code: string;
          readonly required?: {
              readonly appVersion: string;
              readonly fileVersion: string;
          };
          readonly appVersion: string;
      }
    | { readonly ok: false; readonly kind: "network"; readonly message: string }
    | { readonly ok: false; readonly kind: "failed"; readonly message: string };

export type CollabFlowResult = { readonly ok: true } | CollabFlowError;

/** What `saveCopy` did */
export type CollabSaveCopyResult = "saved" | "cancelled" | "failed";
