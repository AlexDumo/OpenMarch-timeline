import {
    CATCH_UP_PAGE,
    CHECKPOINT_EVERY,
    CLOSE_CODES,
    HEAD_INTERVAL_MS,
    MAX_MESSAGE_BYTES,
    MAX_PRESENCE_BYTES,
    MAX_PRESENCE_PER_SECOND,
    PROTOCOL_VERSION,
    SNAPSHOT_EVERY,
    SNAPSHOT_HOLD_MS,
    SNAPSHOT_IDLE_MIN_ENTRIES,
    SNAPSHOT_IDLE_MS,
    UPLOAD_TTL_MS,
    type ClientMessage,
    type Member,
    type MemberRole,
    type OrderedEntry,
    type RefusalCode,
    type RejectionCode,
    type ServerMessage,
    type SnapshotRef,
    type SubmittedEntry,
} from "./protocol";
import {
    chunkBytes,
    concatChunks,
    type PendingSnapshotRequest,
    type SessionMeta,
    type SessionStore,
    type StoredClient,
    type StoredSnapshot,
} from "./store";
import { applyCommentOp } from "./comments";

const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TEXT_ENCODER = new TextEncoder();

export const DEFAULT_MAX_MEMBERS = 64;

export type ClockFn = () => number;
export type RandomBytesFn = (byteLength: number) => Uint8Array;

export interface SessionConnection {
    readonly id: string;
    send(message: ServerMessage): void;
    /** Used for raw text protocol frames such as `"pong"` in reply to `"ping"`. */
    sendRaw?(text: string): void;
    close(code?: number, reason?: string): void;
}

export interface SessionLogEvent {
    at: number;
    sessionId: string;
    event: string;
    detail?: Record<string, unknown>;
}

export interface SessionOptions {
    store: SessionStore;
    clock?: ClockFn;
    random?: RandomBytesFn;
    maxMembers?: number;
    onLog?: (event: SessionLogEvent) => void;
}

export interface InitializeSessionInput {
    sessionId: string;
    token: string;
    appVersion: string;
    fileVersion: string;
    showName: string;
    checksum: string;
    bytes: Uint8Array;
}

export function defaultRandomBytes(byteLength: number): Uint8Array {
    const out = new Uint8Array(byteLength);
    crypto.getRandomValues(out);
    return out;
}

/** Generates a 10-character Crockford base32 session id (ADR 0026 §1). */
export function generateSessionId(
    random: RandomBytesFn = defaultRandomBytes,
): string {
    const bytes = random(10);
    let id = "";
    for (let i = 0; i < 10; i++) {
        id += CROCKFORD_BASE32[bytes[i]! & 31]!;
    }
    return id;
}

/** Generates a 128-bit base64url token without padding (ADR 0026 §1). */
export function generateToken(
    random: RandomBytesFn = defaultRandomBytes,
): string {
    const bytes = random(16);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary)
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
}

/** Computes lowercase hex SHA-256 using WebCrypto `crypto.subtle` (Node + Workers). */
export async function sha256Hex(data: Uint8Array | string): Promise<string> {
    const bytes = typeof data === "string" ? TEXT_ENCODER.encode(data) : data;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", copy);
    const view = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < view.byteLength; i++) {
        hex += view[i]!.toString(16).padStart(2, "0");
    }
    return hex;
}

function constantTimeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

function toSnapshotRef(snap: StoredSnapshot): SnapshotRef {
    return {
        seq: snap.seq,
        checksum: snap.checksum,
        byteHash: snap.byteHash,
        size: snap.size,
    };
}

