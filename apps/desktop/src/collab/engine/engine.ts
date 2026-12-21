import {
    CHECKPOINT_EVERY,
    CLOSE_CODES,
    MAX_MESSAGE_BYTES,
    MAX_PRESENCE_BYTES,
    MAX_PRESENCE_PER_SECOND,
    PROTOCOL_VERSION,
    type ClientMessage,
    type CommentOp,
    type Member,
    type SessionComment,
    type OrderedEntry,
    type ServerMessage,
    type SnapshotRef,
    type SubmittedEntry,
} from "@openmarch/collab";
import { byteHash as sha256Hex } from "../checksum";
import { SessionLock } from "./lock";
import type {
    CollabCommentsApi,
    CollabEngineApi,
    CollabHost,
    HostCapturedChanges,
    CollabMember,
    CollabNotice,
    CollabStatus,
    CollabTransport,
    RunOutcome,
} from "./contract";

/**
 * The collaboration client (ADR 0026 §5–§10): one session, one show. It orders nothing itself:
 * it runs the referee's entries in their order, runs the person's own edits at once, and reloads
 * when the two disagree. Pure TypeScript: the show is behind `CollabHost`, the network behind
 * `CollabTransport`, and time behind `EngineClock`, so it runs in the app and headless alike.
 */

/** Time, for presence throttling and reconnect backoff (a fake in tests) */
export interface EngineClock {
    now(): number;
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

export const systemClock: EngineClock = {
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface CollabEngineOptions {
    readonly host: CollabHost;
    /** Opens a new socket to the session (once at start, again on every reconnect) */
    readonly connect: () => CollabTransport;
    /** Random, once per app run and session; kept across reconnects (ADR 0026 §1) */
    readonly clientId: string;
    readonly user: { readonly name: string };
    /**
     * `watch` joins a watch-only seat: every local edit is refused here (`watching`) before it is
     * run or sent, and the referee refuses any that slips through (`watch_only`). Default `edit`
     */
    readonly role?: "edit" | "watch";
    readonly appVersion: string;
    readonly fileVersion: string;
    readonly clock?: EngineClock;
    /** Waits before each reconnect attempt; the last repeats */
    readonly reconnectDelaysMs?: readonly number[];
    /** A file's byte hash (ADR 0026 §1); SHA-256 hex by default */
    readonly byteHash?: (bytes: Uint8Array) => string;
    readonly log?: (message: string, detail?: unknown) => void;
}

/** Why the person can't edit right now (`submitCommand`/`submitReplace` answer `blocked`) */
export type BlockedReason =
    | "ended"
    | "watching"
    | "offline"
    | "joining"
    | "reloading"
    | "catching_up"
    | "replace_in_flight"
    | "history_in_flight"
    | "settling"
    | "pending"
    | "not_shareable"
    | "too_large"
    | "rerunning";

/** Why the session ended, beyond the referee's refusal codes */
export type EndReason =
    | keyof typeof CLOSE_CODES
    | "left"
    | "entry_failed"
    | "snapshot_corrupt"
    | "error";

interface Pending {
    readonly clientSeq: number;
    readonly baseSeq: number;
    readonly entry: SubmittedEntry;
    /** Already in this client's show (ADR 0026 §1) */
    applied: boolean;
    /** Sent before a reload: editing waits until it is confirmed or rejected (§5.2) */
    sentBeforeReload: boolean;
    /** On the socket (a replace waits for its upload first) */
    sent: boolean;
    /** The undo group its optimistic run made */
    readonly group: number | null;
    /** A replace's file, kept as the snapshot at its seq once it is ordered */
    readonly bytes?: Uint8Array;
    readonly label: string;
    /** A `changes` entry's edit, run again when someone else's entry got in first */
    readonly rerun?: Rerun;
    /** How to take its optimistic run back without loading the show again */
    readonly rewind?: Rewind;
    /** Taken back by a rewind; editing waits until the referee has answered for it */
    rewound?: boolean;
}

interface Rerun {
    readonly write: () => Promise<void>;
    readonly label: string;
}

/** The history action that takes an optimistic run back, and the id counters before it */
interface Rewind {
    readonly action: "undo" | "redo";
    readonly group: number;
    readonly sequences: readonly (readonly [string, number | null])[];
}

/**
 * Tables that say when things happen. An edit made before someone else changed these can't be
 * run again safely: it may name counts that have moved (council 2's verdict, "one honest gap").
 */
export const COUNT_TABLES: ReadonlySet<string> = new Set([
    "beats",
    "measures",
    "pages",
    "tempo_settings",
]);

/** One of this client's own steps on the undo (or redo) stack (§6) */
interface OwnStep {
    /** The seq of the entry that put it there */
    readonly seq: number;
    readonly group: number;
}

interface StackRecord {
    readonly seq: number;
    readonly undo: readonly OwnStep[];
    readonly redo: readonly OwnStep[];
}

const FINAL_CLOSE: ReadonlyMap<number, keyof typeof CLOSE_CODES> = new Map(
    Object.entries(CLOSE_CODES).map(([name, code]) => [
        code,
        name as keyof typeof CLOSE_CODES,
    ]),
);

const PRESENCE_GAP_MS = Math.ceil(1000 / MAX_PRESENCE_PER_SECOND);

/** True when `wire` (a JSON round trip of `value`) is exactly `value` (ADR 0026 §5.1 step 2) */
export function survivesJson(value: unknown, wire: unknown): boolean {
    if (typeof value === "number")
        return typeof wire === "number" && Object.is(value, wire);
    if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean"
    )
        return value === wire;
    if (Array.isArray(value)) {
        if (!Array.isArray(wire) || wire.length !== value.length) return false;
        return value.every((item, i) => survivesJson(item, wire[i]));
    }
    if (typeof value === "object") {
        const proto = Object.getPrototypeOf(value) as unknown;
        if (proto !== Object.prototype && proto !== null) return false;
        if (wire === null || typeof wire !== "object" || Array.isArray(wire))
            return false;
        const keys = Object.keys(value);
        if (keys.length !== Object.keys(wire).length) return false;
        return keys.every(
            (key) =>
                Object.prototype.hasOwnProperty.call(wire, key) &&
                survivesJson(
                    (value as Record<string, unknown>)[key],
                    (wire as Record<string, unknown>)[key],
                ),
        );
    }
    // undefined, functions, symbols, bigints
    return false;
}

const labelOf = (entry: SubmittedEntry): string =>
    entry.kind === "command"
        ? entry.command.id
        : entry.kind === "changes"
          ? entry.label
          : entry.kind;

class EndSession extends Error {
    constructor(readonly reason: EndReason) {
        super(`The session ended: ${reason}`);
        this.name = "EndSession";
    }
}

/** A replace's file couldn't be downloaded: the referee may have dropped it with older log */
class ReplaceFileMissing extends Error {
    constructor(
        readonly seq: number,
        cause: unknown,
    ) {
        super(`Replace ${seq}'s file couldn't be downloaded`, { cause });
        this.name = "ReplaceFileMissing";
    }
}

// eslint-disable-next-line max-lines-per-function
export class CollabEngine implements CollabEngineApi, CollabCommentsApi {
    private readonly host: CollabHost;
    private readonly clock: EngineClock;
    private readonly lock = new SessionLock();
    private readonly hash: (bytes: Uint8Array) => string;
    private readonly log: (message: string, detail?: unknown) => void;

