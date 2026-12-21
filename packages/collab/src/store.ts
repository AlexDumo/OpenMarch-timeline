import {
    MAX_CHUNK_BYTES,
    type MemberRole,
    type OrderedEntry,
    type SessionComment,
} from "./protocol";

export interface PendingSnapshotRequest {
    seq: number;
    currentClientId: string;
    requestedClientIds: string[];
}

export interface SessionMeta {
    sessionId: string;
    tokenHash: string;
    appVersion: string;
    fileVersion: string;
    showName: string;
    head: number;
    createdAt: number;
    lastEntryAt: number | null;
    lastDivergedSeq: number | null;
    pendingSnapshotRequest: PendingSnapshotRequest | null;
    /** Lowest seq still present in the log (starts at 1; advances on compaction) */
    minLogSeq: number;
}

export interface StoredClient {
    clientId: string;
    name: string;
    color: number;
    joinedAt: number;
    lastClientSeq: number;
    lastSeq: number;
    left: boolean;
    /** What the client joined to do; absent means `edit` */
    role?: MemberRole;
}

export interface StoredSnapshot {
    seq: number;
    checksum: string;
    byteHash: string;
    size: number;
    createdAt: number;
    holdUntil: number;
}

export interface StagedSnapshot {
    seq: number;
    clientId: string;
    byteHash: string;
    size: number;
    createdAt: number;
    claimedChecksum: string | null;
}

export interface StoredUpload {
    clientId: string;
    clientSeq: number;
    byteHash: string;
    size: number;
    createdAt: number;
}

export interface StoredChecksum {
    seq: number;
    checksum: string;
    reporters: string[];
}

/**
 * Synchronous storage contract for one collaborative session (ADR 0026 §12).
 *
 * Implemented in memory (`InMemorySessionStore`) and over Cloudflare Durable Object SQLite
 * (`ctx.storage.sql` + `ctx.storage.transactionSync`).
 */
export interface SessionStore {
    transactionSync<T>(fn: () => T): T;

    // Session metadata
    getMeta(): SessionMeta | null;
    setMeta(meta: SessionMeta): void;

    // Clients
    getClient(clientId: string): StoredClient | null;
    putClient(client: StoredClient): void;
    listClients(): StoredClient[];

    // Ordered entry log
    appendEntry(entry: OrderedEntry): void;
    getEntryByClientSeq(
        clientId: string,
        clientSeq: number,
    ): OrderedEntry | null;
    getEntriesFrom(fromSeq: number, limit: number): OrderedEntry[];
    deleteEntriesUpTo(maxSeq: number): void;

    // Trusted snapshots (chunked <= 1 MiB)
    putSnapshot(snapshot: StoredSnapshot, chunks: Uint8Array[]): void;
    getSnapshotMeta(seq: number): StoredSnapshot | null;
    getSnapshotChunks(seq: number): Uint8Array[] | null;
    listSnapshots(): StoredSnapshot[];
    updateSnapshotHold(seq: number, holdUntil: number): void;
    deleteSnapshot(seq: number): void;

    // Staged snapshots (uploaded via PUT /snapshots/:seq, awaiting snapshotUploaded / trust)
    putStagedSnapshot(staged: StagedSnapshot, chunks: Uint8Array[]): void;
    getStagedSnapshot(seq: number, clientId: string): StagedSnapshot | null;
    getStagedSnapshotChunks(seq: number, clientId: string): Uint8Array[] | null;
    listStagedSnapshotsForSeq(seq: number): StagedSnapshot[];
    listAllStagedSnapshots(): StagedSnapshot[];
    updateStagedSnapshotChecksum(
        seq: number,
        clientId: string,
        checksum: string,
    ): void;
    deleteStagedSnapshot(seq: number, clientId: string): void;

    // Replace uploads (chunked <= 1 MiB, keyed by clientId + clientSeq)
    putUpload(upload: StoredUpload, chunks: Uint8Array[]): void;
    getUpload(clientId: string, clientSeq: number): StoredUpload | null;
    getUploadChunks(clientId: string, clientSeq: number): Uint8Array[] | null;
    listUploads(): StoredUpload[];
    deleteUpload(clientId: string, clientSeq: number): void;

    // Checksums (first reported per checkpoint seq, for the kept range)
    getChecksum(seq: number): StoredChecksum | null;
    putChecksum(record: StoredChecksum): void;
    deleteChecksum(seq: number): void;
    deleteChecksumsUpTo(maxSeq: number): void;

    // Comments: session data beside the log, never ordered or in a checksum
    listComments(): SessionComment[];
    getComment(id: string): SessionComment | null;
    putComment(comment: SessionComment): void;
    deleteComment(id: string): void;
}

