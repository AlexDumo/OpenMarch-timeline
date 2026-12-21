import type { OrderedEntry, SessionComment } from "../../src/protocol";
import type {
    PendingSnapshotRequest,
    SessionMeta,
    SessionStore,
    StagedSnapshot,
    StoredChecksum,
    StoredClient,
    StoredSnapshot,
    StoredUpload,
} from "../../src/store";

export interface SqlStorageCursorLike {
    toArray(): Record<string, unknown>[];
}

export interface SqlStorageLike {
    exec(query: string, ...bindings: unknown[]): SqlStorageCursorLike;
}

export interface DurableObjectStorageLike {
    sql: SqlStorageLike;
    transactionSync<T>(closure: () => T): T;
}

function toUint8Array(val: unknown): Uint8Array {
    if (val instanceof Uint8Array) return val;
    if (val instanceof ArrayBuffer) return new Uint8Array(val);
    if (ArrayBuffer.isView(val)) {
        return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    }
    throw new Error("Expected BLOB value from Durable Object SQLite storage");
}

/**
 * `SessionStore` backed by Cloudflare Durable Object SQLite (`ctx.storage.sql` and
 * `ctx.storage.transactionSync`) (ADR 0026 §12).
 *
 * All snapshot and upload binaries are stored in chunks of at most 1 MiB, well below
 * DO SQLite's 8 MiB row/BLOB limit.
 */
export class DurableObjectSessionStore implements SessionStore {
    private readonly storage: DurableObjectStorageLike;
    private readonly sql: SqlStorageLike;

    constructor(storage: DurableObjectStorageLike) {
        this.storage = storage;
        this.sql = storage.sql;
    }