    private transport: CollabTransport | null = null;
    private unsubscribe: (() => void)[] = [];
    private socketOpen = false;
    private reconnectAttempt = 0;
    private reconnectTimer: unknown = null;
    private everWelcomed = false;
    private ended: EndReason | null = null;

    /** A show is loaded from a snapshot */
    private loaded = false;
    /** After a (re)join, until the catch-up's last page */
    private catchingUp = false;
    private catchUpOutstanding = false;
    private reloadingNow = false;
    private confirmed = 0;
    private head = 0;
    private lastClientSeq = 0;
    /**
     * The referee's `lastClientSeq` for this client at the last welcome: every submit at or below
     * it was numbered at or before that welcome's head
     */
    private numberedAtWelcome = 0;
    /** The lowest clientSeq rejected while later submits were still out (§4 `out_of_order`) */
    private rejectedFloor: number | null = null;
    private pending: Pending[] = [];
    /** Entries received ahead of `confirmed + 1` */
    private readonly held = new Map<number, OrderedEntry>();
    /** The newest snapshot this client has, and every confirmed entry after it (for reloads) */
    private base: { seq: number; bytes: Uint8Array } | null = null;
    private confirmedLog: OrderedEntry[] = [];
    /** Entries that failed once (§5: a second failure ends the session) */
    private readonly failedOnce = new Set<number>();
    private lastOtherSeq = 0;
    private undoSteps: readonly OwnStep[] = [];
    private redoSteps: readonly OwnStep[] = [];
    private stackRecords: StackRecord[] = [{ seq: 0, undo: [], redo: [] }];
    private tops: { undo: number | null; redo: number | null } = {
        undo: null,
        redo: null,
    };
    private snapshotWanted: number | null = null;
    /** The referee asked for this whole show as a replace (§8, second mismatch) */
    private replaceWanted = false;
    /** Own edits the referee refused because someone else's got in first, oldest first */
    private rerunQueue: Pending[] = [];
    private rerunning = false;
    /** The newest entry of someone else's that changed the counts or the tempo */
    private countsChangedAt = 0;
    /** For measuring: races lost, edits run again, edits turned back, rewinds and their time */
    readonly stats = {
        lost: 0,
        rerun: 0,
        turnedBack: 0,
        rewinds: 0,
        rewindMs: 0,
        reloads: 0,
        changesSent: 0,
        changesBytes: 0,
    };

    private memberList: Member[] = [];
    private readonly presenceBy = new Map<string, unknown>();
    /** Comments, by id, as the referee last sent them (council-3 comments track) */
    private readonly commentBy = new Map<string, SessionComment>();
    private commentsCache: readonly SessionComment[] | null = null;
    private readonly commentRefusalListeners = new Set<
        (refusal: { commentId: string; code: string }) => void
    >();
    private presenceLatest: { state: unknown } | null = null;
    private presenceTimer: unknown = null;
    private lastPresenceAt = -Infinity;

    private readonly listeners = new Set<() => void>();
    private readonly noticeListeners = new Set<
        (notice: CollabNotice) => void
    >();
    private startWaiters: (() => void)[] = [];
    private statusCache: CollabStatus | null = null;

    constructor(private readonly options: CollabEngineOptions) {
        this.host = options.host;
        this.clock = options.clock ?? systemClock;
        this.hash = options.byteHash ?? sha256Hex;
        this.log =
            options.log ??
            ((message, detail) =>
                // eslint-disable-next-line no-console
                console.warn(`[collab] ${message}`, detail ?? ""));
    }

    /* ------------------------------------------------------------------ public API */

    start(): Promise<void> {
        const done = new Promise<void>((resolve) =>
            this.startWaiters.push(resolve),
        );
        this.open();
        return done;
    }

    async submitCommand(command: {
        id: string;
        params: unknown;
        context?: unknown;
    }): Promise<RunOutcome | { kind: "blocked"; reason: string }> {
        const early = this.blockedReason();
        if (early) return { kind: "blocked", reason: early };
        let wire: { id: string; params: unknown; context?: unknown };
        try {
            wire = JSON.parse(JSON.stringify(command)) as typeof wire;
        } catch {
            return { kind: "blocked", reason: "not_shareable" };
        }
        if (!survivesJson(command, wire))
            return { kind: "blocked", reason: "not_shareable" };
        const entry: SubmittedEntry = { kind: "command", command: wire };
        if (this.tooLarge(entry))
            return { kind: "blocked", reason: "too_large" };
        return this.lock.run(async () => {
            const reason = this.blockedReason();
            if (reason) return { kind: "blocked", reason };
            // Captured only for its id counters, so the run can be taken back by a rewind
            const capturing = this.capturing();
            if (capturing) await this.host.captureStart!();
            let outcome: RunOutcome;
            let captured: HostCapturedChanges | null = null;
            try {
                outcome = await this.host.runCommand(wire);
            } finally {
                if (capturing) captured = await this.host.captureEnd!();
            }
            if (outcome.kind === "applied") {
                this.submit(entry, {
                    applied: true,
                    group: outcome.group,
                    ...(capturing && outcome.group !== null
                        ? {
                              rewind: {
                                  action: "undo" as const,
                                  group: outcome.group,
                                  sequences: captured?.sequencesBefore ?? [],
                              },
                          }
                        : {}),
                });
                await this.refreshTops();
            } else if (outcome.kind === "failed") {
                // Its write may have landed (a second transaction after the first): back to the
                // confirmed state and own submits, as the referee will order them
                this.log("A local command failed", outcome.error);
                await this.guard(() => this.reload("diverged"));
            }
            this.changed();
            return outcome;
        });
    }

    async submitReplace(
        write: () => Promise<void>,
    ): Promise<{ kind: "sent" } | { kind: "blocked"; reason: string }> {
        const early =
            this.blockedReason() ??
            (this.pending.length > 0 ? "pending" : null);
        if (early) return { kind: "blocked", reason: early };
        const made = await this.lock.run(async () => {
            const reason =
                this.blockedReason() ??
                (this.pending.length > 0 ? "pending" : null);
            if (reason) return { blocked: reason } as const;
            await write();
            const checksum = await this.host.checksum();
            const bytes = await this.host.copyShow();
            await this.refreshTops();
            const pending = this.submit(
                { kind: "replace", byteHash: this.hash(bytes), checksum },
                { applied: true, group: this.tops.undo, bytes, send: false },
            );
            this.changed();
            return { pending } as const;
        });
        if ("blocked" in made)
            return { kind: "blocked", reason: made.blocked ?? "pending" };
        return this.uploadReplace(made.pending);
    }

    /** Whether the host sends row changes (it has all four of the contract's capture methods) */
    private capturing(): boolean {
        const host = this.host;
        return Boolean(
            host.captureStart &&
            host.captureEnd &&
            host.applyChanges &&
            host.restoreSequences,
        );
    }

