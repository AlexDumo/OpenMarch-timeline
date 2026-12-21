/**
 * Message shapes of the collaboration protocol, exactly as ADR 0026 §4 gives them. Nothing here
 * knows the show's schema: commands are opaque `{ id, params, context }` and presence is opaque.
 */

export const PROTOCOL_VERSION = 1 as const;

/** Largest socket message either side accepts (ADR 0026 §2) */
export const MAX_MESSAGE_BYTES = 1024 * 1024;
/** Largest presence state (ADR 0026 §10) */
export const MAX_PRESENCE_BYTES = 8 * 1024;
/** Presence messages a client may send per second (ADR 0026 §10) */
export const MAX_PRESENCE_PER_SECOND = 30;
/** Entries per catch-up page (ADR 0026 §4) */
export const CATCH_UP_PAGE = 200;
/** Checkpoints are every seq divisible by this (ADR 0026 §8) */
export const CHECKPOINT_EVERY = 50;
/** The referee asks for a snapshot after this many entries (ADR 0026 §7) */
export const SNAPSHOT_EVERY = 200;
/** Idle delay after last entry before requesting a snapshot if enough entries accumulated (ADR 0026 §7) */
export const SNAPSHOT_IDLE_MS = 30_000;
/** Minimum entries since newest snapshot for the idle snapshot trigger (ADR 0026 §7) */
export const SNAPSHOT_IDLE_MIN_ENTRIES = 20;
/** Minimum retention hold after a snapshot is named in welcome or catchUpFromSnapshot (ADR 0026 §7) */
export const SNAPSHOT_HOLD_MS = 5 * 60_000;
/** Time before unreferenced replace uploads are deleted (ADR 0026 §2) */
export const UPLOAD_TTL_MS = 10 * 60_000;
/** Maximum chunk size when storing snapshot/upload bytes (ADR 0026 §12) */
export const MAX_CHUNK_BYTES = 1024 * 1024;
/** How often the referee sends `head` (ADR 0026 §2) */
export const HEAD_INTERVAL_MS = 10_000;

/** Socket close codes after a `refused` (ADR 0026 §4); a client never reconnects after one */
export const CLOSE_CODES = {
    bad_token: 4001,
    version_mismatch: 4002,
    protocol_mismatch: 4003,
    session_not_found: 4004,
    session_full: 4005,
} as const;

export type SubmittedEntry =
    | {
          kind: "command";
          command: { id: string; params: unknown; context?: unknown };
      }
    | { kind: "undo"; targetSeq: number; expectGroup: number }
    | { kind: "redo"; targetSeq: number; expectGroup: number }
    | { kind: "replace"; byteHash: string; checksum: string }
    | ChangesEntry;

/**
 * The row changes of one finished edit (council 2's verdict, step 1): SQLite changesets of the
 * show's own tables, one per table, base64. Opaque to the referee, which only applies the
 * compare-and-swap rule: accepted when no other client's entry came after `baseSeq`.
 */
export interface ChangesEntry {
    kind: "changes";
    /** What the edit is called, for the log and for notices */
    label: string;
    /** `[table, base64 changeset]`, in the order to apply them */
    changes: [string, string][];
    /** `sqlite_sequence` rows the edit moved, as `[table, seq]` */
    sequences: [string, number][];
    /** Set when the edit was the sender's own undo or redo */
    history?: "undo" | "redo";
}

export interface OrderedEntry {
    seq: number;
    clientId: string;
    clientSeq: number;
    user: { name: string };
    /** Referee's clock, ms since epoch: display only, never read by a command */
    at: number;
    entry: SubmittedEntry;
}

/**
 * What a member joined to do: `edit` (the default when a join names none) or `watch` (a watch-only
 * seat: the referee sends it everything but numbers none of its entries). Chosen at join and
 * reported by the client; there are no accounts behind it.
 */
export type MemberRole = "edit" | "watch";

export interface Member {
    clientId: string;
    user: { name: string };
    color: number;
    joinedAt: number;
    connected: boolean;
    /** Absent means `edit` */
    role?: MemberRole;
}

export interface SnapshotRef {
    seq: number;
    checksum: string;
    byteHash: string;
    size: number;
}

export type ClientMessage =
    | {
          type: "join";
          v: 1;
          clientId: string;
          appVersion: string;
          fileVersion: string;
          user: { name: string };
          /** Absent means `edit` */
          role?: MemberRole;
      }
    | {
          type: "submit";
          v: 1;
          clientSeq: number;
          baseSeq: number;
          entry: SubmittedEntry;
      }
    | { type: "catchUp"; v: 1; fromSeq: number }
    | { type: "checksum"; v: 1; seq: number; checksum: string }
    | {
          type: "snapshotUploaded";
          v: 1;
          seq: number;
          checksum: string;
          byteHash: string;
      }
    | { type: "presence"; v: 1; state: unknown }
    | { type: "comment"; v: 1; op: CommentOp }
    | { type: "leave"; v: 1 };