/** Splits a byte buffer into chunks of at most `maxChunkBytes` (default 1 MiB). */
export function chunkBytes(
    bytes: Uint8Array,
    maxChunkBytes: number = MAX_CHUNK_BYTES,
): Uint8Array[] {
    if (bytes.byteLength === 0) {
        return [new Uint8Array(0)];
    }
    const chunks: Uint8Array[] = [];
    for (let offset = 0; offset < bytes.byteLength; offset += maxChunkBytes) {
        const end = Math.min(offset + maxChunkBytes, bytes.byteLength);
        chunks.push(bytes.slice(offset, end));
    }
    return chunks;
}

/** Concatenates chunks back into a single contiguous `Uint8Array`. */
export function concatChunks(chunks: Uint8Array[]): Uint8Array {
    let total = 0;
    for (const chunk of chunks) {
        total += chunk.byteLength;
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return result;
}

function cloneMeta(meta: SessionMeta): SessionMeta {
    return {
        ...meta,
        pendingSnapshotRequest: meta.pendingSnapshotRequest
            ? {
                  ...meta.pendingSnapshotRequest,
                  requestedClientIds: [
                      ...meta.pendingSnapshotRequest.requestedClientIds,
                  ],
              }
            : null,
    };
}

function cloneChunks(chunks: Uint8Array[]): Uint8Array[] {
    return chunks.map((c) => c.slice());
}

/** In-memory implementation of `SessionStore` for tests, harnesses, and local Node demos. */
export class InMemorySessionStore implements SessionStore {
    private meta: SessionMeta | null = null;
    private readonly clients = new Map<string, StoredClient>();
    private readonly log = new Map<number, OrderedEntry>();
    private readonly logByClientSeq = new Map<string, number>();
    private readonly snapshots = new Map<
        number,
        { meta: StoredSnapshot; chunks: Uint8Array[] }
    >();
    private readonly stagedSnapshots = new Map<
        string,
        { meta: StagedSnapshot; chunks: Uint8Array[] }
    >();
    private readonly uploads = new Map<
        string,
        { meta: StoredUpload; chunks: Uint8Array[] }
    >();
    private readonly checksums = new Map<number, StoredChecksum>();
    private readonly comments = new Map<string, SessionComment>();

    private static stagedKey(seq: number, clientId: string): string {
        return `${seq}\0${clientId}`;
    }

    private static uploadKey(clientId: string, clientSeq: number): string {
        return `${clientId}\0${clientSeq}`;
    }

    private static clientSeqKey(clientId: string, clientSeq: number): string {
        return `${clientId}\0${clientSeq}`;
    }

    transactionSync<T>(fn: () => T): T {
        return fn();
    }

    getMeta(): SessionMeta | null {
        return this.meta ? cloneMeta(this.meta) : null;
    }

    setMeta(meta: SessionMeta): void {
        this.meta = cloneMeta(meta);
    }

    getClient(clientId: string): StoredClient | null {
        const client = this.clients.get(clientId);
        return client ? { ...client } : null;
    }

    putClient(client: StoredClient): void {
        this.clients.set(client.clientId, { ...client });
    }

    listClients(): StoredClient[] {
        return Array.from(this.clients.values(), (c) => ({ ...c }));
    }

    appendEntry(entry: OrderedEntry): void {
        this.log.set(entry.seq, structuredClone(entry));
        this.logByClientSeq.set(
            InMemorySessionStore.clientSeqKey(entry.clientId, entry.clientSeq),
            entry.seq,
        );
    }

    getEntryByClientSeq(
        clientId: string,
        clientSeq: number,
    ): OrderedEntry | null {
        const seq = this.logByClientSeq.get(
            InMemorySessionStore.clientSeqKey(clientId, clientSeq),
        );
        if (seq === undefined) return null;
        const entry = this.log.get(seq);
        return entry ? structuredClone(entry) : null;
    }

    getEntriesFrom(fromSeq: number, limit: number): OrderedEntry[] {
        const result: OrderedEntry[] = [];
        const seqNumbers = Array.from(this.log.keys())
            .filter((seq) => seq >= fromSeq)
            .sort((a, b) => a - b);
        for (const seq of seqNumbers) {
            if (result.length >= limit) break;
            const entry = this.log.get(seq);
            if (entry) result.push(structuredClone(entry));
        }
        return result;
    }

    deleteEntriesUpTo(maxSeq: number): void {
        for (const [seq, entry] of this.log.entries()) {
            if (seq <= maxSeq) {
                this.log.delete(seq);
                this.logByClientSeq.delete(
                    InMemorySessionStore.clientSeqKey(
                        entry.clientId,
                        entry.clientSeq,
                    ),
                );
            }
        }
    }

    putSnapshot(snapshot: StoredSnapshot, chunks: Uint8Array[]): void {
        this.snapshots.set(snapshot.seq, {
            meta: { ...snapshot },
            chunks: cloneChunks(chunks),
        });
    }

    getSnapshotMeta(seq: number): StoredSnapshot | null {
        const snap = this.snapshots.get(seq);
        return snap ? { ...snap.meta } : null;
    }

    getSnapshotChunks(seq: number): Uint8Array[] | null {
        const snap = this.snapshots.get(seq);
        return snap ? cloneChunks(snap.chunks) : null;
    }

    listSnapshots(): StoredSnapshot[] {
        return Array.from(this.snapshots.values(), (s) => ({ ...s.meta })).sort(
            (a, b) => a.seq - b.seq,
        );
    }

    updateSnapshotHold(seq: number, holdUntil: number): void {
        const snap = this.snapshots.get(seq);
        if (snap) {
            snap.meta.holdUntil = Math.max(snap.meta.holdUntil, holdUntil);
        }
    }

    deleteSnapshot(seq: number): void {
        this.snapshots.delete(seq);
    }

    putStagedSnapshot(staged: StagedSnapshot, chunks: Uint8Array[]): void {
        this.stagedSnapshots.set(
            InMemorySessionStore.stagedKey(staged.seq, staged.clientId),
            {
                meta: { ...staged },
                chunks: cloneChunks(chunks),
            },
        );
    }

    getStagedSnapshot(seq: number, clientId: string): StagedSnapshot | null {
        const entry = this.stagedSnapshots.get(
            InMemorySessionStore.stagedKey(seq, clientId),
        );
        return entry ? { ...entry.meta } : null;
    }

    getStagedSnapshotChunks(
        seq: number,
        clientId: string,
    ): Uint8Array[] | null {
        const entry = this.stagedSnapshots.get(
            InMemorySessionStore.stagedKey(seq, clientId),
        );
        return entry ? cloneChunks(entry.chunks) : null;
    }

    listStagedSnapshotsForSeq(seq: number): StagedSnapshot[] {
        const out: StagedSnapshot[] = [];
        for (const item of this.stagedSnapshots.values()) {
            if (item.meta.seq === seq) out.push({ ...item.meta });
        }
        return out;
    }

    listAllStagedSnapshots(): StagedSnapshot[] {
        return Array.from(this.stagedSnapshots.values(), (s) => ({
            ...s.meta,
        }));
    }

    updateStagedSnapshotChecksum(
        seq: number,
        clientId: string,
        checksum: string,
    ): void {
        const entry = this.stagedSnapshots.get(
            InMemorySessionStore.stagedKey(seq, clientId),
        );
        if (entry) {
            entry.meta.claimedChecksum = checksum;
        }
    }

    deleteStagedSnapshot(seq: number, clientId: string): void {
        this.stagedSnapshots.delete(
            InMemorySessionStore.stagedKey(seq, clientId),
        );
    }

    putUpload(upload: StoredUpload, chunks: Uint8Array[]): void {
        this.uploads.set(
            InMemorySessionStore.uploadKey(upload.clientId, upload.clientSeq),
            {
                meta: { ...upload },
                chunks: cloneChunks(chunks),
            },
        );
    }

    getUpload(clientId: string, clientSeq: number): StoredUpload | null {
        const entry = this.uploads.get(
            InMemorySessionStore.uploadKey(clientId, clientSeq),
        );
        return entry ? { ...entry.meta } : null;
    }

    getUploadChunks(clientId: string, clientSeq: number): Uint8Array[] | null {
        const entry = this.uploads.get(
            InMemorySessionStore.uploadKey(clientId, clientSeq),
        );
        return entry ? cloneChunks(entry.chunks) : null;
    }

    listUploads(): StoredUpload[] {
        return Array.from(this.uploads.values(), (u) => ({ ...u.meta }));
    }

    deleteUpload(clientId: string, clientSeq: number): void {
        this.uploads.delete(
            InMemorySessionStore.uploadKey(clientId, clientSeq),
        );
    }

    getChecksum(seq: number): StoredChecksum | null {
        const rec = this.checksums.get(seq);
        return rec ? { ...rec, reporters: [...rec.reporters] } : null;
    }

    putChecksum(record: StoredChecksum): void {
        this.checksums.set(record.seq, {
            ...record,
            reporters: [...record.reporters],
        });
    }

    deleteChecksum(seq: number): void {
        this.checksums.delete(seq);
    }

    deleteChecksumsUpTo(maxSeq: number): void {
        for (const seq of this.checksums.keys()) {
            if (seq <= maxSeq) {
                this.checksums.delete(seq);
            }
        }
    }

    listComments(): SessionComment[] {
        return Array.from(this.comments.values(), (c) =>
            structuredClone(c),
        ).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    }

    getComment(id: string): SessionComment | null {
        const comment = this.comments.get(id);
        return comment ? structuredClone(comment) : null;
    }

    putComment(comment: SessionComment): void {
        this.comments.set(comment.id, structuredClone(comment));
    }

    deleteComment(id: string): void {
        this.comments.delete(id);
    }
}