    async submitEdit(
        write: () => Promise<void>,
        label = "edit",
    ): Promise<{ kind: "sent" } | { kind: "blocked"; reason: string }> {
        if (!this.capturing()) return this.submitReplace(write);
        const early = this.blockedReason();
        if (early) return { kind: "blocked", reason: early };
        const made = await this.lock.run(async () => {
            const reason = this.blockedReason();
            if (reason) return { blocked: reason } as const;
            const upload = await this.runEdit({ write, label });
            this.changed();
            return { upload } as const;
        });
        if ("blocked" in made)
            return { kind: "blocked", reason: made.blocked ?? "pending" };
        if (made.upload) return this.uploadReplace(made.upload);
        return { kind: "sent" };
    }

    /**
     * Runs an edit on the show while the host captures its row changes, and submits them. A
     * change too large for one message goes as a whole-show replace instead: returns its pending
     * submit, for the caller to upload outside the lock. Throws what `write` throws.
     */
    private async runEdit(rerun: Rerun): Promise<Pending | null> {
        const host = this.host;
        await this.refreshTops();
        const before = this.tops.undo;
        await host.captureStart!();
        let captured: HostCapturedChanges | null = null;
        let thrown: { error: unknown } | null = null;
        try {
            await rerun.write();
        } catch (error) {
            thrown = { error };
        } finally {
            captured = await host.captureEnd!();
        }
        if (thrown) {
            // A refused edit rolled back and changed nothing. One that changed rows and then
            // threw has left this client apart: back to the confirmed show
            if (captured && captured.changes.length > 0)
                await this.guard(() => this.reload("diverged"));
            throw thrown.error;
        }
        if (!captured) return null;
        await this.refreshTops();
        const group = this.tops.undo;
        const entry: SubmittedEntry = {
            kind: "changes",
            label: rerun.label,
            changes: captured.changes,
            sequences: captured.sequences,
        };
        if (this.tooLarge(entry)) {
            const checksum = await host.checksum();
            const bytes = await host.copyShow();
            return this.submit(
                { kind: "replace", byteHash: this.hash(bytes), checksum },
                { applied: true, group, bytes, send: false },
            );
        }
        this.submit(entry, {
            applied: true,
            group,
            rerun,
            ...(group !== null && group !== before
                ? {
                      rewind: {
                          action: "undo" as const,
                          group,
                          sequences: captured.sequencesBefore,
                      },
                  }
                : {}),
        });
        return null;
    }

    /** Uploads a replace's file, then sends its submit; a failed upload takes the edit back */
    private async uploadReplace(
        pending: Pending,
    ): Promise<{ kind: "sent" } | { kind: "blocked"; reason: string }> {
        try {
            await this.transport?.putUpload(pending.clientSeq, pending.bytes!);
        } catch (error) {
            this.log("A replace's upload failed", error);
            await this.lock.run(() =>
                this.guard(async () => {
                    if (!this.pending.includes(pending)) return;
                    this.pending = this.pending.filter((p) => p !== pending);
                    this.settleRejectedFloor(pending.clientSeq);
                    this.notice({
                        kind: "rejected",
                        code: "unknown_upload",
                        label: pending.label,
                    });
                    await this.reload("replace");
                }),
            );
            return { kind: "blocked", reason: "upload_failed" };
        }
        // Ordered or rejected from here on; a reload meanwhile leaves it pending, not applied
        if (this.pending.includes(pending) && !pending.sent) {
            this.send(this.submitMessage(pending));
            pending.sent = true;
        }
        this.changed();
        return { kind: "sent" };
    }

    undo(): Promise<void> {
        return this.history("undo");
    }

    redo(): Promise<void> {
        return this.history("redo");
    }

    setPresence(state: unknown): void {
        if (this.ended) return;
        let size: number;
        try {
            size = JSON.stringify(state ?? null).length;
        } catch {
            return;
        }
        if (size > MAX_PRESENCE_BYTES) {
            this.log("Presence too large; not sent", size);
            return;
        }
        this.presenceLatest = { state };
        this.flushPresenceSoon();
    }

    leave(): void {
        if (this.ended) return;
        this.send({ type: "leave", v: PROTOCOL_VERSION });
        this.end("left");
    }

    status(): CollabStatus {
        if (this.statusCache) return this.statusCache;
        this.statusCache = {
            phase: this.phase(),
            confirmed: this.confirmed,
            head: this.head,
            pending: this.pending.length,
            ...(this.ended ? { endedBecause: this.ended } : {}),
            canUndo: this.undoTarget("undo") !== null,
            canRedo: this.undoTarget("redo") !== null,
        };
        return this.statusCache;
    }

    members(): readonly CollabMember[] {
        return this.memberList.map((member) => ({
            clientId: member.clientId,
            name: member.user.name,
            color: member.color,
            connected: member.connected,
            isMe: member.clientId === this.options.clientId,
            ...(member.role === "watch" ? { role: "watch" as const } : {}),
            ...(this.presenceBy.has(member.clientId)
                ? { presence: this.presenceBy.get(member.clientId) }
                : {}),
        }));
    }

    comments(): readonly SessionComment[] {
        this.commentsCache ??= [...this.commentBy.values()].sort(
            (a, b) => a.at - b.at || a.id.localeCompare(b.id),
        );
        return this.commentsCache;
    }

    sendComment(op: CommentOp): "sent" | "offline" | "ended" {
        if (this.ended) return "ended";
        if (!this.socketOpen || !this.transport) return "offline";
        this.send({ type: "comment", v: PROTOCOL_VERSION, op });
        return "sent";
    }