function nextCheckpointAtOrAfter(seq: number): number {
    if (seq <= 0) return CHECKPOINT_EVERY;
    return Math.ceil(seq / CHECKPOINT_EVERY) * CHECKPOINT_EVERY;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidSubmittedEntry(value: unknown): value is SubmittedEntry {
    if (!isPlainRecord(value) || typeof value.kind !== "string") return false;
    switch (value.kind) {
        case "command": {
            if (!isPlainRecord(value.command)) return false;
            return (
                typeof value.command.id === "string" &&
                value.command.id.length > 0 &&
                "params" in value.command
            );
        }
        case "undo":
        case "redo":
            return (
                typeof value.targetSeq === "number" &&
                Number.isInteger(value.targetSeq) &&
                value.targetSeq >= 1 &&
                typeof value.expectGroup === "number" &&
                Number.isInteger(value.expectGroup)
            );
        case "replace":
            return (
                typeof value.byteHash === "string" &&
                value.byteHash.length > 0 &&
                typeof value.checksum === "string" &&
                value.checksum.length > 0
            );
        case "changes":
            return (
                typeof value.label === "string" &&
                Array.isArray(value.changes) &&
                value.changes.every(
                    (pair) =>
                        Array.isArray(pair) &&
                        pair.length === 2 &&
                        typeof pair[0] === "string" &&
                        typeof pair[1] === "string",
                ) &&
                Array.isArray(value.sequences) &&
                (value.history === undefined ||
                    value.history === "undo" ||
                    value.history === "redo")
            );
        default:
            return false;
    }
}

interface ConnectionRecord {
    conn: SessionConnection;
    clientId: string | null;
}

interface PresenceRateState {
    /** Timestamps (ms) of presence messages relayed in the current 1 s window */
    relayedAt: number[];
    /** Newest state waiting for the rate window to open (newest wins) */
    pending?: unknown;
    hasPending: boolean;
}

/**
 * Transport-agnostic collaboration referee for one session (ADR 0026 §3–§12).
 *
 * Never spawns timers internally: callers drive time-based tasks by calling `tick()` and
 * scheduling the next wake-up from `nextAlarmAt()`.
 */
export class Session {
    readonly store: SessionStore;
    private readonly clock: ClockFn;
    private readonly random: RandomBytesFn;
    private readonly maxMembers: number;
    private readonly onLog?: (event: SessionLogEvent) => void;

    private readonly connections = new Map<string, ConnectionRecord>();
    private readonly connectionByClientId = new Map<string, ConnectionRecord>();
    private readonly presenceByClient = new Map<string, unknown>();
    private readonly presenceRate = new Map<string, PresenceRateState>();
    private lastHeadBroadcastAt: number | null = null;

    constructor(options: SessionOptions) {
        this.store = options.store;
        this.clock = options.clock ?? (() => Date.now());
        this.random = options.random ?? defaultRandomBytes;
        this.maxMembers = options.maxMembers ?? DEFAULT_MAX_MEMBERS;
        this.onLog = options.onLog;
    }

    getMeta(): SessionMeta | null {
        return this.store.getMeta();
    }

    /** Initializes a brand-new session with its initial snapshot at `seq = 0` (ADR 0026 §3). */
    async initialize(input: InitializeSessionInput): Promise<SessionMeta> {
        const now = this.clock();
        const [tokenHash, byteHash] = await Promise.all([
            sha256Hex(input.token),
            sha256Hex(input.bytes),
        ]);
        const chunks = chunkBytes(input.bytes);
        const meta: SessionMeta = {
            sessionId: input.sessionId,
            tokenHash,
            appVersion: input.appVersion,
            fileVersion: input.fileVersion,
            showName: input.showName,
            head: 0,
            createdAt: now,
            lastEntryAt: null,
            lastDivergedSeq: null,
            pendingSnapshotRequest: null,
            minLogSeq: 1,
        };
        const initialSnapshot: StoredSnapshot = {
            seq: 0,
            checksum: input.checksum,
            byteHash,
            size: input.bytes.byteLength,
            createdAt: now,
            holdUntil: 0,
        };
        this.store.transactionSync(() => {
            this.store.setMeta(meta);
            this.store.putSnapshot(initialSnapshot, chunks);
            this.store.putChecksum({
                seq: 0,
                checksum: input.checksum,
                reporters: [],
            });
        });
        this.log("session_created", {
            appVersion: meta.appVersion,
            fileVersion: meta.fileVersion,
            showName: meta.showName,
            size: initialSnapshot.size,
        });
        return meta;
    }

    /** Verifies a presented session token against the stored SHA-256 hash. */
    async verifyToken(
        token: string | null | undefined,
    ): Promise<
        { ok: true } | { ok: false; code: "session_not_found" | "bad_token" }
    > {
        const meta = this.store.getMeta();
        if (!meta) return { ok: false, code: "session_not_found" };
        if (!token) return { ok: false, code: "bad_token" };
        const hash = await sha256Hex(token);
        if (!constantTimeEqual(hash, meta.tokenHash)) {
            return { ok: false, code: "bad_token" };
        }
        return { ok: true };
    }

    /** Sends a terminal `refused` message and closes the connection with the ADR §4 close code. */
    refuseConnection(
        conn: SessionConnection,
        code: RefusalCode,
        message: string,
        required?: { appVersion: string; fileVersion: string },
    ): void {
        const msg: ServerMessage = required
            ? { type: "refused", code, message, required }
            : { type: "refused", code, message };
        conn.send(msg);
        conn.close(CLOSE_CODES[code], code);
        this.detachConnection(conn.id);
        this.log("connection_refused", { code, message });
    }

    /** Attaches an authenticated WebSocket connection before `join`. */
    attachConnection(conn: SessionConnection): void {
        this.connections.set(conn.id, { conn, clientId: null });
    }

    /**
     * Re-attaches an already-joined WebSocket after Durable Object hibernation wake,
     * restoring in-memory socket tracking without re-running `join` or sending `welcome`.
     */
    reattachJoinedConnection(conn: SessionConnection, clientId: string): void {
        const record: ConnectionRecord = { conn, clientId };
        this.connections.set(conn.id, record);
        this.connectionByClientId.set(clientId, record);
        if (this.lastHeadBroadcastAt === null) {
            this.lastHeadBroadcastAt = this.clock();
        }
    }

    /** Returns the joined `clientId` for an attached connection, if any. */
    getClientIdForConnection(connId: string): string | null {
        return this.connections.get(connId)?.clientId ?? null;
    }

    /** Downloads a trusted snapshot's bytes + metadata (HTTP `GET /snapshots/:seq`). */
    getSnapshot(
        seq: number,
    ): { meta: StoredSnapshot; bytes: Uint8Array } | null {
        const snapMeta = this.store.getSnapshotMeta(seq);
        if (!snapMeta) return null;
        const chunks = this.store.getSnapshotChunks(seq);
        if (!chunks) return null;
        return { meta: snapMeta, bytes: concatChunks(chunks) };
    }

    /**
     * Stores an uploaded snapshot (`PUT /sessions/:id/snapshots/:seq?clientId=...`) as staged
     * until `snapshotUploaded` arrives and passes trust checks (ADR 0026 §7).
     */
    async putSnapshot(
        seq: number,
        clientId: string,
        bytes: Uint8Array,
    ): Promise<{ byteHash: string; size: number }> {
        const meta = this.store.getMeta();
        if (!meta) throw new Error("Session does not exist");
        if (!Number.isInteger(seq) || seq < 1 || seq > meta.head) {
            throw new Error(`Invalid snapshot seq: ${seq}`);
        }
        const now = this.clock();
        const byteHash = await sha256Hex(bytes);
        const chunks = chunkBytes(bytes);
        this.store.transactionSync(() => {
            this.store.putStagedSnapshot(
                {
                    seq,
                    clientId,
                    byteHash,
                    size: bytes.byteLength,
                    createdAt: now,
                    claimedChecksum: null,
                },
                chunks,
            );
        });
        this.log("snapshot_bytes_uploaded", {
            seq,
            clientId,
            size: bytes.byteLength,
        });
        return { byteHash, size: bytes.byteLength };
    }

    /**
     * Stores a `replace` file upload (`PUT /sessions/:id/uploads/:clientId/:clientSeq`).
     * Unreferenced uploads expire after 10 minutes (ADR 0026 §2, §9).
     */
    async putUpload(
        clientId: string,
        clientSeq: number,
        bytes: Uint8Array,
    ): Promise<{ byteHash: string; size: number }> {
        const meta = this.store.getMeta();
        if (!meta) throw new Error("Session does not exist");
        if (!clientId || !Number.isInteger(clientSeq) || clientSeq < 1) {
            throw new Error("Invalid upload target");
        }
        const now = this.clock();
        const byteHash = await sha256Hex(bytes);
        const chunks = chunkBytes(bytes);
        this.store.transactionSync(() => {
            this.store.putUpload(
                {
                    clientId,
                    clientSeq,
                    byteHash,
                    size: bytes.byteLength,
                    createdAt: now,
                },
                chunks,
            );
        });
        this.log("replace_upload_stored", {
            clientId,
            clientSeq,
            size: bytes.byteLength,
        });
        return { byteHash, size: bytes.byteLength };
    }

    /** Handles a raw text WebSocket frame (including `"ping"` and 1 MiB frame cap). */
    handleRawMessage(conn: SessionConnection, raw: string): void {
        if (raw === "ping") {
            conn.sendRaw?.("pong");
            return;
        }
        const byteLength = TEXT_ENCODER.encode(raw).byteLength;
        if (byteLength > MAX_MESSAGE_BYTES) {
            // If this is a submit frame within reasonable parse bounds, return `rejected` with its clientSeq.
            if (byteLength <= MAX_MESSAGE_BYTES * 4) {
                try {
                    const parsed: unknown = JSON.parse(raw);
                    if (
                        isPlainRecord(parsed) &&
                        parsed.type === "submit" &&
                        typeof parsed.clientSeq === "number" &&
                        Number.isInteger(parsed.clientSeq)
                    ) {
                        conn.send({
                            type: "rejected",
                            clientSeq: parsed.clientSeq,
                            code: "too_large",
                            message: "Submit exceeds 1 MiB message limit",
                        });
                        return;
                    }
                } catch {
                    // Fall through to generic too_large error
                }
            }
            conn.send({
                type: "error",
                code: "too_large",
                message: "Message exceeds 1 MiB limit",
            });
            return;
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            conn.send({
                type: "error",
                code: "malformed",
                message: "Message must be valid JSON",
            });
            return;
        }
        this.handleParsedMessage(conn, parsed);
    }

    /** Handles an already-parsed client message object (validated identically to wire frames). */
    handleParsedMessage(conn: SessionConnection, rawMsg: unknown): void {
        if (!isPlainRecord(rawMsg) || typeof rawMsg.type !== "string") {
            conn.send({
                type: "error",
                code: "malformed",
                message: "Message must be an object with a string type",
            });
            return;
        }

        // Protocol version check on every client message (ADR 0026 §2)
        if (rawMsg.v !== PROTOCOL_VERSION) {
            this.refuseConnection(
                conn,
                "protocol_mismatch",
                `Unsupported protocol version: ${String(rawMsg.v)}`,
            );
            return;
        }

        const record = this.connections.get(conn.id);
        if (!record) {
            // Auto-attach if caller drove Session directly without calling attachConnection
            this.attachConnection(conn);
        }
        const activeRecord = this.connections.get(conn.id)!;

        if (rawMsg.type === "join") {
            this.handleJoin(activeRecord, rawMsg);
            return;
        }

        if (activeRecord.clientId === null) {
            conn.send({
                type: "error",
                code: "malformed",
                message: "Client must send join before other messages",
            });
            return;
        }

        const clientId = activeRecord.clientId;
        switch (rawMsg.type) {
            case "submit":
                this.handleSubmit(activeRecord.conn, clientId, rawMsg);
                break;
            case "catchUp":
                this.handleCatchUp(activeRecord.conn, rawMsg);
                break;
            case "checksum":
                this.handleChecksum(activeRecord.conn, clientId, rawMsg);
                break;
            case "snapshotUploaded":
                this.handleSnapshotUploaded(clientId, rawMsg);
                break;
            case "presence":
                this.handlePresence(activeRecord.conn, clientId, rawMsg);
                break;
            case "comment":
                this.handleComment(activeRecord.conn, clientId, rawMsg);
                break;
            case "leave":
                this.handleLeave(activeRecord);
                break;
            default:
                conn.send({
                    type: "error",
                    code: "malformed",
                    message: `Unknown message type: ${rawMsg.type}`,
                });
                break;
        }
    }

    /** Handles a socket closing without an explicit `leave` message. */
    handleDisconnect(connId: string): void {
        const record = this.connections.get(connId);
        if (!record) return;
        const { clientId } = record;
        this.detachConnection(connId);
        if (clientId !== null) {
            this.presenceByClient.delete(clientId);
            this.presenceRate.delete(clientId);
            this.log("client_disconnected", { clientId });
            this.broadcastMembers();
        }
    }

    /**
     * Runs all due time-based tasks at `clock()` (head heartbeat, idle snapshot request,
     * upload/staged-snapshot expiry, held snapshot pruning, and rate-limited presence flush).
     */
    tick(): void {
        const meta = this.store.getMeta();
        if (!meta) return;
        const now = this.clock();

        // 1. Flush any rate-limited newest presence messages whose 1 s window opened
        this.flushPendingPresence(now);

        // 2. Expire unreferenced replace uploads & uncorroborated staged snapshots (>= 10 min)
        let expiredUploads = 0;
        let expiredStaged = 0;
        this.store.transactionSync(() => {
            for (const upload of this.store.listUploads()) {
                if (now - upload.createdAt >= UPLOAD_TTL_MS) {
                    this.store.deleteUpload(upload.clientId, upload.clientSeq);
                    expiredUploads++;
                }
            }
            for (const staged of this.store.listAllStagedSnapshots()) {
                if (now - staged.createdAt >= UPLOAD_TTL_MS) {
                    this.store.deleteStagedSnapshot(
                        staged.seq,
                        staged.clientId,
                    );
                    expiredStaged++;
                }
            }
            // 3. Prune any extra snapshots whose 5-minute welcome/catchUp hold has expired
            const latestMeta = this.store.getMeta();
            if (latestMeta) {
                this.enforceRetentionLocked(latestMeta, now);
            }
        });
        if (expiredUploads > 0 || expiredStaged > 0) {
            this.log("expired_uploads_cleaned", {
                uploads: expiredUploads,
                stagedSnapshots: expiredStaged,
            });
        }

        // 4. Head heartbeat every 10 s while at least one client is connected (ADR 0026 §2)
        if (this.connectionByClientId.size > 0) {
            if (
                this.lastHeadBroadcastAt === null ||
                now - this.lastHeadBroadcastAt >= HEAD_INTERVAL_MS
            ) {
                const currentMeta = this.store.getMeta();
                if (currentMeta) {
                    this.lastHeadBroadcastAt = now;
                    this.broadcast({ type: "head", head: currentMeta.head });
                }
            }

            // 5. Idle snapshot request: 30 s after last entry if >= 20 since newest snapshot (ADR 0026 §7)
            const currentMeta = this.store.getMeta();
            if (
                currentMeta &&
                currentMeta.pendingSnapshotRequest === null &&
                currentMeta.lastEntryAt !== null &&
                now - currentMeta.lastEntryAt >= SNAPSHOT_IDLE_MS
            ) {
                const newest = this.getNewestSnapshot();
                if (
                    newest &&
                    currentMeta.head - newest.seq >= SNAPSHOT_IDLE_MIN_ENTRIES
                ) {
                    this.requestSnapshotFromFirstJoined(currentMeta);
                }
            }
        }
    }

    /**
     * Computes the earliest timestamp (ms since epoch) at which `tick()` has work to do,
     * or `null` if the session is completely idle (allowing Durable Objects to hibernate).
     */
    nextAlarmAt(): number | null {
        const meta = this.store.getMeta();
        if (!meta) return null;
        const now = this.clock();
        let next: number | null = null;
        const consider = (ts: number) => {
            if (next === null || ts < next) next = ts;
        };

        if (this.connectionByClientId.size > 0) {
            // Head heartbeat
            const lastHead = this.lastHeadBroadcastAt ?? now;
            consider(lastHead + HEAD_INTERVAL_MS);

            // Idle snapshot trigger
            if (
                meta.pendingSnapshotRequest === null &&
                meta.lastEntryAt !== null
            ) {
                const newest = this.getNewestSnapshot();
                if (
                    newest &&
                    meta.head - newest.seq >= SNAPSHOT_IDLE_MIN_ENTRIES
                ) {
                    consider(meta.lastEntryAt + SNAPSHOT_IDLE_MS);
                }
            }

            // Pending rate-limited presence flush
            for (const state of this.presenceRate.values()) {
                if (state.hasPending && state.relayedAt.length > 0) {
                    consider(state.relayedAt[0]! + 1000);
                }
            }
        }

        // Upload TTL expiry
        for (const upload of this.store.listUploads()) {
            consider(upload.createdAt + UPLOAD_TTL_MS);
        }
        for (const staged of this.store.listAllStagedSnapshots()) {
            consider(staged.createdAt + UPLOAD_TTL_MS);
        }

        // Held snapshot expiry (for snapshots outside the 2 newest)
        const snapshots = this.store.listSnapshots();
        if (snapshots.length > 2) {
            for (let i = 0; i < snapshots.length - 2; i++) {
                const snap = snapshots[i]!;
                consider(Math.max(now, snap.holdUntil));
            }
        }

        return next;
    }

    // -------------------------------------------------------------------------
    // Message handlers
    // -------------------------------------------------------------------------

    private handleJoin(
        record: ConnectionRecord,
        msg: Record<string, unknown>,
    ): void {
        const meta = this.store.getMeta();
        if (!meta) {
            this.refuseConnection(
                record.conn,
                "session_not_found",
                "Session does not exist",
            );
            return;
        }

        if (
            typeof msg.clientId !== "string" ||
            msg.clientId.length === 0 ||
            typeof msg.appVersion !== "string" ||
            typeof msg.fileVersion !== "string" ||
            !isPlainRecord(msg.user) ||
            typeof msg.user.name !== "string" ||
            (msg.role !== undefined &&
                msg.role !== "edit" &&
                msg.role !== "watch")
        ) {
            record.conn.send({
                type: "error",
                code: "malformed",
                message: "Invalid join message fields",
            });
            return;
        }

        const clientId = msg.clientId;
        const userName = msg.user.name;
        // A watch-only seat, as the client reports it; no role is an editor
        const role: MemberRole = msg.role === "watch" ? "watch" : "edit";

        // Exact version check (ADR 0026 §11)
        if (
            msg.appVersion !== meta.appVersion ||
            msg.fileVersion !== meta.fileVersion
        ) {
            this.refuseConnection(
                record.conn,
                "version_mismatch",
                `Session requires appVersion=${meta.appVersion} fileVersion=${meta.fileVersion}`,
                {
                    appVersion: meta.appVersion,
                    fileVersion: meta.fileVersion,
                },
            );
            return;
        }

        // Session full check (only for new connections not replacing an existing one)
        const existingConn = this.connectionByClientId.get(clientId);
        if (
            !existingConn &&
            this.connectionByClientId.size >= this.maxMembers
        ) {
            this.refuseConnection(
                record.conn,
                "session_full",
                "Session has reached its maximum number of members",
            );
            return;
        }

        // Replace stale connection if same clientId reconnects before old socket closed
        if (existingConn && existingConn.conn.id !== record.conn.id) {
            this.connections.delete(existingConn.conn.id);
            existingConn.conn.close(1000, "replaced");
        }

        const now = this.clock();

        const { client, newestSnapshot } = this.store.transactionSync(() => {
            let stored = this.store.getClient(clientId);
            if (stored) {
                stored = {
                    ...stored,
                    name: userName,
                    left: false,
                    role,
                };
            } else {
                const color = this.allocateLowestFreeColor();
                stored = {
                    clientId,
                    name: userName,
                    color,
                    joinedAt: now,
                    lastClientSeq: 0,
                    lastSeq: 0,
                    left: false,
                    role,
                };
            }
            this.store.putClient(stored);

            const snapshots = this.store.listSnapshots();
            const newest = snapshots[snapshots.length - 1];
            if (!newest) {
                throw new Error("Session has no snapshots");
            }
            // Hold the snapshot named in welcome for at least 5 minutes (ADR 0026 §7)
            this.store.updateSnapshotHold(newest.seq, now + SNAPSHOT_HOLD_MS);
            return { client: stored, newestSnapshot: newest };
        });

        record.clientId = clientId;
        this.connectionByClientId.set(clientId, record);
        if (this.lastHeadBroadcastAt === null) {
            this.lastHeadBroadcastAt = now;
        }

        const members = this.buildMembersList();
        const presence: { clientId: string; state: unknown }[] = [];
        for (const [cid, state] of this.presenceByClient.entries()) {
            if (cid !== clientId && this.connectionByClientId.has(cid)) {
                presence.push({ clientId: cid, state });
            }
        }

        record.conn.send({
            type: "welcome",
            clientId,
            color: client.color,
            session: {
                sessionId: meta.sessionId,
                appVersion: meta.appVersion,
                fileVersion: meta.fileVersion,
                showName: meta.showName,
            },
            head: meta.head,
            snapshot: toSnapshotRef(newestSnapshot),
            lastClientSeq: client.lastClientSeq,
            members,
            presence,
            comments: this.store.listComments(),
        });

        this.log("client_joined", {
            clientId,
            name: userName,
            color: client.color,
            head: meta.head,
            role,
        });

        // Notify other connected clients of updated membership
        this.broadcastMembers(clientId);
    }

    private handleSubmit(
        conn: SessionConnection,
        clientId: string,
        msg: Record<string, unknown>,
    ): void {
        const clientSeq = msg.clientSeq;
        const baseSeq = msg.baseSeq;
        const entry = msg.entry;

        if (
            typeof clientSeq !== "number" ||
            !Number.isInteger(clientSeq) ||
            clientSeq < 1
        ) {
            conn.send({
                type: "rejected",
                clientSeq: typeof clientSeq === "number" ? clientSeq : 0,
                code: "malformed",
                message: "clientSeq must be a positive integer",
            });
            return;
        }

        if (
            typeof baseSeq !== "number" ||
            !Number.isInteger(baseSeq) ||
            baseSeq < 0 ||
            !isValidSubmittedEntry(entry)
        ) {
            this.sendRejected(
                conn,
                clientSeq,
                "malformed",
                "Invalid baseSeq or entry payload",
            );
            return;
        }

        const now = this.clock();

        type SubmitOutcome =
            | { kind: "idempotent"; entry: OrderedEntry | null }
            | { kind: "rejected"; code: RejectionCode; message: string }
            | { kind: "ordered"; entry: OrderedEntry; meta: SessionMeta };

        const outcome: SubmitOutcome = this.store.transactionSync(() => {
            const meta = this.store.getMeta();
            const client = this.store.getClient(clientId);
            if (!meta || !client) {
                return {
                    kind: "rejected",
                    code: "malformed",
                    message: "Unknown session or client",
                };
            }

            // A watcher edits nothing: any entry of its own is refused, and nothing is numbered
            if (client.role === "watch") {
                return {
                    kind: "rejected",
                    code: "watch_only",
                    message:
                        "This client joined to watch; its edits are refused",
                };
            }

            // Step 1: Idempotency (ADR 0026 §5)
            if (clientSeq <= client.lastClientSeq) {
                const existing = this.store.getEntryByClientSeq(
                    clientId,
                    clientSeq,
                );
                return { kind: "idempotent", entry: existing };
            }
            if (clientSeq > client.lastClientSeq + 1) {
                return {
                    kind: "rejected",
                    code: "out_of_order",
                    message: `Expected clientSeq ${client.lastClientSeq + 1}, got ${clientSeq}`,
                };
            }

            // Step 2: Kind checks (ADR 0026 §5, §6, §9)
            if (entry.kind === "command") {
                if (baseSeq > meta.head) {
                    return {
                        kind: "rejected",
                        code: "malformed",
                        message: `baseSeq ${baseSeq} is ahead of head ${meta.head}`,
                    };
                }
            } else if (entry.kind === "undo" || entry.kind === "redo") {
                if (
                    entry.targetSeq > meta.head ||
                    client.lastSeq < entry.targetSeq
                ) {
                    return {
                        kind: "rejected",
                        code: "not_newest_step",
                        message:
                            "Target step is not owned by this client at the tail",
                    };
                }
                for (const other of this.store.listClients()) {
                    if (
                        other.clientId !== clientId &&
                        other.lastSeq > entry.targetSeq
                    ) {
                        return {
                            kind: "rejected",
                            code: "not_newest_step",
                            message:
                                "Another collaborator edited after this step",
                        };
                    }
                }
            } else if (entry.kind === "replace") {
                if (baseSeq !== meta.head) {
                    return {
                        kind: "rejected",
                        code: "stale_base",
                        message: `Replace requires baseSeq === head (${meta.head}), got ${baseSeq}`,
                    };
                }
                const upload = this.store.getUpload(clientId, clientSeq);
                if (!upload || upload.byteHash !== entry.byteHash) {
                    return {
                        kind: "rejected",
                        code: "unknown_upload",
                        message:
                            "Replace upload is missing or does not match byteHash",
                    };
                }
            } else if (entry.kind === "changes") {
                // Compare-and-swap: row changes are only right on the state they were made
                // on. The sender's own earlier entries are in that state; anyone else's
                // entry after `baseSeq` is not, so the sender must take it in and run its
                // edit again
                if (baseSeq > meta.head) {
                    return {
                        kind: "rejected",
                        code: "malformed",
                        message: `baseSeq ${baseSeq} is ahead of head ${meta.head}`,
                    };
                }
                for (const other of this.store.listClients()) {
                    if (
                        other.clientId !== clientId &&
                        other.lastSeq > baseSeq
                    ) {
                        return {
                            kind: "rejected",
                            code: "stale_base",
                            message: `Changes were made on ${baseSeq}; another client's entry ${other.lastSeq} came after it`,
                        };
                    }
                }
            }

            // Step 3: Number, persist entry + client counters atomically (ADR 0026 §5, §12)
            const seq = meta.head + 1;
            const ordered: OrderedEntry = {
                seq,
                clientId,
                clientSeq,
                user: { name: client.name },
                at: now,
                entry,
            };
            this.store.appendEntry(ordered);

            const updatedClient: StoredClient = {
                ...client,
                lastClientSeq: clientSeq,
                lastSeq: seq,
            };
            this.store.putClient(updatedClient);

            const updatedMeta: SessionMeta = {
                ...meta,
                head: seq,
                lastEntryAt: now,
            };

            // An ordered replace is also a snapshot (ADR 0026 §1, §7, §9)
            if (entry.kind === "replace") {
                const upload = this.store.getUpload(clientId, clientSeq)!;
                const chunks = this.store.getUploadChunks(clientId, clientSeq)!;
                this.store.putSnapshot(
                    {
                        seq,
                        checksum: entry.checksum,
                        byteHash: entry.byteHash,
                        size: upload.size,
                        createdAt: now,
                        holdUntil: 0,
                    },
                    chunks,
                );
                this.store.deleteUpload(clientId, clientSeq);
                this.store.putChecksum({
                    seq,
                    checksum: entry.checksum,
                    reporters: [clientId],
                });
                updatedMeta.lastDivergedSeq = null;
                if (
                    updatedMeta.pendingSnapshotRequest &&
                    seq >= updatedMeta.pendingSnapshotRequest.seq
                ) {
                    updatedMeta.pendingSnapshotRequest = null;
                }
            }

            this.store.setMeta(updatedMeta);

            if (entry.kind === "replace") {
                this.enforceRetentionLocked(updatedMeta, now);
            }

            return { kind: "ordered", entry: ordered, meta: updatedMeta };
        });

        if (outcome.kind === "idempotent") {
            if (outcome.entry) {
                conn.send({ type: "ordered", entry: outcome.entry });
            }
            // If truncated, send nothing: the client will see it in catch-up (ADR 0026 §5)
            return;
        }

        if (outcome.kind === "rejected") {
            this.sendRejected(conn, clientSeq, outcome.code, outcome.message);
            return;
        }

        // Only broadcast AFTER persistence succeeded (ADR 0026 §5, §12)
        this.broadcast({ type: "ordered", entry: outcome.entry });
        this.log("entry_ordered", {
            seq: outcome.entry.seq,
            clientId,
            clientSeq,
            kind: outcome.entry.entry.kind,
        });

        // Check snapshot request schedule (ADR 0026 §7)
        this.maybeTriggerSnapshotRequest(outcome.meta);
    }

    private handleCatchUp(
        conn: SessionConnection,
        msg: Record<string, unknown>,
    ): void {
        const fromSeq = msg.fromSeq;
        if (
            typeof fromSeq !== "number" ||
            !Number.isInteger(fromSeq) ||
            fromSeq < 1
        ) {
            conn.send({
                type: "error",
                code: "malformed",
                message: "fromSeq must be a positive integer",
            });
            return;
        }

        const meta = this.store.getMeta();
        if (!meta) return;

        if (fromSeq > meta.head) {
            conn.send({
                type: "catchUp",
                entries: [],
                head: meta.head,
                more: false,
            });
            return;
        }

        // If the log has been truncated past fromSeq, send catchUpFromSnapshot (ADR 0026 §7)
        if (fromSeq < meta.minLogSeq) {
            const now = this.clock();
            const newest = this.store.transactionSync(() => {
                const snapshots = this.store.listSnapshots();
                const latest = snapshots[snapshots.length - 1];
                if (!latest) throw new Error("Session has no snapshots");
                this.store.updateSnapshotHold(
                    latest.seq,
                    now + SNAPSHOT_HOLD_MS,
                );
                return latest;
            });
            conn.send({
                type: "catchUpFromSnapshot",
                snapshot: toSnapshotRef(newest),
            });
            return;
        }

        const entries = this.store.getEntriesFrom(fromSeq, CATCH_UP_PAGE);
        const lastSeq =
            entries.length > 0 ? entries[entries.length - 1]!.seq : fromSeq - 1;
        const more = lastSeq < meta.head;
        conn.send({
            type: "catchUp",
            entries,
            head: meta.head,
            more,
        });
    }

    private handleChecksum(
        conn: SessionConnection,
        clientId: string,
        msg: Record<string, unknown>,
    ): void {
        const seq = msg.seq;
        const checksum = msg.checksum;
        if (
            typeof seq !== "number" ||
            !Number.isInteger(seq) ||
            seq < 0 ||
            typeof checksum !== "string" ||
            checksum.length === 0
        ) {
            conn.send({
                type: "error",
                code: "malformed",
                message: "Invalid checksum message",
            });
            return;
        }

        type ChecksumAction =
            | { kind: "ok"; promotedSeq: number | null }
            | {
                  kind: "reload";
                  reporters: string[];
                  expected: string;
                  actual: string;
              }
            | {
                  kind: "replaceRequest";
                  reporters: string[];
                  expected: string;
                  actual: string;
              };

        const now = this.clock();
        const action: ChecksumAction = this.store.transactionSync(() => {
            const meta = this.store.getMeta();
            if (!meta || seq > meta.head) {
                return { kind: "ok", promotedSeq: null };
            }

            const existing = this.store.getChecksum(seq);
            if (!existing) {
                this.store.putChecksum({
                    seq,
                    checksum,
                    reporters: [clientId],
                });
                const promoted = this.tryPromoteStagedSnapshotsForSeqLocked(
                    meta,
                    seq,
                    now,
                );
                return { kind: "ok", promotedSeq: promoted };
            }

            if (existing.checksum === checksum) {
                if (!existing.reporters.includes(clientId)) {
                    this.store.putChecksum({
                        seq,
                        checksum: existing.checksum,
                        reporters: [...existing.reporters, clientId],
                    });
                }
                const promoted = this.tryPromoteStagedSnapshotsForSeqLocked(
                    meta,
                    seq,
                    now,
                );
                return { kind: "ok", promotedSeq: promoted };
            }

            // Mismatch (ADR 0026 §8)
            const reporters = Array.from(
                new Set([...existing.reporters, clientId]),
            );
            this.store.deleteChecksum(seq);
            for (const staged of this.store.listStagedSnapshotsForSeq(seq)) {
                this.store.deleteStagedSnapshot(staged.seq, staged.clientId);
            }

            const isConsecutive =
                meta.lastDivergedSeq !== null &&
                seq > meta.lastDivergedSeq &&
                seq === meta.lastDivergedSeq + CHECKPOINT_EVERY;

            const updatedMeta: SessionMeta = {
                ...meta,
                lastDivergedSeq: isConsecutive ? null : seq,
            };
            this.store.setMeta(updatedMeta);

            return isConsecutive
                ? {
                      kind: "replaceRequest",
                      reporters,
                      expected: existing.checksum,
                      actual: checksum,
                  }
                : {
                      kind: "reload",
                      reporters,
                      expected: existing.checksum,
                      actual: checksum,
                  };
        });

        if (action.kind === "ok") {
            if (action.promotedSeq !== null) {
                this.log("snapshot_accepted", { seq: action.promotedSeq });
            }
            return;
        }

        this.log("checksum_mismatch", {
            seq,
            expected: action.expected,
            actual: action.actual,
            reporters: action.reporters,
            consecutive: action.kind === "replaceRequest",
        });

        if (action.kind === "replaceRequest") {
            // A watcher's replace would be refused: ask the first editor present
            const leader =
                this.getConnectedClientsByJoinOrder().find(
                    (c) => this.store.getClient(c.clientId)?.role !== "watch",
                ) ?? null;
            if (leader) {
                leader.conn.send({
                    type: "replaceRequest",
                    seq,
                    reason: "diverged",
                });
                return;
            }
            // Fallback if no client connected
        }

        for (const reporterId of action.reporters) {
            const rec = this.connectionByClientId.get(reporterId);
            rec?.conn.send({
                type: "reload",
                reason: "diverged",
                seq,
            });
        }
    }

    private handleSnapshotUploaded(
        clientId: string,
        msg: Record<string, unknown>,
    ): void {
        const seq = msg.seq;
        const checksum = msg.checksum;
        const byteHash = msg.byteHash;
        if (
            typeof seq !== "number" ||
            !Number.isInteger(seq) ||
            seq < 1 ||
            typeof checksum !== "string" ||
            checksum.length === 0 ||
            typeof byteHash !== "string" ||
            byteHash.length === 0
        ) {
            return;
        }

        const now = this.clock();
        const result = this.store.transactionSync(
            ():
                | "accepted"
                | "awaiting"
                | "rejected_hash"
                | "rejected_checksum" => {
                const meta = this.store.getMeta();
                if (!meta) return "rejected_hash";

                const staged = this.store.getStagedSnapshot(seq, clientId);
                if (!staged || staged.byteHash !== byteHash) {
                    if (staged) {
                        this.store.deleteStagedSnapshot(seq, clientId);
                    }
                    return "rejected_hash";
                }

                const recorded = this.store.getChecksum(seq);
                if (recorded && recorded.checksum !== checksum) {
                    this.store.deleteStagedSnapshot(seq, clientId);
                    return "rejected_checksum";
                }

                this.store.updateStagedSnapshotChecksum(
                    seq,
                    clientId,
                    checksum,
                );

                const promoted = this.tryPromoteStagedSnapshotsForSeqLocked(
                    meta,
                    seq,
                    now,
                );
                return promoted !== null ? "accepted" : "awaiting";
            },
        );

        this.log("snapshot_uploaded", {
            seq,
            clientId,
            outcome: result,
        });
    }

    private handlePresence(
        conn: SessionConnection,
        clientId: string,
        msg: Record<string, unknown>,
    ): void {
        if (!("state" in msg) || msg.state === undefined) {
            conn.send({
                type: "error",
                code: "malformed",
                message: "Presence message must include state",
            });
            return;
        }

        let serialized: string;
        try {
            serialized = JSON.stringify(msg.state);
        } catch {
            conn.send({
                type: "error",
                code: "malformed",
                message: "Presence state must be JSON-serializable",
            });
            return;
        }

        if (TEXT_ENCODER.encode(serialized).byteLength > MAX_PRESENCE_BYTES) {
            conn.send({
                type: "error",
                code: "too_large",
                message: "Presence state exceeds 8 KiB limit",
            });
            return;
        }

        const state: unknown = JSON.parse(serialized);
        // Always keep newest state in memory for welcome.presence (ADR 0026 §10)
        this.presenceByClient.set(clientId, state);

        const now = this.clock();
        let rate = this.presenceRate.get(clientId);
        if (!rate) {
            rate = { relayedAt: [], hasPending: false };
            this.presenceRate.set(clientId, rate);
        }

        this.prunePresenceWindow(rate, now);

        if (rate.relayedAt.length < MAX_PRESENCE_PER_SECOND) {
            rate.relayedAt.push(now);
            rate.hasPending = false;
            rate.pending = undefined;
            this.broadcast({ type: "presence", clientId, state }, clientId);
        } else {
            // Rate-limited: drop earlier unsent states, keep newest (newest wins)
            rate.pending = state;
            rate.hasPending = true;
        }
    }

    /**
     * A comment op (council-3 comments track): stored beside the log, broadcast to everyone
     * (sender included, as its confirmation); never ordered, never in a checksum. Any member may
     * comment: a role that gates `submit` does not gate this.
     */
    private handleComment(
        conn: SessionConnection,
        clientId: string,
        msg: Record<string, unknown>,
    ): void {
        const outcome = this.store.transactionSync(() => {
            const stored = this.store.getClient(clientId);
            const author = {
                clientId,
                name: stored?.name ?? "",
                color: stored?.color ?? 0,
            };
            return applyCommentOp(this.store, author, msg.op, this.clock());
        });
        switch (outcome.kind) {
            case "changed":
                this.broadcast({ type: "comment", comment: outcome.comment });
                break;
            case "deleted":
                this.broadcast({
                    type: "commentDeleted",
                    commentId: outcome.commentId,
                });
                break;
            case "refused":
                conn.send({
                    type: "commentRefused",
                    commentId: outcome.commentId,
                    code: outcome.code,
                    message: outcome.message,
                });
                break;
        }
        this.log("comment", {
            clientId,
            outcome: outcome.kind,
            ...(outcome.kind === "refused" ? { code: outcome.code } : {}),
        });
    }

    private handleLeave(record: ConnectionRecord): void {
        const { clientId } = record;
        if (clientId !== null) {
            this.store.transactionSync(() => {
                const stored = this.store.getClient(clientId);
                if (stored) {
                    this.store.putClient({ ...stored, left: true });
                }
            });
            this.presenceByClient.delete(clientId);
            this.presenceRate.delete(clientId);
            this.log("client_left", { clientId });
        }
        this.detachConnection(record.conn.id);
        record.conn.close(1000, "left");
        this.broadcastMembers();
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    private tryPromoteStagedSnapshotsForSeqLocked(
        meta: SessionMeta,
        seq: number,
        now: number,
    ): number | null {
        const stagedList = this.store.listStagedSnapshotsForSeq(seq);
        const recorded = this.store.getChecksum(seq);
        const connectedCount = this.connectionByClientId.size;

        for (const staged of stagedList) {
            if (staged.claimedChecksum === null) continue;
            if (recorded && recorded.checksum !== staged.claimedChecksum) {
                this.store.deleteStagedSnapshot(staged.seq, staged.clientId);
                continue;
            }

            const corroboratedByOther =
                recorded !== null &&
                recorded.checksum === staged.claimedChecksum &&
                recorded.reporters.some((r) => r !== staged.clientId);

            const singleClientTrusted =
                connectedCount <= 1 &&
                (recorded === null ||
                    recorded.checksum === staged.claimedChecksum);

            if (!corroboratedByOther && !singleClientTrusted) {
                continue;
            }

            const chunks = this.store.getStagedSnapshotChunks(
                staged.seq,
                staged.clientId,
            );
            if (!chunks) {
                this.store.deleteStagedSnapshot(staged.seq, staged.clientId);
                continue;
            }

            this.store.putSnapshot(
                {
                    seq: staged.seq,
                    checksum: staged.claimedChecksum,
                    byteHash: staged.byteHash,
                    size: staged.size,
                    createdAt: now,
                    holdUntil: 0,
                },
                chunks,
            );

            if (!recorded) {
                this.store.putChecksum({
                    seq: staged.seq,
                    checksum: staged.claimedChecksum,
                    reporters: [staged.clientId],
                });
            }

            // Clear all staged snapshots for this seq now that one is accepted
            for (const other of stagedList) {
                this.store.deleteStagedSnapshot(other.seq, other.clientId);
            }

            if (
                meta.pendingSnapshotRequest &&
                staged.seq >= meta.pendingSnapshotRequest.seq
            ) {
                meta.pendingSnapshotRequest = null;
                this.store.setMeta(meta);
            }

            this.enforceRetentionLocked(meta, now);
            return staged.seq;
        }
        return null;
    }

    /**
     * Retention (ADR 0026 §7):
     * - Keep the two newest snapshots and the log from the older one.
     * - Keep any snapshot named in `welcome` or `catchUpFromSnapshot` for at least 5 minutes.
     */
    private enforceRetentionLocked(meta: SessionMeta, now: number): void {
        const snapshots = this.store.listSnapshots();
        if (snapshots.length <= 2) return;

        const olderKept = snapshots[snapshots.length - 2]!;
        for (let i = 0; i < snapshots.length - 2; i++) {
            const snap = snapshots[i]!;
            if (snap.holdUntil <= now) {
                this.store.deleteSnapshot(snap.seq);
            }
        }

        if (olderKept.seq >= meta.minLogSeq) {
            this.store.deleteEntriesUpTo(olderKept.seq);
            this.store.deleteChecksumsUpTo(olderKept.seq);
            meta.minLogSeq = olderKept.seq + 1;
            this.store.setMeta(meta);
        }
    }

    private maybeTriggerSnapshotRequest(meta: SessionMeta): void {
        if (this.connectionByClientId.size === 0) return;

        if (meta.pendingSnapshotRequest !== null) {
            // Re-ask next client if nothing arrived by the next checkpoint (ADR 0026 §7)
            if (
                meta.head >=
                meta.pendingSnapshotRequest.seq + CHECKPOINT_EVERY
            ) {
                this.requestSnapshotFromNextClient(meta);
            }
            return;
        }

        const newest = this.getNewestSnapshot();
        if (!newest) return;
        if (meta.head - newest.seq >= SNAPSHOT_EVERY) {
            this.requestSnapshotFromFirstJoined(meta);
        }
    }

    private requestSnapshotFromFirstJoined(meta: SessionMeta): void {
        const target = this.getFirstJoinedConnectedClient();
        if (!target) return;
        const seq = nextCheckpointAtOrAfter(meta.head);
        const req: PendingSnapshotRequest = {
            seq,
            currentClientId: target.clientId,
            requestedClientIds: [target.clientId],
        };
        this.store.setMeta({ ...meta, pendingSnapshotRequest: req });
        target.conn.send({ type: "snapshotRequest", seq });
        this.log("snapshot_requested", { seq, clientId: target.clientId });
    }

    private requestSnapshotFromNextClient(meta: SessionMeta): void {
        const pending = meta.pendingSnapshotRequest;
        if (!pending) return;
        const orderedConnected = this.getConnectedClientsByJoinOrder();
        if (orderedConnected.length === 0) return;

        let nextClient = orderedConnected.find(
            (c) => !pending.requestedClientIds.includes(c.clientId),
        );
        let requestedClientIds: string[];
        if (nextClient) {
            requestedClientIds = [
                ...pending.requestedClientIds,
                nextClient.clientId,
            ];
        } else {
            nextClient = orderedConnected[0]!;
            requestedClientIds = [nextClient.clientId];
        }

        const seq = nextCheckpointAtOrAfter(meta.head);
        const req: PendingSnapshotRequest = {
            seq,
            currentClientId: nextClient.clientId,
            requestedClientIds,
        };
        this.store.setMeta({ ...meta, pendingSnapshotRequest: req });
        nextClient.conn.send({ type: "snapshotRequest", seq });
        this.log("snapshot_re_requested", {
            seq,
            clientId: nextClient.clientId,
        });
    }

    private getNewestSnapshot(): StoredSnapshot | null {
        const snapshots = this.store.listSnapshots();
        return snapshots.length > 0 ? snapshots[snapshots.length - 1]! : null;
    }

    private getConnectedClientsByJoinOrder(): Array<{
        clientId: string;
        joinedAt: number;
        conn: SessionConnection;
    }> {
        const list: Array<{
            clientId: string;
            joinedAt: number;
            conn: SessionConnection;
        }> = [];
        for (const [clientId, rec] of this.connectionByClientId.entries()) {
            const stored = this.store.getClient(clientId);
            list.push({
                clientId,
                joinedAt: stored?.joinedAt ?? Number.MAX_SAFE_INTEGER,
                conn: rec.conn,
            });
        }
        list.sort((a, b) => {
            if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
            return a.clientId.localeCompare(b.clientId);
        });
        return list;
    }

    private getFirstJoinedConnectedClient(): {
        clientId: string;
        conn: SessionConnection;
    } | null {
        const list = this.getConnectedClientsByJoinOrder();
        return list.length > 0 ? list[0]! : null;
    }

    private allocateLowestFreeColor(): number {
        const used = new Set<number>();
        for (const clientId of this.connectionByClientId.keys()) {
            const stored = this.store.getClient(clientId);
            if (stored) used.add(stored.color);
        }
        let color = 0;
        while (used.has(color)) color++;
        return color;
    }

    private buildMembersList(): Member[] {
        const clients = this.store
            .listClients()
            .filter((c) => !c.left)
            .sort((a, b) => {
                if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
                return a.clientId.localeCompare(b.clientId);
            });
        return clients.map((c) => ({
            clientId: c.clientId,
            user: { name: c.name },
            color: c.color,
            joinedAt: c.joinedAt,
            connected: this.connectionByClientId.has(c.clientId),
            ...(c.role === "watch" ? { role: "watch" as const } : {}),
        }));
    }

    private broadcastMembers(excludeClientId?: string): void {
        const members = this.buildMembersList();
        this.broadcast({ type: "members", members }, excludeClientId);
    }

    private broadcast(message: ServerMessage, excludeClientId?: string): void {
        for (const [clientId, rec] of this.connectionByClientId.entries()) {
            if (excludeClientId !== undefined && clientId === excludeClientId) {
                continue;
            }
            rec.conn.send(message);
        }
    }

    private sendRejected(
        conn: SessionConnection,
        clientSeq: number,
        code: RejectionCode,
        message: string,
    ): void {
        conn.send({ type: "rejected", clientSeq, code, message });
    }

    private prunePresenceWindow(rate: PresenceRateState, now: number): void {
        const cutoff = now - 1000;
        while (rate.relayedAt.length > 0 && rate.relayedAt[0]! <= cutoff) {
            rate.relayedAt.shift();
        }
    }

    private flushPendingPresence(now: number): void {
        for (const [clientId, rate] of this.presenceRate.entries()) {
            if (!rate.hasPending) continue;
            if (!this.connectionByClientId.has(clientId)) {
                this.presenceRate.delete(clientId);
                continue;
            }
            this.prunePresenceWindow(rate, now);
            if (rate.relayedAt.length < MAX_PRESENCE_PER_SECOND) {
                const state = rate.pending;
                rate.hasPending = false;
                rate.pending = undefined;
                rate.relayedAt.push(now);
                this.broadcast({ type: "presence", clientId, state }, clientId);
            }
        }
    }

    private detachConnection(connId: string): void {
        const record = this.connections.get(connId);
        if (!record) return;
        this.connections.delete(connId);
        if (record.clientId !== null) {
            const current = this.connectionByClientId.get(record.clientId);
            if (current && current.conn.id === connId) {
                this.connectionByClientId.delete(record.clientId);
            }
        }
    }

    private log(event: string, detail?: Record<string, unknown>): void {
        if (!this.onLog) return;
        const meta = this.store.getMeta();
        this.onLog({
            at: this.clock(),
            sessionId: meta?.sessionId ?? "-",
            event,
            detail,
        });
    }
}