    initSchema(): void {
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS session_meta (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                session_id TEXT NOT NULL,
                token_hash TEXT NOT NULL,
                app_version TEXT NOT NULL,
                file_version TEXT NOT NULL,
                show_name TEXT NOT NULL,
                head INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                last_entry_at INTEGER,
                last_diverged_seq INTEGER,
                pending_snapshot_request TEXT,
                min_log_seq INTEGER NOT NULL
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS clients (
                client_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                color INTEGER NOT NULL,
                joined_at INTEGER NOT NULL,
                last_client_seq INTEGER NOT NULL,
                last_seq INTEGER NOT NULL,
                left_flag INTEGER NOT NULL DEFAULT 0,
                role TEXT
            )
        `);
        // Sessions made before watch-only seats have no role column: add it (absent = edit)
        const clientColumns = this.sql
            .exec("PRAGMA table_info(clients)")
            .toArray()
            .map((row) => String(row.name));
        if (!clientColumns.includes("role"))
            this.sql.exec("ALTER TABLE clients ADD COLUMN role TEXT");
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS log_entries (
                seq INTEGER PRIMARY KEY,
                client_id TEXT NOT NULL,
                client_seq INTEGER NOT NULL,
                user_name TEXT NOT NULL,
                at INTEGER NOT NULL,
                entry_json TEXT NOT NULL,
                UNIQUE(client_id, client_seq)
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS snapshots (
                seq INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                byte_hash TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                hold_until INTEGER NOT NULL
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS snapshot_chunks (
                seq INTEGER NOT NULL,
                chunk_idx INTEGER NOT NULL,
                data BLOB NOT NULL,
                PRIMARY KEY (seq, chunk_idx)
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS staged_snapshots (
                seq INTEGER NOT NULL,
                client_id TEXT NOT NULL,
                byte_hash TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                claimed_checksum TEXT,
                PRIMARY KEY (seq, client_id)
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS staged_snapshot_chunks (
                seq INTEGER NOT NULL,
                client_id TEXT NOT NULL,
                chunk_idx INTEGER NOT NULL,
                data BLOB NOT NULL,
                PRIMARY KEY (seq, client_id, chunk_idx)
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS uploads (
                client_id TEXT NOT NULL,
                client_seq INTEGER NOT NULL,
                byte_hash TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (client_id, client_seq)
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS upload_chunks (
                client_id TEXT NOT NULL,
                client_seq INTEGER NOT NULL,
                chunk_idx INTEGER NOT NULL,
                data BLOB NOT NULL,
                PRIMARY KEY (client_id, client_seq, chunk_idx)
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS comments (
                id TEXT PRIMARY KEY,
                at INTEGER NOT NULL,
                comment_json TEXT NOT NULL
            )
        `);
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS checksums (
                seq INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                reporters_json TEXT NOT NULL
            )
        `);
    }

    transactionSync<T>(fn: () => T): T {
        return this.storage.transactionSync(fn);
    }

    getMeta(): SessionMeta | null {
        const rows = this.sql
            .exec("SELECT * FROM session_meta WHERE id = 1")
            .toArray();
        const row = rows[0];
        if (!row) return null;
        return {
            sessionId: String(row.session_id),
            tokenHash: String(row.token_hash),
            appVersion: String(row.app_version),
            fileVersion: String(row.file_version),
            showName: String(row.show_name),
            head: Number(row.head),
            createdAt: Number(row.created_at),
            lastEntryAt:
                row.last_entry_at === null ? null : Number(row.last_entry_at),
            lastDivergedSeq:
                row.last_diverged_seq === null
                    ? null
                    : Number(row.last_diverged_seq),
            pendingSnapshotRequest:
                row.pending_snapshot_request === null
                    ? null
                    : (JSON.parse(
                          String(row.pending_snapshot_request),
                      ) as PendingSnapshotRequest),
            minLogSeq: Number(row.min_log_seq),
        };
    }

    setMeta(meta: SessionMeta): void {
        this.sql.exec(
            `INSERT INTO session_meta (
                id, session_id, token_hash, app_version, file_version, show_name,
                head, created_at, last_entry_at, last_diverged_seq,
                pending_snapshot_request, min_log_seq
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                session_id = excluded.session_id,
                token_hash = excluded.token_hash,
                app_version = excluded.app_version,
                file_version = excluded.file_version,
                show_name = excluded.show_name,
                head = excluded.head,
                created_at = excluded.created_at,
                last_entry_at = excluded.last_entry_at,
                last_diverged_seq = excluded.last_diverged_seq,
                pending_snapshot_request = excluded.pending_snapshot_request,
                min_log_seq = excluded.min_log_seq`,
            meta.sessionId,
            meta.tokenHash,
            meta.appVersion,
            meta.fileVersion,
            meta.showName,
            meta.head,
            meta.createdAt,
            meta.lastEntryAt,
            meta.lastDivergedSeq,
            meta.pendingSnapshotRequest
                ? JSON.stringify(meta.pendingSnapshotRequest)
                : null,
            meta.minLogSeq,
        );
    }

    getClient(clientId: string): StoredClient | null {
        const rows = this.sql
            .exec("SELECT * FROM clients WHERE client_id = ?", clientId)
            .toArray();
        const row = rows[0];
        if (!row) return null;
        return this.mapClient(row);
    }

    putClient(client: StoredClient): void {
        this.sql.exec(
            `INSERT INTO clients (
                client_id, name, color, joined_at, last_client_seq, last_seq, left_flag, role
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(client_id) DO UPDATE SET
                name = excluded.name,
                color = excluded.color,
                joined_at = excluded.joined_at,
                last_client_seq = excluded.last_client_seq,
                last_seq = excluded.last_seq,
                left_flag = excluded.left_flag,
                role = excluded.role`,
            client.clientId,
            client.name,
            client.color,
            client.joinedAt,
            client.lastClientSeq,
            client.lastSeq,
            client.left ? 1 : 0,
            client.role ?? null,
        );
    }

    listClients(): StoredClient[] {
        return this.sql
            .exec("SELECT * FROM clients")
            .toArray()
            .map((row) => this.mapClient(row));
    }

    appendEntry(entry: OrderedEntry): void {
        this.sql.exec(
            `INSERT INTO log_entries (seq, client_id, client_seq, user_name, at, entry_json)
             VALUES (?, ?, ?, ?, ?, ?)`,
            entry.seq,
            entry.clientId,
            entry.clientSeq,
            entry.user.name,
            entry.at,
            JSON.stringify(entry.entry),
        );
    }

    getEntryByClientSeq(
        clientId: string,
        clientSeq: number,
    ): OrderedEntry | null {
        const rows = this.sql
            .exec(
                "SELECT * FROM log_entries WHERE client_id = ? AND client_seq = ?",
                clientId,
                clientSeq,
            )
            .toArray();
        const row = rows[0];
        return row ? this.mapEntry(row) : null;
    }

    getEntriesFrom(fromSeq: number, limit: number): OrderedEntry[] {
        return this.sql
            .exec(
                "SELECT * FROM log_entries WHERE seq >= ? ORDER BY seq ASC LIMIT ?",
                fromSeq,
                limit,
            )
            .toArray()
            .map((row) => this.mapEntry(row));
    }

    deleteEntriesUpTo(maxSeq: number): void {
        this.sql.exec("DELETE FROM log_entries WHERE seq <= ?", maxSeq);
    }

    putSnapshot(snapshot: StoredSnapshot, chunks: Uint8Array[]): void {
        this.sql.exec(
            `INSERT INTO snapshots (seq, checksum, byte_hash, size, created_at, hold_until)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(seq) DO UPDATE SET
                checksum = excluded.checksum,
                byte_hash = excluded.byte_hash,
                size = excluded.size,
                created_at = excluded.created_at,
                hold_until = excluded.hold_until`,
            snapshot.seq,
            snapshot.checksum,
            snapshot.byteHash,
            snapshot.size,
            snapshot.createdAt,
            snapshot.holdUntil,
        );
        this.sql.exec(
            "DELETE FROM snapshot_chunks WHERE seq = ?",
            snapshot.seq,
        );
        for (let i = 0; i < chunks.length; i++) {
            this.sql.exec(
                "INSERT INTO snapshot_chunks (seq, chunk_idx, data) VALUES (?, ?, ?)",
                snapshot.seq,
                i,
                chunks[i]!,
            );
        }
    }

    getSnapshotMeta(seq: number): StoredSnapshot | null {
        const rows = this.sql
            .exec("SELECT * FROM snapshots WHERE seq = ?", seq)
            .toArray();
        const row = rows[0];
        return row ? this.mapSnapshot(row) : null;
    }

    getSnapshotChunks(seq: number): Uint8Array[] | null {
        const meta = this.getSnapshotMeta(seq);
        if (!meta) return null;
        return this.sql
            .exec(
                "SELECT data FROM snapshot_chunks WHERE seq = ? ORDER BY chunk_idx ASC",
                seq,
            )
            .toArray()
            .map((row) => toUint8Array(row.data));
    }

    listSnapshots(): StoredSnapshot[] {
        return this.sql
            .exec("SELECT * FROM snapshots ORDER BY seq ASC")
            .toArray()
            .map((row) => this.mapSnapshot(row));
    }

    updateSnapshotHold(seq: number, holdUntil: number): void {
        this.sql.exec(
            "UPDATE snapshots SET hold_until = MAX(hold_until, ?) WHERE seq = ?",
            holdUntil,
            seq,
        );
    }

    deleteSnapshot(seq: number): void {
        this.sql.exec("DELETE FROM snapshot_chunks WHERE seq = ?", seq);
        this.sql.exec("DELETE FROM snapshots WHERE seq = ?", seq);
    }

    putStagedSnapshot(staged: StagedSnapshot, chunks: Uint8Array[]): void {
        this.sql.exec(
            `INSERT INTO staged_snapshots (seq, client_id, byte_hash, size, created_at, claimed_checksum)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(seq, client_id) DO UPDATE SET
                byte_hash = excluded.byte_hash,
                size = excluded.size,
                created_at = excluded.created_at,
                claimed_checksum = excluded.claimed_checksum`,
            staged.seq,
            staged.clientId,
            staged.byteHash,
            staged.size,
            staged.createdAt,
            staged.claimedChecksum,
        );
        this.sql.exec(
            "DELETE FROM staged_snapshot_chunks WHERE seq = ? AND client_id = ?",
            staged.seq,
            staged.clientId,
        );
        for (let i = 0; i < chunks.length; i++) {
            this.sql.exec(
                `INSERT INTO staged_snapshot_chunks (seq, client_id, chunk_idx, data)
                 VALUES (?, ?, ?, ?)`,
                staged.seq,
                staged.clientId,
                i,
                chunks[i]!,
            );
        }
    }

    getStagedSnapshot(seq: number, clientId: string): StagedSnapshot | null {
        const rows = this.sql
            .exec(
                "SELECT * FROM staged_snapshots WHERE seq = ? AND client_id = ?",
                seq,
                clientId,
            )
            .toArray();
        const row = rows[0];
        return row ? this.mapStagedSnapshot(row) : null;
    }

    getStagedSnapshotChunks(
        seq: number,
        clientId: string,
    ): Uint8Array[] | null {
        const meta = this.getStagedSnapshot(seq, clientId);
        if (!meta) return null;
        return this.sql
            .exec(
                `SELECT data FROM staged_snapshot_chunks
                 WHERE seq = ? AND client_id = ?
                 ORDER BY chunk_idx ASC`,
                seq,
                clientId,
            )
            .toArray()
            .map((row) => toUint8Array(row.data));
    }

    listStagedSnapshotsForSeq(seq: number): StagedSnapshot[] {
        return this.sql
            .exec("SELECT * FROM staged_snapshots WHERE seq = ?", seq)
            .toArray()
            .map((row) => this.mapStagedSnapshot(row));
    }

    listAllStagedSnapshots(): StagedSnapshot[] {
        return this.sql
            .exec("SELECT * FROM staged_snapshots")
            .toArray()
            .map((row) => this.mapStagedSnapshot(row));
    }

    updateStagedSnapshotChecksum(
        seq: number,
        clientId: string,
        checksum: string,
    ): void {
        this.sql.exec(
            `UPDATE staged_snapshots SET claimed_checksum = ?
             WHERE seq = ? AND client_id = ?`,
            checksum,
            seq,
            clientId,
        );
    }

    deleteStagedSnapshot(seq: number, clientId: string): void {
        this.sql.exec(
            "DELETE FROM staged_snapshot_chunks WHERE seq = ? AND client_id = ?",
            seq,
            clientId,
        );
        this.sql.exec(
            "DELETE FROM staged_snapshots WHERE seq = ? AND client_id = ?",
            seq,
            clientId,
        );
    }

    putUpload(upload: StoredUpload, chunks: Uint8Array[]): void {
        this.sql.exec(
            `INSERT INTO uploads (client_id, client_seq, byte_hash, size, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(client_id, client_seq) DO UPDATE SET
                byte_hash = excluded.byte_hash,
                size = excluded.size,
                created_at = excluded.created_at`,
            upload.clientId,
            upload.clientSeq,
            upload.byteHash,
            upload.size,
            upload.createdAt,
        );
        this.sql.exec(
            "DELETE FROM upload_chunks WHERE client_id = ? AND client_seq = ?",
            upload.clientId,
            upload.clientSeq,
        );
        for (let i = 0; i < chunks.length; i++) {
            this.sql.exec(
                `INSERT INTO upload_chunks (client_id, client_seq, chunk_idx, data)
                 VALUES (?, ?, ?, ?)`,
                upload.clientId,
                upload.clientSeq,
                i,
                chunks[i]!,
            );
        }
    }

    getUpload(clientId: string, clientSeq: number): StoredUpload | null {
        const rows = this.sql
            .exec(
                "SELECT * FROM uploads WHERE client_id = ? AND client_seq = ?",
                clientId,
                clientSeq,
            )
            .toArray();
        const row = rows[0];
        return row ? this.mapUpload(row) : null;
    }

    getUploadChunks(clientId: string, clientSeq: number): Uint8Array[] | null {
        const meta = this.getUpload(clientId, clientSeq);
        if (!meta) return null;
        return this.sql
            .exec(
                `SELECT data FROM upload_chunks
                 WHERE client_id = ? AND client_seq = ?
                 ORDER BY chunk_idx ASC`,
                clientId,
                clientSeq,
            )
            .toArray()
            .map((row) => toUint8Array(row.data));
    }

    listUploads(): StoredUpload[] {
        return this.sql
            .exec("SELECT * FROM uploads")
            .toArray()
            .map((row) => this.mapUpload(row));
    }

    deleteUpload(clientId: string, clientSeq: number): void {
        this.sql.exec(
            "DELETE FROM upload_chunks WHERE client_id = ? AND client_seq = ?",
            clientId,
            clientSeq,
        );
        this.sql.exec(
            "DELETE FROM uploads WHERE client_id = ? AND client_seq = ?",
            clientId,
            clientSeq,
        );
    }

    getChecksum(seq: number): StoredChecksum | null {
        const rows = this.sql
            .exec("SELECT * FROM checksums WHERE seq = ?", seq)
            .toArray();
        const row = rows[0];
        if (!row) return null;
        return {
            seq: Number(row.seq),
            checksum: String(row.checksum),
            reporters: JSON.parse(String(row.reporters_json)) as string[],
        };
    }

    putChecksum(record: StoredChecksum): void {
        this.sql.exec(
            `INSERT INTO checksums (seq, checksum, reporters_json)
             VALUES (?, ?, ?)
             ON CONFLICT(seq) DO UPDATE SET
                checksum = excluded.checksum,
                reporters_json = excluded.reporters_json`,
            record.seq,
            record.checksum,
            JSON.stringify(record.reporters),
        );
    }

    deleteChecksum(seq: number): void {
        this.sql.exec("DELETE FROM checksums WHERE seq = ?", seq);
    }

    deleteChecksumsUpTo(maxSeq: number): void {
        this.sql.exec("DELETE FROM checksums WHERE seq <= ?", maxSeq);
    }

    listComments(): SessionComment[] {
        return this.sql
            .exec("SELECT comment_json FROM comments ORDER BY at, id")
            .toArray()
            .map((row) => JSON.parse(String(row.comment_json)));
    }

    getComment(id: string): SessionComment | null {
        const row = this.sql
            .exec("SELECT comment_json FROM comments WHERE id = ?", id)
            .toArray()[0];
        return row ? JSON.parse(String(row.comment_json)) : null;
    }

    putComment(comment: SessionComment): void {
        this.sql.exec(
            `INSERT INTO comments (id, at, comment_json) VALUES (?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET at = excluded.at, comment_json = excluded.comment_json`,
            comment.id,
            comment.at,
            JSON.stringify(comment),
        );
    }

    deleteComment(id: string): void {
        this.sql.exec("DELETE FROM comments WHERE id = ?", id);
    }

    private mapClient(row: Record<string, unknown>): StoredClient {
        return {
            clientId: String(row.client_id),
            name: String(row.name),
            color: Number(row.color),
            joinedAt: Number(row.joined_at),
            lastClientSeq: Number(row.last_client_seq),
            lastSeq: Number(row.last_seq),
            left: Number(row.left_flag) !== 0,
            ...(row.role === "watch" ? { role: "watch" as const } : {}),
        };
    }

    private mapEntry(row: Record<string, unknown>): OrderedEntry {
        return {
            seq: Number(row.seq),
            clientId: String(row.client_id),
            clientSeq: Number(row.client_seq),
            user: { name: String(row.user_name) },
            at: Number(row.at),
            entry: JSON.parse(String(row.entry_json)),
        };
    }

    private mapSnapshot(row: Record<string, unknown>): StoredSnapshot {
        return {
            seq: Number(row.seq),
            checksum: String(row.checksum),
            byteHash: String(row.byte_hash),
            size: Number(row.size),
            createdAt: Number(row.created_at),
            holdUntil: Number(row.hold_until),
        };
    }

    private mapStagedSnapshot(row: Record<string, unknown>): StagedSnapshot {
        return {
            seq: Number(row.seq),
            clientId: String(row.client_id),
            byteHash: String(row.byte_hash),
            size: Number(row.size),
            createdAt: Number(row.created_at),
            claimedChecksum:
                row.claimed_checksum === null
                    ? null
                    : String(row.claimed_checksum),
        };
    }

    private mapUpload(row: Record<string, unknown>): StoredUpload {
        return {
            clientId: String(row.client_id),
            clientSeq: Number(row.client_seq),
            byteHash: String(row.byte_hash),
            size: Number(row.size),
            createdAt: Number(row.created_at),
        };
    }
}