    onCommentRefused(
        listener: (refusal: { commentId: string; code: string }) => void,
    ): () => void {
        this.commentRefusalListeners.add(listener);
        return () => this.commentRefusalListeners.delete(listener);
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    onNotice(listener: (notice: CollabNotice) => void): () => void {
        this.noticeListeners.add(listener);
        return () => this.noticeListeners.delete(listener);
    }

    withLock<T>(fn: () => Promise<T>): Promise<T> {
        return this.lock.run(fn);
    }

    /** For tests and diagnostics: the engine's bookkeeping, as plain values */
    debugState() {
        return {
            confirmed: this.confirmed,
            head: this.head,
            lastClientSeq: this.lastClientSeq,
            pending: this.pending.map((p) => ({
                clientSeq: p.clientSeq,
                kind: p.entry.kind,
                applied: p.applied,
                sentBeforeReload: p.sentBeforeReload,
                rewound: p.rewound === true,
            })),
            rerunQueue: this.rerunQueue.length,
            held: [...this.held.keys()].sort((a, b) => a - b),
            undoSteps: [...this.undoSteps],
            redoSteps: [...this.redoSteps],
            baseSeq: this.base?.seq ?? null,
            catchUpOutstanding: this.catchUpOutstanding,
        };
    }

    /* ------------------------------------------------------------------ socket */

    private open(): void {
        const transport = this.options.connect();
        this.transport = transport;
        this.unsubscribe = [
            transport.onMessage((message) => {
                if (this.transport !== transport) return;
                void this.lock
                    .run(() =>
                        this.guard(() => this.handle(message as ServerMessage)),
                    )
                    .catch((error: unknown) =>
                        this.log("A message failed", error),
                    );
            }),
            transport.onClose((code, reason) => {
                if (this.transport !== transport) return;
                void this.lock.run(async () => this.closed(code, reason));
            }),
        ];
        this.send({
            type: "join",
            v: PROTOCOL_VERSION,
            clientId: this.options.clientId,
            appVersion: this.options.appVersion,
            fileVersion: this.options.fileVersion,
            user: { name: this.options.user.name },
            ...(this.options.role === "watch"
                ? { role: "watch" as const }
                : {}),
        });
        this.changed();
    }

    private detach(): void {
        for (const off of this.unsubscribe) off();
        this.unsubscribe = [];
        this.transport = null;
        this.socketOpen = false;
    }

    private closed(code: number, reason: string): void {
        if (this.ended) return;
        const final = FINAL_CLOSE.get(code);
        if (final) {
            this.end(final);
            return;
        }
        this.log(`The socket closed (${code} ${reason}); reconnecting`);
        this.detach();
        const delays = this.options.reconnectDelaysMs ?? [
            500, 1000, 2000, 5000, 10_000,
        ];
        const delay =
            delays[Math.min(this.reconnectAttempt, delays.length - 1)] ?? 1000;
        this.reconnectAttempt++;
        this.reconnectTimer = this.clock.setTimeout(() => {
            this.reconnectTimer = null;
            if (!this.ended) this.open();
        }, delay);
        this.changed();
    }

    private send(message: ClientMessage): void {
        if (!this.transport) return;
        try {
            this.transport.send(message);
        } catch (error) {
            this.log("Sending failed", error);
        }
    }

    /* ------------------------------------------------------------------ messages */

    private async handle(message: ServerMessage): Promise<void> {
        if (this.ended) return;
        switch (message.type) {
            case "welcome":
                return this.welcome(message);
            case "refused":
                this.end(message.code);
                return;
            case "ordered":
                await this.receive(message.entry);
                break;
            case "rejected":
                await this.rejected(message.clientSeq, message.code);
                break;
            case "catchUp":
                await this.catchUpPage(message);
                break;
            case "catchUpFromSnapshot":
                this.catchUpOutstanding = false;
                await this.loadSnapshot(message.snapshot, "reordered");
                this.requestCatchUp();
                break;
            case "head":
                this.head = Math.max(this.head, message.head);
                if (this.loaded && this.head > this.confirmed)
                    this.requestCatchUp();
                break;
            case "snapshotRequest":
                this.snapshotWanted = message.seq;
                await this.maybeSnapshot();
                break;
            case "reload":
                await this.reload("diverged");
                break;
            case "replaceRequest":
                this.replaceWanted = true;
                await this.maybeForcedReplace();
                break;
            case "members":
                this.memberList = message.members;
                for (const id of [...this.presenceBy.keys()])
                    if (
                        !message.members.some(
                            (m) => m.clientId === id && m.connected,
                        )
                    )
                        this.presenceBy.delete(id);
                break;
            case "presence":
                this.presenceBy.set(message.clientId, message.state);
                break;
            case "comment":
                this.commentBy.set(message.comment.id, message.comment);
                this.commentsCache = null;
                break;
            case "commentDeleted":
                this.commentBy.delete(message.commentId);
                this.commentsCache = null;
                break;
            case "commentRefused":
                for (const listener of [...this.commentRefusalListeners])
                    listener({
                        commentId: message.commentId,
                        code: message.code,
                    });
                break;
            case "error":
                this.log(`The referee said ${message.code}`, message.message);
                break;
        }
        await this.maybeRerun();
        this.changed();
    }

    private async welcome(
        message: Extract<ServerMessage, { type: "welcome" }>,
    ): Promise<void> {
        this.socketOpen = true;
        this.reconnectAttempt = 0;
        this.memberList = message.members;
        this.presenceBy.clear();
        // The welcome carries every comment: it replaces what this client had (a rejoin too)
        if (message.comments) {
            this.commentBy.clear();
            for (const comment of message.comments)
                this.commentBy.set(comment.id, comment);
            this.commentsCache = null;
        }
        for (const { clientId, state } of message.presence)
            if (clientId !== this.options.clientId)
                this.presenceBy.set(clientId, state);
        this.head = Math.max(this.head, message.head);
        this.catchingUp = true;
        this.catchUpOutstanding = false;
        this.changed();
        const rejoin = this.everWelcomed;
        this.everWelcomed = true;
        if (!this.loaded) await this.loadSnapshot(message.snapshot, null);
        // A reconnect keeps its show while the referee still has everything after it (§7)
        else if (message.head < this.confirmed)
            await this.loadSnapshot(message.snapshot, "reordered");
        this.numberedAtWelcome = message.lastClientSeq;
        if (rejoin) {
            this.lastClientSeq = Math.max(
                this.lastClientSeq,
                message.lastClientSeq,
            );
            // Submits the referee never numbered go again, in order, as they were
            for (const p of this.pending)
                if (p.clientSeq > message.lastClientSeq && p.sent)
                    this.send(this.submitMessage(p));
        }
        this.requestCatchUp();
        if (this.presenceLatest) this.flushPresenceSoon();
        this.changed();
    }

    /** ADR 0026 §5: one received entry */
    private async receive(entry: OrderedEntry): Promise<void> {
        this.head = Math.max(this.head, entry.seq);
        if (!this.loaded || entry.seq > this.confirmed + 1) {
            this.held.set(entry.seq, entry);
            if (this.loaded) this.requestCatchUp();
            return;
        }
        if (entry.seq <= this.confirmed) return;
        await this.applyNext(entry);
        await this.drainHeld();
    }

    private async drainHeld(): Promise<void> {
        for (const seq of [...this.held.keys()])
            if (seq <= this.confirmed) this.held.delete(seq);
        let next = this.held.get(this.confirmed + 1);
        while (next) {
            this.held.delete(next.seq);
            await this.applyNext(next);
            next = this.held.get(this.confirmed + 1);
        }
    }

    /** The three rules for the entry at `confirmed + 1` (ADR 0026 §5) */
    private async applyNext(entry: OrderedEntry): Promise<void> {
        const mine = entry.clientId === this.options.clientId;
        const oldest = this.pending[0];
        // 1. My oldest pending submit, already in my show: confirmed, nothing to run
        if (
            mine &&
            oldest &&
            oldest.clientSeq === entry.clientSeq &&
            oldest.applied
        ) {
            this.pending.shift();
            if (oldest.entry.kind === "replace" && oldest.bytes)
                this.setBase(entry.seq, oldest.bytes);
            await this.confirm(entry, {
                kind: "applied",
                group: oldest.group,
            });
            return;
        }
        // 3. I ran something else first: reload, then this entry runs in its place (rule 2)
        if (this.pending.some((p) => p.applied)) {
            if (entry.entry.kind === "replace") {
                // A replace is a whole show: loading it is the reload
                await this.runReplace(entry, true);
                return;
            }
            // Take my own edits back (cheap) where that is possible, else load the show again
            if (!(await this.rewindPending())) await this.reload("reordered");
        }
        // 2. Nothing of mine is applied: run it
        const outcome = await this.run(entry);
        if (outcome.kind === "failed") {
            await this.failed(entry, outcome.error);
            return;
        }
        if (mine) {
            const at = this.pending.findIndex(
                (p) => p.clientSeq === entry.clientSeq,
            );
            if (at >= 0) this.pending.splice(at, 1);
            if (outcome.kind === "noop" && entry.entry.kind === "command")
                this.notice({
                    kind: "refused",
                    reason: outcome.reason,
                    label: labelOf(entry.entry),
                });
        }
        await this.confirm(entry, outcome);
    }

    /** Runs one entry on the show (rule 2, catch-up, reload) */
    private async run(entry: OrderedEntry): Promise<RunOutcome> {
        try {
            switch (entry.entry.kind) {
                case "command":
                    return await this.runCommandEntry(entry);
                case "changes": {
                    if (!this.host.applyChanges)
                        throw new Error("This host can't apply row changes");
                    await this.host.applyChanges({
                        changes: entry.entry.changes,
                        sequences: entry.entry.sequences,
                    });
                    this.noteTables(
                        entry,
                        entry.entry.changes.map(([table]) => table),
                    );
                    return { kind: "applied", group: null };
                }
                case "undo":
                case "redo":
                    return await this.host.runHistory(
                        entry.entry.kind,
                        entry.entry.expectGroup,
                    );
                case "replace":
                    await this.runReplace(entry, false);
                    return { kind: "applied", group: this.tops.undo };
            }
        } catch (error) {
            return { kind: "failed", error };
        }
    }

    /** Someone else's command: run it, and note whether it changed the counts */
    private async runCommandEntry(entry: OrderedEntry): Promise<RunOutcome> {
        if (entry.entry.kind !== "command")
            throw new Error("Not a command entry");
        const watch =
            this.capturing() && entry.clientId !== this.options.clientId;
        if (!watch) return this.host.runCommand(entry.entry.command);
        await this.host.captureStart!();
        let captured: HostCapturedChanges | null = null;
        try {
            return await this.host.runCommand(entry.entry.command);
        } finally {
            captured = await this.host.captureEnd!();
            this.noteTables(
                entry,
                (captured?.changes ?? []).map(([table]) => table),
            );
        }
    }

    private noteTables(entry: OrderedEntry, tables: readonly string[]): void {
        if (entry.clientId === this.options.clientId) return;
        if (tables.some((table) => COUNT_TABLES.has(table)))
            this.countsChangedAt = Math.max(this.countsChangedAt, entry.seq);
    }

    /**
     * Takes every own edit that is in the show back out of it, newest first, with the app's own
     * undo (and its id counters with it): the rewind of council 2's verdict, in place of loading
     * the show again. False, having done nothing or only part, when one can't be taken back that
     * way; the caller then reloads, which is always right.
     */
    private async rewindPending(): Promise<boolean> {
        const applied = this.pending.filter((p) => p.applied);
        if (applied.length === 0) return true;
        if (
            !this.host.restoreSequences ||
            applied.some((p) => !p.rewind || p.entry.kind === "replace")
        )
            return false;
        const started = this.clock.now();
        for (const p of [...applied].reverse()) {
            const rewind = p.rewind!;
            let outcome: RunOutcome;
            try {
                outcome = await this.host.runHistory(
                    rewind.action,
                    rewind.group,
                );
            } catch (error) {
                outcome = { kind: "failed", error };
            }
            if (outcome.kind !== "applied") {
                this.log(`${p.label} couldn't be rewound`, outcome);
                return false;
            }
            await this.host.restoreSequences(rewind.sequences);
            p.applied = false;
            p.rewound = true;
        }
        this.stats.rewinds++;
        this.stats.rewindMs += this.clock.now() - started;
        await this.refreshTops();
        return true;
    }

    /**
     * Runs again the edits that lost a race (council 2's verdict, step 2), once the referee has
     * answered for every submit sent before them and this client has everything up to the head:
     * each runs through the app's normal code on the show as it is now, and is sent as a new
     * entry. An edit made before someone else changed the counts isn't run again: it is left
     * taken back, and the person is told to do it again.
     */
    private async maybeRerun(): Promise<void> {
        if (this.rerunQueue.length === 0 || this.rerunning) return;
        if (this.ended) {
            this.rerunQueue = [];
            return;
        }
        if (
            !this.socketOpen ||
            !this.loaded ||
            this.catchingUp ||
            this.reloadingNow ||
            this.catchUpOutstanding ||
            this.held.size > 0 ||
            this.rejectedFloor !== null ||
            this.pending.some((p) => p.rewound || p.sentBeforeReload) ||
            this.head > this.confirmed
        )
            return;
        this.rerunning = true;
        const queue = this.rerunQueue;
        this.rerunQueue = [];
        try {
            for (const lost of queue) {
                const rerun = lost.rerun!;
                if (this.countsChangedAt > lost.baseSeq) {
                    this.stats.turnedBack++;
                    this.notice({
                        kind: "redo_needed",
                        because: "counts_changed",
                        label: rerun.label,
                    });
                    continue;
                }
                try {
                    this.stats.rerun++;
                    const upload = await this.runEdit(rerun);
                    if (upload) void this.uploadReplace(upload);
                } catch (error) {
                    // The app's own refusal on the new show (its page is gone, say)
                    this.log(`${rerun.label} couldn't be run again`, error);
                    this.notice({
                        kind: "refused",
                        reason: "rerun_refused",
                        label: rerun.label,
                    });
                }
            }
        } finally {
            this.rerunning = false;
        }
    }

    /**
     * Loads an ordered replace (ADR 0026 §9 step 5). As a reload (`asReload`), it also confirms
     * the entry and puts every pending submit back to not applied.
     */
    private async runReplace(
        entry: OrderedEntry,
        asReload: boolean,
    ): Promise<void> {
        if (entry.entry.kind !== "replace") return;
        // Someone else's whole show may have moved any count: an edit made before it isn't run
        // again on top of it (council 3 review)
        this.noteTables(entry, [...COUNT_TABLES]);
        let bytes: Uint8Array;
        try {
            bytes = await this.download(entry.seq, entry.entry.byteHash);
        } catch (error) {
            if (error instanceof EndSession) throw error;
            throw new ReplaceFileMissing(entry.seq, error);
        }
        await this.loadBytes(bytes, entry.seq, entry.entry.checksum);
        this.setBase(entry.seq, bytes);
        await this.refreshTops();
        if (!asReload) return;
        // Said only when an edit of mine will run again on their show. My replaces can't: each
        // is rejected (stale_base), and that rejection says so
        if (this.pending.some((p) => p.applied && p.entry.kind !== "replace"))
            this.notice({ kind: "reloaded", because: "replace" });
        this.markPendingUnapplied();
        const mine = entry.clientId === this.options.clientId;
        if (mine)
            this.pending = this.pending.filter(
                (p) => p.clientSeq !== entry.clientSeq,
            );
        await this.confirm(entry, { kind: "applied", group: this.tops.undo });
    }

    /** §5: anything but a refusal failed; reload, and end the session if it fails again */
    private async failed(entry: OrderedEntry, error: unknown): Promise<void> {
        this.log(`Entry ${entry.seq} failed`, error);
        if (this.failedOnce.has(entry.seq))
            throw new EndSession("entry_failed");
        this.failedOnce.add(entry.seq);
        // A client that fell behind can be handed a replace whose file the referee has since
        // dropped, together with the log before a newer snapshot: catch up from that snapshot
        // instead (the referee answers `catchUpFromSnapshot`). If the entry comes back, its file
        // is really missing and the second failure ends the session.
        if (error instanceof ReplaceFileMissing) {
            for (const seq of [...this.held.keys()])
                if (seq >= entry.seq) this.held.delete(seq);
            this.catchingUp = true;
            this.catchUpOutstanding = false;
            this.requestCatchUp();
            this.changed();
            return;
        }
        await this.reload("diverged");
        await this.applyNext(entry);
    }

    /** The entry at `confirmed + 1` is now part of the show */
    private async confirm(
        entry: OrderedEntry,
        outcome: RunOutcome,
        { replay = false }: { replay?: boolean } = {},
    ): Promise<void> {
        this.confirmed = entry.seq;
        this.head = Math.max(this.head, entry.seq);
        if (!this.base || entry.seq > this.base.seq)
            this.confirmedLog.push(entry);
        const mine = entry.clientId === this.options.clientId;
        if (!mine) this.lastOtherSeq = Math.max(this.lastOtherSeq, entry.seq);
        this.recordSteps(entry, mine, outcome);
        await this.refreshTops();
        if (replay) return;
        await this.afterConfirm();
    }

    /** This client's own steps on the undo and redo stacks after `entry` (ADR 0026 §6) */
    private recordSteps(
        entry: OrderedEntry,
        mine: boolean,
        outcome: RunOutcome,
    ): void {
        if (outcome.kind !== "applied") return;
        const group = outcome.group;
        let undo = this.undoSteps;
        let redo = this.redoSteps;
        const kind =
            entry.entry.kind === "changes"
                ? // Someone else's undo is one more edit here; mine moves my own step
                  mine
                    ? (entry.entry.history ?? "command")
                    : "command"
                : entry.entry.kind;
        switch (kind) {
            case "command":
            case "replace":
                // A new edit clears the redo stack, whoever made it
                redo = [];
                if (mine && group !== null)
                    undo = [...undo, { seq: entry.seq, group }];
                break;
            case "undo":
                if (mine && group !== null) {
                    undo = undo.slice(0, -1);
                    redo = [...redo, { seq: entry.seq, group }];
                }
                break;
            case "redo":
                if (mine && group !== null) {
                    redo = redo.slice(0, -1);
                    undo = [...undo, { seq: entry.seq, group }];
                }
                break;
        }
        if (undo === this.undoSteps && redo === this.redoSteps) return;
        this.undoSteps = undo;
        this.redoSteps = redo;
        this.stackRecords.push({ seq: entry.seq, undo, redo });
    }

    private async afterConfirm(): Promise<void> {
        const anyApplied = this.pending.some((p) => p.applied);
        if (!anyApplied) {
            let checksum: string | null = null;
            if (this.confirmed > 0 && this.confirmed % CHECKPOINT_EVERY === 0) {
                checksum = await this.host.checksum();
                this.send({
                    type: "checksum",
                    v: PROTOCOL_VERSION,
                    seq: this.confirmed,
                    checksum,
                });
            }
            await this.maybeSnapshot(checksum);
        }
        if (
            this.snapshotWanted !== null &&
            this.confirmed > this.snapshotWanted
        )
            this.snapshotWanted = null;
        await this.maybeForcedReplace();
        this.changed();
    }

    /**
     * §8: twice out of step, the referee asks this client for its whole show as a replace. Sent
     * once nothing of mine is pending, as the show stands confirmed; not a step of mine to undo.
     */
    private async maybeForcedReplace(): Promise<void> {
        if (!this.replaceWanted || !this.loaded || this.pending.length > 0)
            return;
        if (this.blockedReason()) return;
        this.replaceWanted = false;
        const checksum = await this.host.checksum();
        const bytes = await this.host.copyShow();
        const pending = this.submit(
            { kind: "replace", byteHash: this.hash(bytes), checksum },
            { applied: true, group: null, bytes, send: false },
        );
        void this.uploadReplace(pending);
    }

    /** §7: the referee's snapshot, at exactly its seq, with nothing of mine applied */
    private async maybeSnapshot(known: string | null = null): Promise<void> {
        const seq = this.snapshotWanted;
        if (seq === null || !this.loaded) return;
        if (this.confirmed > seq) {
            this.snapshotWanted = null;
            return;
        }
        if (this.confirmed !== seq || this.pending.some((p) => p.applied))
            return;
        this.snapshotWanted = null;
        const checksum = known ?? (await this.host.checksum());
        const bytes = await this.host.copyShow();
        const byteHash = this.hash(bytes);
        this.setBase(seq, bytes);
        const transport = this.transport;
        // Uploaded outside the lock: entries keep running meanwhile
        void transport
            ?.putSnapshot(seq, bytes)
            .then(() => {
                if (this.transport === transport)
                    this.send({
                        type: "snapshotUploaded",
                        v: PROTOCOL_VERSION,
                        seq,
                        checksum,
                        byteHash,
                    });
            })
            .catch((error: unknown) =>
                this.log("A snapshot upload failed", error),
            );
    }

    private async rejected(clientSeq: number, code: string): Promise<void> {
        const at = this.pending.findIndex((p) => p.clientSeq === clientSeq);
        if (at < 0) return;
        const p = this.pending[at];
        // Still in the show: taken back in place where that is possible (with every own edit
        // after it, which the referee will refuse as out of order)
        if (p.applied) await this.rewindPending();
        this.pending.splice(at, 1);
        this.settleRejectedFloor(clientSeq);
        // Someone else's entry got in first: this edit runs again on their show (`maybeRerun`)
        const again =
            p.rerun !== undefined &&
            (code === "stale_base" || code === "out_of_order");
        if (again) {
            this.stats.lost++;
            this.rerunQueue.push(p);
        } else this.notice({ kind: "rejected", code, label: p.label });
        // The rejection's own notice says the change wasn't kept; the reload says nothing more
        // (it isn't "someone replaced the whole show")
        if (p.applied)
            await this.reload(
                p.entry.kind === "replace" ? "replace" : "reordered",
                { quiet: true },
            );
        else this.changed();
    }

    /**
     * A rejected submit got no number, so the next one reuses its clientSeq; submits sent after
     * it come back `out_of_order`. New submits wait until they have.
     */
    private settleRejectedFloor(clientSeq: number): void {
        this.rejectedFloor = Math.min(
            this.rejectedFloor ?? clientSeq,
            clientSeq,
        );
        this.settleFloorIfDone();
    }

    private settleFloorIfDone(): void {
        if (this.rejectedFloor === null) return;
        const floor = this.rejectedFloor;
        if (this.pending.some((p) => p.clientSeq > floor)) return;
        this.lastClientSeq = Math.min(this.lastClientSeq, floor - 1);
        this.rejectedFloor = null;
    }

    private async catchUpPage(
        message: Extract<ServerMessage, { type: "catchUp" }>,
    ): Promise<void> {
        this.catchUpOutstanding = false;
        this.head = Math.max(this.head, message.head);
        if (!this.loaded) return;
        for (const entry of message.entries) {
            if (entry.seq <= this.confirmed) continue;
            if (entry.seq > this.confirmed + 1) {
                this.held.set(entry.seq, entry);
                continue;
            }
            await this.applyNext(entry);
            await this.drainHeld();
        }
        await this.drainHeld();
        if (message.more || this.held.size > 0 || this.head > this.confirmed)
            this.requestCatchUp();
        else {
            this.catchingUp = false;
            this.retireSnapshottedPending();
        }
        this.settleReload();
    }

    private requestCatchUp(): void {
        if (this.catchUpOutstanding || !this.socketOpen) return;
        this.catchUpOutstanding = true;
        this.send({
            type: "catchUp",
            v: PROTOCOL_VERSION,
            fromSeq: this.confirmed + 1,
        });
    }

    /* ------------------------------------------------------------------ reloads */

    /**
     * Caught up to the head: a submit the referee had numbered by the last welcome and that
     * still hasn't come back was numbered at or before a snapshot this client loaded, so it is
     * already in the show and will never come back as an entry. It is confirmed, without an undo
     * group (ADR 0026 §7).
     */
    private retireSnapshottedPending(): void {
        const before = this.pending.length;
        this.pending = this.pending.filter(
            (p) => !(p.sent && p.clientSeq <= this.numberedAtWelcome),
        );
        if (this.pending.length !== before)
            this.log(
                `${before - this.pending.length} own edit(s) arrived inside a snapshot`,
            );
    }

    private markPendingUnapplied(): void {
        for (const p of this.pending) {
            p.applied = false;
            p.sentBeforeReload = true;
        }
    }

    /**
     * §5.2: back to the newest snapshot this client has, then every confirmed entry after it.
     * Pending submits are no longer applied; editing waits until they are confirmed or rejected.
     */
    private async reload(
        because: "reordered" | "diverged" | "replace",
        { quiet = false }: { quiet?: boolean } = {},
    ): Promise<void> {
        if (!this.base) throw new EndSession("error");
        this.reloadingNow = true;
        this.stats.reloads++;
        this.changed();
        try {
            if (!quiet) this.notice({ kind: "reloaded", because });
            this.markPendingUnapplied();
            const entries = this.confirmedLog;
            const base = this.base;
            await this.host.loadShow(base.bytes);
            this.confirmed = base.seq;
            this.confirmedLog = [];
            this.restoreSteps(base.seq);
            await this.refreshTops();
            for (const entry of entries) {
                const outcome = await this.run(entry);
                if (outcome.kind === "failed") {
                    this.log(
                        `Entry ${entry.seq} failed again on reload`,
                        outcome.error,
                    );
                    throw new EndSession("entry_failed");
                }
                await this.confirm(entry, outcome, { replay: true });
            }
        } finally {
            this.reloadingNow = false;
        }
        this.settleReload();
    }

    /** Downloads, checks and loads a snapshot the referee named, as the new base (§7) */
    private async loadSnapshot(
        ref: SnapshotRef,
        because: "reordered" | null,
    ): Promise<void> {
        const bytes = await this.download(ref.seq, ref.byteHash);
        if (because && this.pending.some((p) => p.applied))
            this.notice({ kind: "reloaded", because });
        this.markPendingUnapplied();
        await this.loadBytes(bytes, ref.seq, ref.checksum);
        this.confirmed = ref.seq;
        this.head = Math.max(this.head, ref.seq);
        this.confirmedLog = [];
        this.setBase(ref.seq, bytes);
        this.restoreSteps(ref.seq);
        this.loaded = true;
        await this.refreshTops();
        for (const seq of [...this.held.keys()])
            if (seq <= ref.seq) this.held.delete(seq);
    }

    private async download(seq: number, expected: string): Promise<Uint8Array> {
        const transport = this.transport;
        if (!transport) throw new EndSession("error");
        const bytes = await transport.getSnapshot(seq);
        if (this.hash(bytes) !== expected) {
            this.log(`Snapshot ${seq} doesn't match its byte hash`);
            throw new EndSession("snapshot_corrupt");
        }
        return bytes;
    }

    /** Loads a file and checks it is the show its checksum names; a mismatch is reported (§7) */
    private async loadBytes(
        bytes: Uint8Array,
        seq: number,
        expected: string,
    ): Promise<void> {
        await this.host.loadShow(bytes);
        const checksum = await this.host.checksum();
        if (checksum !== expected) {
            this.log(`The show at ${seq} loaded with another checksum`, {
                expected,
                checksum,
            });
            this.send({ type: "checksum", v: PROTOCOL_VERSION, seq, checksum });
        }
    }

    private setBase(seq: number, bytes: Uint8Array): void {
        if (this.base && this.base.seq > seq) return;
        this.base = { seq, bytes };
        this.confirmedLog = this.confirmedLog.filter((e) => e.seq > seq);
        // Keep the newest record at or before the base, and every one after it
        let keepFrom = 0;
        for (let i = 0; i < this.stackRecords.length; i++)
            if (this.stackRecords[i].seq <= seq) keepFrom = i;
        this.stackRecords = this.stackRecords.slice(keepFrom);
    }

    /** This client's own steps as they were at `seq` (a reload runs the entries after it again) */
    private restoreSteps(seq: number): void {
        const kept = this.stackRecords.filter((r) => r.seq <= seq);
        const record = kept[kept.length - 1] ?? { seq: 0, undo: [], redo: [] };
        this.stackRecords = kept.length > 0 ? kept : [record];
        this.undoSteps = record.undo;
        this.redoSteps = record.redo;
    }

    /** Editing comes back once every submit sent before a reload is confirmed or rejected */
    private settleReload(): void {
        this.settleFloorIfDone();
        this.changed();
        if (this.phase() === "live") this.resolveStart();
    }

    /* ------------------------------------------------------------------ own edits */

    private submitMessage(p: Pending): ClientMessage {
        return {
            type: "submit",
            v: PROTOCOL_VERSION,
            clientSeq: p.clientSeq,
            baseSeq: p.baseSeq,
            entry: p.entry,
        };
    }

    private submit(
        entry: SubmittedEntry,
        {
            applied,
            group,
            bytes,
            send = true,
            rerun,
            rewind,
        }: {
            applied: boolean;
            group: number | null;
            bytes?: Uint8Array;
            send?: boolean;
            rerun?: Rerun;
            rewind?: Rewind;
        },
    ): Pending {
        const pending: Pending = {
            clientSeq: ++this.lastClientSeq,
            baseSeq: this.confirmed,
            entry,
            applied,
            sentBeforeReload: false,
            sent: false,
            group,
            ...(bytes ? { bytes } : {}),
            label: labelOf(entry),
            ...(rerun ? { rerun } : {}),
            ...(rewind ? { rewind } : {}),
        };
        if (entry.kind === "changes") {
            this.stats.changesSent++;
            this.stats.changesBytes += entry.changes.reduce(
                (n, [, data]) => n + Math.floor((data.length * 3) / 4),
                0,
            );
        }
        this.pending.push(pending);
        // A replace's is sent by its caller once its upload is in
        if (send) {
            this.send(this.submitMessage(pending));
            pending.sent = true;
        }
        return pending;
    }

    private tooLarge(entry: SubmittedEntry): boolean {
        const message = JSON.stringify({
            type: "submit",
            v: PROTOCOL_VERSION,
            clientSeq: Number.MAX_SAFE_INTEGER,
            baseSeq: Number.MAX_SAFE_INTEGER,
            entry,
        });
        return new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES;
    }

    /** The step Undo (Redo) would take back now, or null when it isn't offered (ADR 0026 §6) */
    private undoTarget(action: "undo" | "redo"): OwnStep | null {
        if (this.blockedReason() || this.pending.length > 0) return null;
        const steps = action === "undo" ? this.undoSteps : this.redoSteps;
        const top = steps[steps.length - 1];
        if (!top) return null;
        if ((action === "undo" ? this.tops.undo : this.tops.redo) !== top.group)
            return null;
        // Someone else edited after it: the referee would refuse (`not_newest_step`)
        if (this.lastOtherSeq > top.seq) return null;
        return top;
    }

    private history(action: "undo" | "redo"): Promise<void> {
        return this.lock.run(async () => {
            await this.refreshTops();
            const target = this.undoTarget(action);
            if (!target) {
                this.changed();
                return;
            }
            if (this.capturing()) {
                await this.historyAsChanges(action, target);
                this.changed();
                return;
            }
            this.submit(
                {
                    kind: action,
                    targetSeq: target.seq,
                    expectGroup: target.group,
                },
                { applied: false, group: null },
            );
            this.changed();
        });
    }

    /**
     * Undo or redo on a host that sends row changes: it runs here, on this client's own history,
     * and what it changed travels as an ordinary change. Not run again if it loses a race.
     */
    private async historyAsChanges(
        action: "undo" | "redo",
        target: OwnStep,
    ): Promise<void> {
        const host = this.host;
        await host.captureStart!();
        let outcome: RunOutcome;
        let captured: HostCapturedChanges | null = null;
        try {
            outcome = await host.runHistory(action, target.group);
        } finally {
            captured = await host.captureEnd!();
        }
        if (outcome.kind === "failed") {
            this.log(`A local ${action} failed`, outcome.error);
            await this.guard(() => this.reload("diverged"));
            return;
        }
        if (outcome.kind !== "applied" || !captured) return;
        const entry: SubmittedEntry = {
            kind: "changes",
            label: action,
            history: action,
            changes: captured.changes,
            sequences: captured.sequences,
        };
        const group = outcome.group;
        this.submit(entry, {
            applied: true,
            group,
            ...(group !== null
                ? {
                      rewind: {
                          action: (action === "undo" ? "redo" : "undo") as
                              | "undo"
                              | "redo",
                          group,
                          sequences: captured.sequencesBefore,
                      },
                  }
                : {}),
        });
        await this.refreshTops();
    }

    private blockedReason(): BlockedReason | null {
        if (this.ended) return "ended";
        if (this.options.role === "watch") return "watching";
        if (!this.socketOpen) return "offline";
        if (!this.loaded || this.catchingUp) return "joining";
        if (this.reloadingNow || this.pending.some((p) => p.sentBeforeReload))
            return "reloading";
        if (this.catchUpOutstanding || this.held.size > 0) return "catching_up";
        if (this.pending.some((p) => p.entry.kind === "replace"))
            return "replace_in_flight";
        if (
            this.pending.some(
                (p) => p.entry.kind === "undo" || p.entry.kind === "redo",
            )
        )
            return "history_in_flight";
        if (this.rejectedFloor !== null) return "settling";
        // An own edit was taken back and waits for the referee, or to be run again
        if (this.pending.some((p) => p.rewound)) return "settling";
        if (this.rerunQueue.length > 0 || this.rerunning) return "rerunning";
        return null;
    }

    private phase(): CollabStatus["phase"] {
        if (this.ended) return "ended";
        if (!this.socketOpen)
            return this.everWelcomed ? "reconnecting" : "connecting";
        if (!this.loaded || this.catchingUp) return "joining";
        if (this.reloadingNow || this.pending.some((p) => p.sentBeforeReload))
            return "reloading";
        return "live";
    }

    private async refreshTops(): Promise<void> {
        this.tops = await this.host.historyTops();
    }

    /* ------------------------------------------------------------------ presence */

    private flushPresenceSoon(): void {
        if (this.presenceTimer !== null || !this.socketOpen) return;
        const wait = this.lastPresenceAt + PRESENCE_GAP_MS - this.clock.now();
        if (wait <= 0) {
            this.flushPresence();
            return;
        }
        this.presenceTimer = this.clock.setTimeout(() => {
            this.presenceTimer = null;
            this.flushPresence();
        }, wait);
    }

    private flushPresence(): void {
        const latest = this.presenceLatest;
        if (!latest || !this.socketOpen || this.ended) return;
        this.presenceLatest = null;
        this.lastPresenceAt = this.clock.now();
        this.send({
            type: "presence",
            v: PROTOCOL_VERSION,
            state: latest.state,
        });
    }

    /* ------------------------------------------------------------------ ending */

    /** Runs a locked task; a session-ending error ends the session instead of escaping */
    private async guard(task: () => Promise<void>): Promise<void> {
        try {
            await task();
        } catch (error) {
            if (error instanceof EndSession) this.end(error.reason);
            else {
                this.log("The session failed", error);
                this.end("error");
            }
        }
    }

    private end(reason: EndReason): void {
        if (this.ended) return;
        this.ended = reason;
        if (this.reconnectTimer !== null)
            this.clock.clearTimeout(this.reconnectTimer);
        if (this.presenceTimer !== null)
            this.clock.clearTimeout(this.presenceTimer);
        this.reconnectTimer = null;
        this.presenceTimer = null;
        const transport = this.transport;
        this.detach();
        try {
            transport?.close();
        } catch (error) {
            this.log("Closing the socket failed", error);
        }
        this.notice({ kind: "ended", code: reason });
        this.changed();
        this.resolveStart();
    }

    private resolveStart(): void {
        const waiters = this.startWaiters;
        this.startWaiters = [];
        for (const resolve of waiters) resolve();
    }

    private notice(notice: CollabNotice): void {
        for (const listener of [...this.noticeListeners]) {
            try {
                listener(notice);
            } catch (error) {
                this.log("A notice listener failed", error);
            }
        }
    }

    private changed(): void {
        this.statusCache = null;
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch (error) {
                this.log("A status listener failed", error);
            }
        }
    }
}

export function createCollabEngine(options: CollabEngineOptions): CollabEngine {
    return new CollabEngine(options);
}