export type RefusalCode = keyof typeof CLOSE_CODES;

export type RejectionCode =
    | "stale_base"
    | "not_newest_step"
    | "unknown_upload"
    | "out_of_order"
    | "too_large"
    | "rate_limited"
    | "malformed"
    /** The submitter joined as a watcher: it may not edit */
    | "watch_only";

export type ServerMessage =
    | {
          type: "welcome";
          clientId: string;
          color: number;
          session: {
              sessionId: string;
              appVersion: string;
              fileVersion: string;
              showName: string;
          };
          head: number;
          snapshot: SnapshotRef;
          lastClientSeq: number;
          members: Member[];
          presence: { clientId: string; state: unknown }[];
          /** The session's comments (absent from a referee without comments) */
          comments?: SessionComment[];
      }
    | {
          type: "refused";
          code: RefusalCode;
          message: string;
          required?: { appVersion: string; fileVersion: string };
      }
    | { type: "ordered"; entry: OrderedEntry }
    | {
          type: "rejected";
          clientSeq: number;
          code: RejectionCode;
          message: string;
      }
    | {
          type: "catchUp";
          entries: OrderedEntry[];
          head: number;
          more: boolean;
      }
    | { type: "catchUpFromSnapshot"; snapshot: SnapshotRef }
    | { type: "head"; head: number }
    | { type: "snapshotRequest"; seq: number }
    | { type: "reload"; reason: "diverged"; seq: number }
    | { type: "replaceRequest"; seq: number; reason: "diverged" }
    | { type: "members"; members: Member[] }
    | { type: "presence"; clientId: string; state: unknown }
    /** A comment was added or changed: the whole comment, newest state */
    | { type: "comment"; comment: SessionComment }
    | { type: "commentDeleted"; commentId: string }
    /** Only to the sender: its comment op was refused and changed nothing */
    | {
          type: "commentRefused";
          commentId: string;
          code: CommentRefusalCode;
          message: string;
      }
    | {
          type: "error";
          code: "malformed" | "too_large" | "rate_limited";
          message: string;
      };

/*
 * Comments (council-3 comments track). Session data kept by the referee beside the ordered log:
 * never ordered, never part of a snapshot or a checksum, never in the show file. Every member may
 * comment, whatever a role lets them edit. The anchor (page, count, point, performers) is opaque
 * to the referee, like presence: it only checks its size.
 */

/** Most comments one session keeps */
export const MAX_COMMENTS = 500;
/** Most characters in a comment's or a reply's text */
export const MAX_COMMENT_TEXT = 4000;
/** Most replies under one comment */
export const MAX_COMMENT_REPLIES = 200;
/** Largest anchor (JSON bytes) */
export const MAX_COMMENT_ANCHOR_BYTES = 2 * 1024;
/** Most strokes in one comment's drawing, and most numbers (x, y pairs) in all of them */
export const MAX_COMMENT_STROKES = 50;
export const MAX_COMMENT_POINTS = 8000;

/** One freehand pen stroke, in field units: x0, y0, x1, y1, … */
export interface CommentStroke {
    points: number[];
}

/** Who wrote or resolved something, as they were when they did */
export interface CommentAuthor {
    clientId: string;
    name: string;
    color: number;
}

export interface CommentReply {
    id: string;
    author: CommentAuthor;
    /** Referee's clock, ms since epoch */
    at: number;
    text: string;
}

export interface SessionComment {
    /** Made by the author's client (random), so a resent add is recognized */
    id: string;
    author: CommentAuthor;
    /** Referee's clock, ms since epoch */
    at: number;
    /** Where it is pinned, as the client wrote it; the referee never reads it */
    anchor: unknown;
    text: string;
    strokes: CommentStroke[];
    replies: CommentReply[];
    resolved: { by: CommentAuthor; at: number } | null;
}

export type CommentOp =
    | {
          kind: "add";
          id: string;
          anchor: unknown;
          text: string;
          strokes: CommentStroke[];
      }
    | { kind: "reply"; commentId: string; id: string; text: string }
    | { kind: "resolve"; commentId: string }
    | { kind: "reopen"; commentId: string }
    /** Only the comment's author may delete it */
    | { kind: "delete"; commentId: string };

export type CommentRefusalCode =
    | "malformed"
    | "too_large"
    | "too_many"
    | "not_found"
    | "not_author";

/** `POST /sessions` headers (ADR 0026 §3) */
export const CREATE_HEADERS = {
    appVersion: "x-openmarch-app-version",
    fileVersion: "x-openmarch-file-version",
    showName: "x-openmarch-show-name",
    checksum: "x-openmarch-checksum",
} as const;

export interface CreateSessionResponse {
    sessionId: string;
    token: string;
    joinUrl: string;
}
