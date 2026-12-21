import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
    DurableObjectSessionStore,
    type DurableObjectStorageLike,
} from "../../durable-object/src/sql-store";
import { MAX_CHUNK_BYTES, type ServerMessage } from "../protocol";
import { Session, sha256Hex, type SessionConnection } from "../referee";

/**
 * Adapts Node 24's built-in `node:sqlite` `DatabaseSync` to Cloudflare Durable Object's
 * `DurableObjectStorage` (`sql.exec(...).toArray()` + `transactionSync`).
 */
function createSqliteDoStorage(): {
    storage: DurableObjectStorageLike;
    close(): void;
} {
    const db = new DatabaseSync(":memory:");
    let txDepth = 0;

    const storage: DurableObjectStorageLike = {
        sql: {
            exec(query: string, ...bindings: unknown[]) {
                const stmt = db.prepare(query);
                const params = bindings.map((b) =>
                    b === undefined ? null : b,
                ) as Array<null | number | bigint | string | Uint8Array>;
                const trimmed = query.trimStart().toUpperCase();
                if (
                    trimmed.startsWith("SELECT") ||
                    trimmed.startsWith("PRAGMA")
                ) {
                    const rows = stmt.all(...params) as Record<
                        string,
                        unknown
                    >[];
                    return { toArray: () => rows };
                }
                stmt.run(...params);
                return { toArray: () => [] };
            },
        },
        transactionSync<T>(closure: () => T): T {
            if (txDepth > 0) {
                return closure();
            }
            txDepth++;
            db.exec("BEGIN IMMEDIATE");
            try {
                const result = closure();
                db.exec("COMMIT");
                return result;
            } catch (err) {
                db.exec("ROLLBACK");
                throw err;
            } finally {
                txDepth--;
            }
        },
    };

    return { storage, close: () => db.close() };
}

function makeFakeConn(id: string) {
    const messages: ServerMessage[] = [];
    const conn: SessionConnection = {
        id,
        send(m) {
            messages.push(structuredClone(m));
        },
        close() {},
    };
    return { conn, messages };
}

describe("DurableObjectSessionStore (SQLite schema, chunking, and restart)", () => {
    it("persists meta, clients, log, multi-MiB chunked snapshots/uploads, checksums, and survives restart", async () => {
        const { storage, close } = createSqliteDoStorage();
        try {
            const store1 = new DurableObjectSessionStore(storage);
            store1.initSchema();

            let now = 50_000;
            const session1 = new Session({
                store: store1,
                clock: () => now,
            });

            // Multi-MiB initial show (2 chunks)
            const initial = new Uint8Array(MAX_CHUNK_BYTES + 4096);
            for (let i = 0; i < initial.length; i++) initial[i] = i & 0xff;

            await session1.initialize({
                sessionId: "DO00000001",
                token: "secret-do-token",
                appVersion: "0.2.0",
                fileVersion: "21",
                showName: "SQLite DO Show",
                checksum: "chk-0",
                bytes: initial,
            });

            expect(
                Buffer.compare(session1.getSnapshot(0)!.bytes, initial),
            ).toBe(0);
            expect(store1.getSnapshotChunks(0)!.length).toBe(2);

            const alice1 = makeFakeConn("c-alice-1");
            session1.attachConnection(alice1.conn);
            session1.handleParsedMessage(alice1.conn, {
                type: "join",
                v: 1,
                clientId: "alice",
                appVersion: "0.2.0",
                fileVersion: "21",
                user: { name: "Alice" },
            });

            now += 100;
            session1.handleParsedMessage(alice1.conn, {
                type: "submit",
                v: 1,
                clientSeq: 1,
                baseSeq: 0,
                entry: {
                    kind: "command",
                    command: { id: "move", params: { dx: 3 } },
                },
            });

            // Replace upload > 1 MiB -> ordered as seq 2 and promoted to snapshot 2
            const replaceBytes = new Uint8Array(MAX_CHUNK_BYTES + 123);
            replaceBytes.fill(0x5a);
            const replaceHash = await sha256Hex(replaceBytes);
            await session1.putUpload("alice", 2, replaceBytes);

            now += 100;
            session1.handleParsedMessage(alice1.conn, {
                type: "submit",
                v: 1,
                clientSeq: 2,
                baseSeq: 1,
                entry: {
                    kind: "replace",
                    byteHash: replaceHash,
                    checksum: "chk-2",
                },
            });

            // Simulate DO eviction / restart: new store + Session over the SAME SQLite DB
            const store2 = new DurableObjectSessionStore(storage);
            store2.initSchema();
            const session2 = new Session({
                store: store2,
                clock: () => now,
            });

            expect((await session2.verifyToken("secret-do-token")).ok).toBe(
                true,
            );
            expect((await session2.verifyToken("wrong")).ok).toBe(false);
            expect(
                Buffer.compare(session2.getSnapshot(2)!.bytes, replaceBytes),
            ).toBe(0);

            const alice2 = makeFakeConn("c-alice-2");
            session2.attachConnection(alice2.conn);
            session2.handleParsedMessage(alice2.conn, {
                type: "join",
                v: 1,
                clientId: "alice",
                appVersion: "0.2.0",
                fileVersion: "21",
                user: { name: "Alice" },
            });

            const welcome = alice2.messages[0] as Extract<
                ServerMessage,
                { type: "welcome" }
            >;
            expect(welcome.type).toBe("welcome");
            expect(welcome.head).toBe(2);
            expect(welcome.lastClientSeq).toBe(2);
            expect(welcome.color).toBe(0);
            expect(welcome.snapshot.seq).toBe(2);

            // Resubmitting clientSeq 1 after restart is deduplicated from SQLite log
            alice2.messages.length = 0;
            session2.handleParsedMessage(alice2.conn, {
                type: "submit",
                v: 1,
                clientSeq: 1,
                baseSeq: 0,
                entry: {
                    kind: "command",
                    command: { id: "move", params: { dx: 3 } },
                },
            });
            expect(alice2.messages).toHaveLength(1);
            expect(alice2.messages[0]).toMatchObject({
                type: "ordered",
                entry: { seq: 1, clientId: "alice", clientSeq: 1 },
            });
            expect(store2.getMeta()!.head).toBe(2);
        } finally {
            close();
        }
    });
    it("keeps a watcher's role across a restart, and adds the role column to an older clients table", () => {
        const { storage, close } = createSqliteDoStorage();
        try {
            // A clients table from before watch-only seats
            storage.sql.exec(`CREATE TABLE clients (
                client_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                color INTEGER NOT NULL,
                joined_at INTEGER NOT NULL,
                last_client_seq INTEGER NOT NULL,
                last_seq INTEGER NOT NULL,
                left_flag INTEGER NOT NULL DEFAULT 0
            )`);
            storage.sql.exec(
                "INSERT INTO clients VALUES ('old', 'Old', 0, 1, 0, 0, 0)",
            );
            const store = new DurableObjectSessionStore(storage);
            store.initSchema();
            expect(store.getClient("old")?.role).toBeUndefined();
            store.putClient({
                clientId: "dana",
                name: "Dana",
                color: 1,
                joinedAt: 2,
                lastClientSeq: 0,
                lastSeq: 0,
                left: false,
                role: "watch",
            });
            const again = new DurableObjectSessionStore(storage);
            again.initSchema();
            expect(again.getClient("dana")?.role).toBe("watch");
            expect(again.getClient("old")?.role).toBeUndefined();
        } finally {
            close();
        }
    });
});
