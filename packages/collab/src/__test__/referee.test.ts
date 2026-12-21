import { describe, expect, it } from "vitest";
import {
    CATCH_UP_PAGE,
    CLOSE_CODES,
    CREATE_HEADERS,
    HEAD_INTERVAL_MS,
    MAX_CHUNK_BYTES,
    MAX_MESSAGE_BYTES,
    MAX_PRESENCE_BYTES,
    MAX_PRESENCE_PER_SECOND,
    SNAPSHOT_EVERY,
    SNAPSHOT_HOLD_MS,
    SNAPSHOT_IDLE_MS,
    UPLOAD_TTL_MS,
    type OrderedEntry,
    type ServerMessage,
} from "../protocol";
import {
    createInMemoryReferee,
    type InMemoryConnection,
    type InMemoryReferee,
} from "../memory";
import { Session, sha256Hex, type SessionLogEvent } from "../referee";
import { InMemorySessionStore, chunkBytes, concatChunks } from "../store";

function createFakeClock(start = 1_700_000_000_000) {
    let now = start;
    return {
        clock: () => now,
        advance(ms: number) {
            now += ms;
        },
        set(ts: number) {
            now = ts;
        },
    };
}

function createDeterministicRandom(seed = 1) {
    let state = seed >>> 0;
    return (length: number): Uint8Array => {
        const out = new Uint8Array(length);
        for (let i = 0; i < length; i++) {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            out[i] = (state >>> 24) & 0xff;
        }
        return out;
    };
}

interface TestClient {
    conn: InMemoryConnection;
    messages: Array<ServerMessage | string>;
    closed: { code: number; reason: string } | null;
    drain(): Array<ServerMessage | string>;
}

async function connectClient(
    referee: InMemoryReferee,
    sessionId: string,
    token: string,
): Promise<TestClient> {
    const messages: Array<ServerMessage | string> = [];
    let closed: { code: number; reason: string } | null = null;
    const conn = referee.connect(
        sessionId,
        token,
        (msg) => messages.push(msg),
        (code, reason) => {
            closed = { code, reason };
        },
    );
    await conn.ready;
    return {
        conn,
        messages,
        get closed() {
            return closed;
        },
        drain() {
            return messages.splice(0, messages.length);
        },
    };
}

async function joinClient(
    referee: InMemoryReferee,
    sessionId: string,
    token: string,
    opts: {
        clientId: string;
        name?: string;
        appVersion?: string;
        fileVersion?: string;
        role?: "edit" | "watch";
    },
): Promise<TestClient> {
    const client = await connectClient(referee, sessionId, token);
    client.conn.send({
        type: "join",
        v: 1,
        clientId: opts.clientId,
        appVersion: opts.appVersion ?? "0.2.0",
        fileVersion: opts.fileVersion ?? "21",
        user: { name: opts.name ?? opts.clientId },
        ...(opts.role ? { role: opts.role } : {}),
    });
    return client;
}

function makeDefaultHeaders(overrides: Partial<Record<string, string>> = {}) {
    return {
        [CREATE_HEADERS.appVersion]: overrides.appVersion ?? "0.2.0",
        [CREATE_HEADERS.fileVersion]: overrides.fileVersion ?? "21",
        [CREATE_HEADERS.showName]: encodeURIComponent(
            overrides.showName ?? "Fall Show 2026",
        ),
        [CREATE_HEADERS.checksum]: overrides.checksum ?? "chk-0",
    };
}

describe("Collaboration referee (ADR 0026)", () => {
    it("creates a session with Crockford base32 id, base64url token, hashed token, and initial snapshot", async () => {
        const fakeClock = createFakeClock(1_000_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(42),
            origin: "http://127.0.0.1:8787",
        });

        const initialBytes = new Uint8Array([10, 20, 30, 40]);
        const created = await referee.createSession(
            initialBytes,
            makeDefaultHeaders(),
        );

        expect(created.sessionId).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
        expect(created.token).toMatch(/^[A-Za-z0-9_-]{22}$/);
        expect(created.joinUrl).toBe(
            `http://127.0.0.1:8787/s/${created.sessionId}#${created.token}`,
        );

        // Token is stored as SHA-256 hash, never plaintext
        const meta = referee.getStore(created.sessionId)!.getMeta()!;
        expect(meta.tokenHash).toBe(await sha256Hex(created.token));
        expect(meta.tokenHash).not.toBe(created.token);
        expect(meta.showName).toBe("Fall Show 2026");

        const snap0 = await referee.getSnapshot(
            created.sessionId,
            created.token,
            0,
        );
        expect(Array.from(snap0)).toEqual([10, 20, 30, 40]);
    });

    it("orders commands sequentially and broadcasts ordered entries to everyone including sender", async () => {
        const fakeClock = createFakeClock(50_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(1),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([1, 2, 3]),
            makeDefaultHeaders(),
        );

        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
            name: "Alice",
        });
        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
            name: "Bob",
        });

        const aliceWelcome = alice.messages[0] as Extract<
            ServerMessage,
            { type: "welcome" }
        >;
        const bobWelcome = bob.messages[0] as Extract<
            ServerMessage,
            { type: "welcome" }
        >;
        expect(aliceWelcome.type).toBe("welcome");
        expect(aliceWelcome.color).toBe(0);
        expect(bobWelcome.type).toBe("welcome");
        expect(bobWelcome.color).toBe(1);
        expect(bobWelcome.members).toHaveLength(2);

        alice.drain();
        bob.drain();

        fakeClock.advance(250);
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: {
                kind: "command",
                command: { id: "movePerformers", params: { dx: 2 } },
            },
        });

        fakeClock.advance(250);
        bob.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0, // commands are accepted at any baseSeq <= head
            entry: {
                kind: "command",
                command: { id: "insertCounts", params: { counts: 8 } },
            },
        });

        const aliceMsgs = alice.drain() as Extract<
            ServerMessage,
            { type: "ordered" }
        >[];
        const bobMsgs = bob.drain() as Extract<
            ServerMessage,
            { type: "ordered" }
        >[];

        expect(aliceMsgs).toHaveLength(2);
        expect(bobMsgs).toHaveLength(2);
        expect(aliceMsgs[0]!.entry.seq).toBe(1);
        expect(aliceMsgs[0]!.entry.clientId).toBe("alice");
        expect(aliceMsgs[0]!.entry.at).toBe(50_250);
        expect(aliceMsgs[1]!.entry.seq).toBe(2);
        expect(aliceMsgs[1]!.entry.clientId).toBe("bob");
        expect(aliceMsgs[1]!.entry.at).toBe(50_500);
        expect(bobMsgs).toEqual(aliceMsgs);

        // Heartbeat `head` after 10 s and ping/pong
        alice.conn.send("ping");
        expect(alice.drain()).toEqual(["pong"]);

        fakeClock.advance(HEAD_INTERVAL_MS);
        referee.tick(sessionId);
        expect(alice.drain()).toEqual([{ type: "head", head: 2 }]);
        expect(bob.drain()).toEqual([{ type: "head", head: 2 }]);
    });

    it("handles idempotent resubmits (sender only) and rejects out_of_order clientSeq", async () => {
        const fakeClock = createFakeClock(10_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(2),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([1]),
            makeDefaultHeaders(),
        );

        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
        });
        alice.drain();
        bob.drain();

        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: { kind: "command", command: { id: "c1", params: {} } },
        });
        const firstOrdered = (
            alice.drain()[0] as Extract<ServerMessage, { type: "ordered" }>
        ).entry;
        expect(firstOrdered.seq).toBe(1);
        expect(bob.drain()).toHaveLength(1);

        // Resubmit clientSeq 1 -> exact same ordered entry to sender only
        fakeClock.advance(500);
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: { kind: "command", command: { id: "c1", params: {} } },
        });
        expect(alice.drain()).toEqual([
            { type: "ordered", entry: firstOrdered },
        ]);
        expect(bob.drain()).toEqual([]);
        expect(referee.getStore(sessionId)!.getMeta()!.head).toBe(1);

        // Gap clientSeq 3 -> rejected out_of_order
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 3,
            baseSeq: 1,
            entry: { kind: "command", command: { id: "c3", params: {} } },
        });
        const rej = alice.drain()[0] as Extract<
            ServerMessage,
            { type: "rejected" }
        >;
        expect(rej.type).toBe("rejected");
        expect(rej.clientSeq).toBe(3);
        expect(rej.code).toBe("out_of_order");
        expect(bob.drain()).toEqual([]);

        // Next valid clientSeq 2 still works
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 2,
            baseSeq: 1,
            entry: { kind: "command", command: { id: "c2", params: {} } },
        });
        const secondOrdered = alice.drain()[0] as Extract<
            ServerMessage,
            { type: "ordered" }
        >;
        expect(secondOrdered.entry.seq).toBe(2);
    });

    it("supports paged catchUp (200/page with more flag) and catchUpFromSnapshot after truncation", async () => {
        const fakeClock = createFakeClock(100_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(3),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([0]),
            makeDefaultHeaders(),
        );

        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        alice.drain();

        // Submit 450 entries (1..450)
        for (let i = 1; i <= 450; i++) {
            alice.conn.send({
                type: "submit",
                v: 1,
                clientSeq: i,
                baseSeq: i - 1,
                entry: {
                    kind: "command",
                    command: { id: "step", params: { i } },
                },
            });
        }
        alice.drain();

        // Paged catchUp from seq 1 -> 200 + 200 + 50
        alice.conn.send({ type: "catchUp", v: 1, fromSeq: 1 });
        const page1 = alice.drain()[0] as Extract<
            ServerMessage,
            { type: "catchUp" }
        >;
        expect(page1.type).toBe("catchUp");
        expect(page1.entries).toHaveLength(CATCH_UP_PAGE);
        expect(page1.entries[0]!.seq).toBe(1);
        expect(page1.entries[199]!.seq).toBe(200);
        expect(page1.head).toBe(450);
        expect(page1.more).toBe(true);

        alice.conn.send({ type: "catchUp", v: 1, fromSeq: 201 });
        const page2 = alice.drain()[0] as Extract<
            ServerMessage,
            { type: "catchUp" }
        >;
        expect(page2.entries).toHaveLength(200);
        expect(page2.entries[0]!.seq).toBe(201);
        expect(page2.entries[199]!.seq).toBe(400);
        expect(page2.more).toBe(true);

        alice.conn.send({ type: "catchUp", v: 1, fromSeq: 401 });
        const page3 = alice.drain()[0] as Extract<
            ServerMessage,
            { type: "catchUp" }
        >;
        expect(page3.entries).toHaveLength(50);
        expect(page3.entries[0]!.seq).toBe(401);
        expect(page3.entries[49]!.seq).toBe(450);
        expect(page3.more).toBe(false);

        // Upload two snapshots at seq 200 and seq 400 (single client -> trusted immediately)
        const bytes200 = new Uint8Array([2, 0, 0]);
        const hash200 = await sha256Hex(bytes200);
        await referee.putSnapshot(sessionId, token, 200, "alice", bytes200);
        alice.conn.send({
            type: "snapshotUploaded",
            v: 1,
            seq: 200,
            checksum: "chk-200",
            byteHash: hash200,
        });

        const bytes400 = new Uint8Array([4, 0, 0]);
        const hash400 = await sha256Hex(bytes400);
        await referee.putSnapshot(sessionId, token, 400, "alice", bytes400);
        alice.conn.send({
            type: "snapshotUploaded",
            v: 1,
            seq: 400,
            checksum: "chk-400",
            byteHash: hash400,
        });
        alice.drain();

        // Log entries <= 200 are now compacted! CatchUp from 50 -> catchUpFromSnapshot (400)
        alice.conn.send({ type: "catchUp", v: 1, fromSeq: 50 });
        const fromSnap = alice.drain()[0] as Extract<
            ServerMessage,
            { type: "catchUpFromSnapshot" }
        >;
        expect(fromSnap.type).toBe("catchUpFromSnapshot");
        expect(fromSnap.snapshot.seq).toBe(400);
        expect(fromSnap.snapshot.checksum).toBe("chk-400");
        expect(fromSnap.snapshot.byteHash).toBe(hash400);

        // CatchUp from 201 still works from the retained log
        alice.conn.send({ type: "catchUp", v: 1, fromSeq: 201 });
        const retained = alice.drain()[0] as Extract<
            ServerMessage,
            { type: "catchUp" }
        >;
        expect(retained.type).toBe("catchUp");
        expect(retained.entries[0]!.seq).toBe(201);

        // Resubmit of a truncated entry (clientSeq 10) sends nothing (ADR §5)
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 10,
            baseSeq: 9,
            entry: {
                kind: "command",
                command: { id: "step", params: { i: 10 } },
            },
        });
        expect(alice.drain()).toEqual([]);
    });

    it("refuses bad_token, session_not_found, version_mismatch, protocol_mismatch, session_full with exact close codes", async () => {
        const referee = createInMemoryReferee({
            random: createDeterministicRandom(4),
            maxMembers: 1,
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([1]),
            makeDefaultHeaders({ appVersion: "0.2.0", fileVersion: "21" }),
        );

        // 1. session_not_found -> 4004
        const notFound = await connectClient(referee, "MISSING123", token);
        expect(notFound.messages[0]).toMatchObject({
            type: "refused",
            code: "session_not_found",
        });
        expect(notFound.closed?.code).toBe(CLOSE_CODES.session_not_found);

        // 2. bad_token -> 4001
        const badToken = await connectClient(referee, sessionId, "wrong-token");
        expect(badToken.messages[0]).toMatchObject({
            type: "refused",
            code: "bad_token",
        });
        expect(badToken.closed?.code).toBe(CLOSE_CODES.bad_token);

        // 3. version_mismatch (appVersion) -> 4002 with required versions
        const badApp = await joinClient(referee, sessionId, token, {
            clientId: "old-app",
            appVersion: "0.1.9",
            fileVersion: "21",
        });
        expect(badApp.messages[0]).toMatchObject({
            type: "refused",
            code: "version_mismatch",
            required: { appVersion: "0.2.0", fileVersion: "21" },
        });
        expect(badApp.closed?.code).toBe(CLOSE_CODES.version_mismatch);

        // 4. version_mismatch (fileVersion) -> 4002
        const badFile = await joinClient(referee, sessionId, token, {
            clientId: "old-file",
            appVersion: "0.2.0",
            fileVersion: "20",
        });
        expect(badFile.messages[0]).toMatchObject({
            type: "refused",
            code: "version_mismatch",
            required: { appVersion: "0.2.0", fileVersion: "21" },
        });
        expect(badFile.closed?.code).toBe(CLOSE_CODES.version_mismatch);

        // 5. protocol_mismatch -> 4003
        const badProto = await connectClient(referee, sessionId, token);
        badProto.conn.send({
            type: "join",
            v: 2,
            clientId: "v2",
            appVersion: "0.2.0",
            fileVersion: "21",
            user: { name: "V2" },
        });
        expect(badProto.messages[0]).toMatchObject({
            type: "refused",
            code: "protocol_mismatch",
        });
        expect(badProto.closed?.code).toBe(CLOSE_CODES.protocol_mismatch);

        // 6. session_full -> 4005
        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        expect(alice.messages[0]).toMatchObject({ type: "welcome" });

        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
        });
        expect(bob.messages[0]).toMatchObject({
            type: "refused",
            code: "session_full",
        });
        expect(bob.closed?.code).toBe(CLOSE_CODES.session_full);

        // 7. Oversized message (> 1 MiB) -> too_large
        alice.drain();
        alice.conn.send("x".repeat(MAX_MESSAGE_BYTES + 10));
        expect(alice.drain()[0]).toMatchObject({
            type: "error",
            code: "too_large",
        });
    });

    it("enforces undo/redo not_newest_step via stored per-client lastSeq even after log truncation", async () => {
        const fakeClock = createFakeClock(10_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(5),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([1]),
            makeDefaultHeaders(),
        );

        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
        });
        alice.drain();
        bob.drain();

        // Alice submits seq 1, undoes seq 1 -> seq 2, redoes seq 2 -> seq 3 (all hers)
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: { kind: "command", command: { id: "a1", params: {} } },
        });
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 2,
            baseSeq: 1,
            entry: { kind: "undo", targetSeq: 1, expectGroup: 1 },
        });
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 3,
            baseSeq: 2,
            entry: { kind: "redo", targetSeq: 2, expectGroup: 1 },
        });
        const aliceEvents = alice.drain() as Extract<
            ServerMessage,
            { type: "ordered" }
        >[];
        expect(aliceEvents.map((e) => e.entry.seq)).toEqual([1, 2, 3]);
        bob.drain();

        // Bob submits seq 4
        bob.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 3,
            entry: { kind: "command", command: { id: "b1", params: {} } },
        });
        alice.drain();
        bob.drain();

        // Alice tries to undo seq 3 -> rejected not_newest_step because Bob has lastSeq = 4 > 3
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 4,
            baseSeq: 4,
            entry: { kind: "undo", targetSeq: 3, expectGroup: 1 },
        });
        expect(alice.drain()[0]).toMatchObject({
            type: "rejected",
            clientSeq: 4,
            code: "not_newest_step",
        });

        // Compact the log past seq 4 via two ordered replaces (counts as snapshots: seq 5 and seq 6)
        const rep5 = new Uint8Array([5]);
        const hash5 = await sha256Hex(rep5);
        await referee.putUpload(sessionId, token, "bob", 2, rep5);
        bob.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 2,
            baseSeq: 4,
            entry: { kind: "replace", byteHash: hash5, checksum: "chk-5" },
        });

        const rep6 = new Uint8Array([6]);
        const hash6 = await sha256Hex(rep6);
        await referee.putUpload(sessionId, token, "bob", 3, rep6);
        bob.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 3,
            baseSeq: 5,
            entry: { kind: "replace", byteHash: hash6, checksum: "chk-6" },
        });
        alice.drain();
        bob.drain();

        // Confirm log entries <= 5 are actually truncated
        const store = referee.getStore(sessionId)!;
        expect(store.getMeta()!.minLogSeq).toBe(6);
        expect(store.getEntryByClientSeq("alice", 3)).toBeNull();

        // Alice STILL cannot undo seq 3 (even though log is truncated!) because Bob's lastSeq is 6
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 4,
            baseSeq: 6,
            entry: { kind: "undo", targetSeq: 3, expectGroup: 1 },
        });
        expect(alice.drain()[0]).toMatchObject({
            type: "rejected",
            clientSeq: 4,
            code: "not_newest_step",
        });

        // Rejected submit did not consume clientSeq 4: Alice can now submit a command at clientSeq 4
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 4,
            baseSeq: 6,
            entry: { kind: "command", command: { id: "a4", params: {} } },
        });
        expect(alice.drain()[0]).toMatchObject({
            type: "ordered",
            entry: { seq: 7, clientId: "alice", clientSeq: 4 },
        });
    });

    it("accepts row changes only when no other client's entry came after their base (compare-and-swap)", async () => {
        const fakeClock = createFakeClock(20_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(7),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([0]),
            makeDefaultHeaders(),
        );
        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
        });
        alice.drain();
        bob.drain();
        const changes = (label: string) => ({
            kind: "changes" as const,
            label,
            changes: [["marchers", "base64"]] as [string, string][],
            sequences: [["marchers", 3]] as [string, number][],
        });
        const submit = (
            who: TestClient,
            clientSeq: number,
            baseSeq: number,
            label: string,
        ) =>
            who.conn.send({
                type: "submit",
                v: 1,
                clientSeq,
                baseSeq,
                entry: changes(label),
            });
        const lastOf = (who: TestClient) => {
            const all = who.drain();
            return all[all.length - 1] as ServerMessage;
        };

        // Alice sends two in a row, both made on 0: her own earlier entry is in her state
        submit(alice, 1, 0, "a1");
        submit(alice, 2, 0, "a2");
        const ordered = alice.drain() as Extract<
            ServerMessage,
            { type: "ordered" }
        >[];
        expect(ordered.map((m) => [m.type, m.entry.seq])).toEqual([
            ["ordered", 1],
            ["ordered", 2],
        ]);
        // The referee passes the changes on as they came: it never reads them
        expect(ordered[0]!.entry.entry).toEqual(changes("a1"));
        bob.drain();

        // Bob's were made on 0, before Alice's: refused, and what he sent after it too
        submit(bob, 1, 0, "b1");
        submit(bob, 2, 0, "b2");
        const refused = bob.drain() as Extract<
            ServerMessage,
            { type: "rejected" }
        >[];
        expect(refused.map((m) => [m.type, m.clientSeq, m.code])).toEqual([
            ["rejected", 1, "stale_base"],
            ["rejected", 2, "out_of_order"],
        ]);
        expect(alice.drain()).toEqual([]);

        // Made again on the head, it is taken
        submit(bob, 1, 2, "b1 again");
        expect(lastOf(bob)).toMatchObject({
            type: "ordered",
            entry: { seq: 3, clientId: "bob" },
        });
        // Now Alice is the one behind
        alice.drain();
        submit(alice, 3, 2, "a3");
        expect(lastOf(alice)).toMatchObject({
            type: "rejected",
            clientSeq: 3,
            code: "stale_base",
        });
        // A base ahead of the head, or a payload that isn't changes, is malformed
        submit(alice, 3, 9, "a3");
        expect(lastOf(alice)).toMatchObject({
            type: "rejected",
            code: "malformed",
        });
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 3,
            baseSeq: 3,
            entry: { kind: "changes", label: "x", changes: "nope" },
        });
        expect(lastOf(alice)).toMatchObject({
            type: "rejected",
            code: "malformed",
        });
    });

    it("enforces replace stale_base, unknown_upload, promotes ordered replace to snapshot, and expires unreferenced uploads after 10 min", async () => {
        const fakeClock = createFakeClock(20_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(6),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([0]),
            makeDefaultHeaders(),
        );

        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
        });
        alice.drain();
        bob.drain();

        // Bob advances head to 1
        bob.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: { kind: "command", command: { id: "b1", params: {} } },
        });
        alice.drain();
        bob.drain();

        // Alice tries replace with stale baseSeq = 0 (head is 1) -> stale_base
        const bytesA = new Uint8Array([1, 2, 3, 4]);
        const hashA = await sha256Hex(bytesA);
        await referee.putUpload(sessionId, token, "alice", 1, bytesA);
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: { kind: "replace", byteHash: hashA, checksum: "chk-a" },
        });
        expect(alice.drain()[0]).toMatchObject({
            type: "rejected",
            clientSeq: 1,
            code: "stale_base",
        });

        // Wrong byteHash -> unknown_upload
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 1,
            entry: {
                kind: "replace",
                byteHash: "0000deadbeef",
                checksum: "chk-a",
            },
        });
        expect(alice.drain()[0]).toMatchObject({
            type: "rejected",
            clientSeq: 1,
            code: "unknown_upload",
        });

        // Missing upload (clientSeq 1 from bob never uploaded; wait bob is at clientSeq 2)
        bob.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 2,
            baseSeq: 1,
            entry: { kind: "replace", byteHash: hashA, checksum: "chk-b" },
        });
        expect(bob.drain()[0]).toMatchObject({
            type: "rejected",
            clientSeq: 2,
            code: "unknown_upload",
        });

        // Valid multi-chunk (> 1 MiB) replace at baseSeq === head (1) -> ordered at seq 2 & stored as snapshot 2
        const bigBytes = new Uint8Array(MAX_CHUNK_BYTES + 12345);
        for (let i = 0; i < bigBytes.length; i++) bigBytes[i] = i & 0xff;
        const bigHash = await sha256Hex(bigBytes);
        await referee.putUpload(sessionId, token, "alice", 1, bigBytes);

        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 1,
            entry: { kind: "replace", byteHash: bigHash, checksum: "chk-big" },
        });
        const ordered = alice.drain()[0] as Extract<
            ServerMessage,
            { type: "ordered" }
        >;
        expect(ordered.type).toBe("ordered");
        expect(ordered.entry.seq).toBe(2);
        expect(ordered.entry.entry).toEqual({
            kind: "replace",
            byteHash: bigHash,
            checksum: "chk-big",
        });

        // Stored in <= 1 MiB chunks and downloadable at snapshots/2
        const storedChunks = referee.getStore(sessionId)!.getSnapshotChunks(2)!;
        expect(storedChunks.length).toBe(2);
        expect(storedChunks[0]!.byteLength).toBe(MAX_CHUNK_BYTES);
        expect(storedChunks[1]!.byteLength).toBe(12345);
        const downloaded = await referee.getSnapshot(sessionId, token, 2);
        expect(Buffer.compare(downloaded, bigBytes)).toBe(0);

        // Unreferenced upload is deleted after 10 min
        await referee.putUpload(
            sessionId,
            token,
            "bob",
            2,
            new Uint8Array([9, 9, 9]),
        );
        expect(referee.getStore(sessionId)!.getUpload("bob", 2)).not.toBeNull();

        fakeClock.advance(UPLOAD_TTL_MS - 1);
        referee.tick(sessionId);
        expect(referee.getStore(sessionId)!.getUpload("bob", 2)).not.toBeNull();

        fakeClock.advance(1);
        referee.tick(sessionId);
        expect(referee.getStore(sessionId)!.getUpload("bob", 2)).toBeNull();
    });

    it("enforces snapshot requests (200 entries, re-ask next client at next checkpoint, 30 s idle >= 20), trust rules, and 5-minute retention hold", async () => {
        const fakeClock = createFakeClock(1_000_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(7),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([0]),
            makeDefaultHeaders(),
        );

        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        fakeClock.advance(10);
        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
        });
        // Snapshot 0 was named in welcome -> held for 5 min from t = 1_000_010
        alice.drain();
        bob.drain();

        // Test idle snapshot trigger: 19 entries + 30 s -> NO request
        for (let i = 1; i <= 19; i++) {
            alice.conn.send({
                type: "submit",
                v: 1,
                clientSeq: i,
                baseSeq: i - 1,
                entry: { kind: "command", command: { id: "c", params: { i } } },
            });
        }
        alice.drain();
        bob.drain();

        fakeClock.advance(SNAPSHOT_IDLE_MS);
        referee.tick(sessionId);
        expect(
            alice
                .drain()
                .filter(
                    (m) =>
                        typeof m !== "string" && m.type === "snapshotRequest",
                ),
        ).toEqual([]);

        // 20th entry + 30 s -> snapshotRequest sent to first-joined (alice) at checkpoint seq >= head (50)
        alice.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 20,
            baseSeq: 19,
            entry: { kind: "command", command: { id: "c", params: { i: 20 } } },
        });
        alice.drain();
        bob.drain();

        fakeClock.advance(SNAPSHOT_IDLE_MS);
        referee.tick(sessionId);
        const idleReq = alice
            .drain()
            .find(
                (m): m is Extract<ServerMessage, { type: "snapshotRequest" }> =>
                    typeof m !== "string" && m.type === "snapshotRequest",
            );
        expect(idleReq).toEqual({ type: "snapshotRequest", seq: 50 });
        expect(
            bob
                .drain()
                .filter(
                    (m) =>
                        typeof m !== "string" && m.type === "snapshotRequest",
                ),
        ).toEqual([]);

        // Advance to seq 100 without Alice uploading -> re-asks next client (Bob) at seq 100!
        for (let i = 21; i <= 100; i++) {
            alice.conn.send({
                type: "submit",
                v: 1,
                clientSeq: i,
                baseSeq: i - 1,
                entry: { kind: "command", command: { id: "c", params: { i } } },
            });
        }
        alice.drain();
        const bobReReq = bob
            .drain()
            .find(
                (m): m is Extract<ServerMessage, { type: "snapshotRequest" }> =>
                    typeof m !== "string" && m.type === "snapshotRequest",
            );
        expect(bobReReq).toEqual({ type: "snapshotRequest", seq: 100 });

        // Snapshot trust: bad byteHash is rejected
        const snap100Bytes = new Uint8Array([1, 0, 0]);
        const snap100Hash = await sha256Hex(snap100Bytes);
        await referee.putSnapshot(sessionId, token, 100, "bob", snap100Bytes);
        bob.conn.send({
            type: "snapshotUploaded",
            v: 1,
            seq: 100,
            checksum: "chk-100",
            byteHash: "wrong-hash",
        });
        expect(referee.getStore(sessionId)!.getSnapshotMeta(100)).toBeNull();

        // Snapshot trust: mismatching checksum vs another client's reported checksum is rejected
        alice.conn.send({
            type: "checksum",
            v: 1,
            seq: 100,
            checksum: "chk-100-good",
        });
        await referee.putSnapshot(sessionId, token, 100, "bob", snap100Bytes);
        bob.conn.send({
            type: "snapshotUploaded",
            v: 1,
            seq: 100,
            checksum: "chk-100-evil",
            byteHash: snap100Hash,
        });
        expect(referee.getStore(sessionId)!.getSnapshotMeta(100)).toBeNull();

        // Snapshot trust: matching checksum corroborated by Alice -> accepted!
        await referee.putSnapshot(sessionId, token, 100, "bob", snap100Bytes);
        bob.conn.send({
            type: "snapshotUploaded",
            v: 1,
            seq: 100,
            checksum: "chk-100-good",
            byteHash: snap100Hash,
        });
        expect(
            referee.getStore(sessionId)!.getSnapshotMeta(100),
        ).not.toBeNull();

        // Advance 200 more entries to seq 300 -> triggers 200-entry snapshotRequest to Alice (first-joined)
        for (let i = 101; i <= 100 + SNAPSHOT_EVERY; i++) {
            alice.conn.send({
                type: "submit",
                v: 1,
                clientSeq: i,
                baseSeq: i - 1,
                entry: { kind: "command", command: { id: "c", params: { i } } },
            });
        }
        const req300 = alice
            .drain()
            .find(
                (m): m is Extract<ServerMessage, { type: "snapshotRequest" }> =>
                    typeof m !== "string" && m.type === "snapshotRequest",
            );
        expect(req300).toEqual({ type: "snapshotRequest", seq: 300 });
        bob.drain();

        // Upload snapshot 300 BEFORE Bob reports checksum -> waits until Bob corroborates!
        const snap300Bytes = new Uint8Array([3, 0, 0]);
        const snap300Hash = await sha256Hex(snap300Bytes);
        await referee.putSnapshot(sessionId, token, 300, "alice", snap300Bytes);
        alice.conn.send({
            type: "snapshotUploaded",
            v: 1,
            seq: 300,
            checksum: "chk-300",
            byteHash: snap300Hash,
        });
        // Not promoted yet while 2 clients are connected and only Alice reported
        expect(referee.getStore(sessionId)!.getSnapshotMeta(300)).toBeNull();

        // Bob reports matching checksum -> snapshot 300 is promoted!
        bob.conn.send({
            type: "checksum",
            v: 1,
            seq: 300,
            checksum: "chk-300",
        });
        expect(
            referee.getStore(sessionId)!.getSnapshotMeta(300),
        ).not.toBeNull();

        // Retention with 5-minute hold:
        // We now have snapshots 0, 100, 300. Two newest are 100 & 300,
        // BUT snapshot 0 was named in Bob's welcome at t = 1_000_010 and only 60 s elapsed!
        // So snapshot 0 MUST still be kept until 1_000_010 + 5 min!
        expect(referee.getStore(sessionId)!.getSnapshotMeta(0)).not.toBeNull();
        expect(
            referee.getStore(sessionId)!.getSnapshotMeta(100),
        ).not.toBeNull();
        expect(
            referee.getStore(sessionId)!.getSnapshotMeta(300),
        ).not.toBeNull();

        // Advance past the 5-minute hold and tick -> snapshot 0 is now pruned
        fakeClock.set(1_000_010 + SNAPSHOT_HOLD_MS);
        referee.tick(sessionId);
        expect(referee.getStore(sessionId)!.getSnapshotMeta(0)).toBeNull();
        expect(
            referee.getStore(sessionId)!.getSnapshotMeta(100),
        ).not.toBeNull();
        expect(
            referee.getStore(sessionId)!.getSnapshotMeta(300),
        ).not.toBeNull();
    });

    it("handles checksum mismatch by sending reload to all reporters, clearing, and sending replaceRequest on consecutive divergence", async () => {
        const fakeClock = createFakeClock(10_000);
        const logs: SessionLogEvent[] = [];
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(8),
            onLog: (ev) => logs.push(ev),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([0]),
            makeDefaultHeaders(),
        );

        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        fakeClock.advance(5);
        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
        });
        fakeClock.advance(5);
        const carol = await joinClient(referee, sessionId, token, {
            clientId: "carol",
        });
        alice.drain();
        bob.drain();
        carol.drain();

        // Advance head to 100
        for (let i = 1; i <= 100; i++) {
            alice.conn.send({
                type: "submit",
                v: 1,
                clientSeq: i,
                baseSeq: i - 1,
                entry: { kind: "command", command: { id: "c", params: { i } } },
            });
        }
        alice.drain();
        bob.drain();
        carol.drain();

        // At seq 50: Alice and Bob agree, Carol disagrees -> reload sent to ALL THREE reporters
        alice.conn.send({
            type: "checksum",
            v: 1,
            seq: 50,
            checksum: "good-50",
        });
        bob.conn.send({ type: "checksum", v: 1, seq: 50, checksum: "good-50" });
        carol.conn.send({
            type: "checksum",
            v: 1,
            seq: 50,
            checksum: "bad-50",
        });

        expect(alice.drain()).toEqual([
            { type: "reload", reason: "diverged", seq: 50 },
        ]);
        expect(bob.drain()).toEqual([
            { type: "reload", reason: "diverged", seq: 50 },
        ]);
        expect(carol.drain()).toEqual([
            { type: "reload", reason: "diverged", seq: 50 },
        ]);

        // Stored checksum for seq 50 was cleared and mismatch logged with both values
        expect(referee.getStore(sessionId)!.getChecksum(50)).toBeNull();
        const mismatchLog = logs.find((l) => l.event === "checksum_mismatch");
        expect(mismatchLog?.detail).toMatchObject({
            seq: 50,
            expected: "good-50",
            actual: "bad-50",
        });

        // Next checkpoint (seq 100) disagrees again -> replaceRequest sent to first-joined client (Alice)
        bob.conn.send({ type: "checksum", v: 1, seq: 100, checksum: "hash-a" });
        carol.conn.send({
            type: "checksum",
            v: 1,
            seq: 100,
            checksum: "hash-b",
        });

        expect(alice.drain()).toEqual([
            { type: "replaceRequest", seq: 100, reason: "diverged" },
        ]);
        expect(bob.drain()).toEqual([]);
        expect(carol.drain()).toEqual([]);
    });

    it("relays presence, enforces 30/s newest-wins cap, 8 KiB cap, welcome.presence, and clears on leave/disconnect", async () => {
        const fakeClock = createFakeClock(5_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(9),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([0]),
            makeDefaultHeaders(),
        );

        const alice = await joinClient(referee, sessionId, token, {
            clientId: "alice",
        });
        const bob = await joinClient(referee, sessionId, token, {
            clientId: "bob",
        });
        alice.drain();
        bob.drain();

        // > 8 KiB presence state -> error too_large, not relayed
        alice.conn.send({
            type: "presence",
            v: 1,
            state: { pad: "a".repeat(MAX_PRESENCE_BYTES + 10) },
        });
        expect(alice.drain()[0]).toMatchObject({
            type: "error",
            code: "too_large",
        });
        expect(bob.drain()).toEqual([]);

        // Send 50 rapid presence messages at t = 5_000
        for (let i = 1; i <= 50; i++) {
            alice.conn.send({
                type: "presence",
                v: 1,
                state: { cursor: i },
            });
        }

        // Sender never receives its own presence
        expect(alice.drain()).toEqual([]);

        // Bob receives at most 30 immediately
        const bobRelayed = bob.drain() as Extract<
            ServerMessage,
            { type: "presence" }
        >[];
        expect(bobRelayed).toHaveLength(MAX_PRESENCE_PER_SECOND);
        expect(bobRelayed[0]).toEqual({
            type: "presence",
            clientId: "alice",
            state: { cursor: 1 },
        });
        expect(bobRelayed[29]).toEqual({
            type: "presence",
            clientId: "alice",
            state: { cursor: 30 },
        });

        // Carol joins immediately -> welcome.presence holds #50 (newest wins!)
        const carol = await joinClient(referee, sessionId, token, {
            clientId: "carol",
        });
        const carolWelcome = carol.messages[0] as Extract<
            ServerMessage,
            { type: "welcome" }
        >;
        expect(carolWelcome.presence).toEqual([
            { clientId: "alice", state: { cursor: 50 } },
        ]);
        alice.drain();
        bob.drain();
        carol.drain();

        // Advance 1000 ms and tick -> #50 (newest) is flushed to Bob & Carol, dropping #31..#49
        fakeClock.advance(1000);
        referee.tick(sessionId);
        expect(bob.drain()).toEqual([
            { type: "presence", clientId: "alice", state: { cursor: 50 } },
        ]);
        expect(carol.drain()).toEqual([
            { type: "presence", clientId: "alice", state: { cursor: 50 } },
        ]);

        // Alice leaves -> presence dropped for future joiners, color 0 freed for new joiner
        alice.conn.send({ type: "leave", v: 1 });
        expect(alice.closed?.code).toBe(1000);
        const dave = await joinClient(referee, sessionId, token, {
            clientId: "dave",
        });
        const daveWelcome = dave.messages[0] as Extract<
            ServerMessage,
            { type: "welcome" }
        >;
        expect(daveWelcome.presence).toEqual([]);
        expect(daveWelcome.color).toBe(0);
    });

    it("preserves head, colors, lastClientSeq, idempotency, and undo checks across referee restart on the same SessionStore", async () => {
        const fakeClock = createFakeClock(1_000);
        const store = new InMemorySessionStore();

        const referee1 = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(10),
        });
        const session1 = new Session({
            store,
            clock: fakeClock.clock,
            random: createDeterministicRandom(10),
        });
        const token = "restart-secret-token-123";
        await session1.initialize({
            sessionId: "RESTART001",
            token,
            appVersion: "0.2.0",
            fileVersion: "21",
            showName: "Persisted Show",
            checksum: "chk-0",
            bytes: new Uint8Array([7, 8, 9]),
        });
        referee1.mountStore(store);

        const alice1 = await joinClient(referee1, "RESTART001", token, {
            clientId: "alice",
            name: "Alice",
        });
        const bob1 = await joinClient(referee1, "RESTART001", token, {
            clientId: "bob",
            name: "Bob",
        });
        alice1.drain();
        bob1.drain();

        // Alice submits seq 1, Bob submits seq 2
        alice1.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: { kind: "command", command: { id: "a1", params: { n: 1 } } },
        });
        const origA1 = (
            alice1.drain()[0] as Extract<ServerMessage, { type: "ordered" }>
        ).entry;
        bob1.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 1,
            entry: { kind: "command", command: { id: "b1", params: { n: 2 } } },
        });
        alice1.drain();
        bob1.drain();

        // Simulate full server crash/restart: brand-new referee + Session mounted on the SAME SessionStore
        const referee2 = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(99),
        });
        referee2.mountStore(store);

        // Alice and Bob reconnect
        const alice2 = await joinClient(referee2, "RESTART001", token, {
            clientId: "alice",
            name: "Alice",
        });
        const bob2 = await joinClient(referee2, "RESTART001", token, {
            clientId: "bob",
            name: "Bob",
        });

        const aliceWelcome = alice2.messages[0] as Extract<
            ServerMessage,
            { type: "welcome" }
        >;
        const bobWelcome = bob2.messages[0] as Extract<
            ServerMessage,
            { type: "welcome" }
        >;
        expect(aliceWelcome.head).toBe(2);
        expect(aliceWelcome.lastClientSeq).toBe(1);
        expect(aliceWelcome.color).toBe(0);
        expect(bobWelcome.head).toBe(2);
        expect(bobWelcome.lastClientSeq).toBe(1);
        expect(bobWelcome.color).toBe(1);

        alice2.drain();
        bob2.drain();

        // Resubmit of Alice's clientSeq 1 after restart is deduplicated!
        alice2.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: { kind: "command", command: { id: "a1", params: { n: 1 } } },
        });
        expect(alice2.drain()).toEqual([{ type: "ordered", entry: origA1 }]);
        expect(bob2.drain()).toEqual([]);
        expect(store.getMeta()!.head).toBe(2);

        // Undo check still knows Bob's lastSeq = 2 > 1 after restart
        alice2.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 2,
            baseSeq: 2,
            entry: { kind: "undo", targetSeq: 1, expectGroup: 1 },
        });
        expect(alice2.drain()[0]).toMatchObject({
            type: "rejected",
            clientSeq: 2,
            code: "not_newest_step",
        });

        // New submit from Alice gets seq 3
        alice2.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 2,
            baseSeq: 2,
            entry: { kind: "command", command: { id: "a2", params: { n: 3 } } },
        });
        const entry3 = alice2.drain()[0] as Extract<
            ServerMessage,
            { type: "ordered" }
        >;
        expect(entry3.entry.seq).toBe(3);
        expect(
            (bob2.drain()[0] as Extract<ServerMessage, { type: "ordered" }>)
                .entry.seq,
        ).toBe(3);
    });

    it("chunks and reassembles 0-byte, exact-boundary, and multi-MiB buffers cleanly", () => {
        expect(concatChunks(chunkBytes(new Uint8Array(0)))).toEqual(
            new Uint8Array(0),
        );

        const exact = new Uint8Array(MAX_CHUNK_BYTES);
        exact.fill(0xab);
        const exactChunks = chunkBytes(exact);
        expect(exactChunks).toHaveLength(1);
        expect(Buffer.compare(concatChunks(exactChunks), exact)).toBe(0);

        const multi = new Uint8Array(MAX_CHUNK_BYTES * 2 + 7);
        for (let i = 0; i < multi.length; i++) multi[i] = i % 251;
        const multiChunks = chunkBytes(multi);
        expect(multiChunks).toHaveLength(3);
        expect(multiChunks[0]!.byteLength).toBe(MAX_CHUNK_BYTES);
        expect(multiChunks[1]!.byteLength).toBe(MAX_CHUNK_BYTES);
        expect(multiChunks[2]!.byteLength).toBe(7);
        expect(Buffer.compare(concatChunks(multiChunks), multi)).toBe(0);
    });
    it("refuses every entry from a watcher with watch_only, numbers nothing, and still sends it everything else", async () => {
        const fakeClock = createFakeClock(80_000);
        const referee = createInMemoryReferee({
            clock: fakeClock.clock,
            random: createDeterministicRandom(7),
        });
        const { sessionId, token } = await referee.createSession(
            new Uint8Array([1, 2, 3]),
            makeDefaultHeaders(),
        );
        const alex = await joinClient(referee, sessionId, token, {
            clientId: "alex",
            name: "Alex",
        });
        const dana = await joinClient(referee, sessionId, token, {
            clientId: "dana",
            name: "Dana",
            role: "watch",
        });
        const welcome = dana.messages[0] as Extract<
            ServerMessage,
            { type: "welcome" }
        >;
        expect(welcome.type).toBe("welcome");
        expect(welcome.members.map((m) => [m.clientId, m.role])).toEqual([
            ["alex", undefined],
            ["dana", "watch"],
        ]);
        const membersForAlex = alex.messages.find(
            (m): m is Extract<ServerMessage, { type: "members" }> =>
                typeof m !== "string" && m.type === "members",
        );
        expect(membersForAlex?.members[1]?.role).toBe("watch");
        alex.drain();
        dana.drain();

        const store = referee.getStore(sessionId)!;
        const before = {
            head: store.getMeta()!.head,
            entries: store.getEntriesFrom(1, 100).length,
            dana: store.getClient("dana"),
        };
        for (const [clientSeq, entry] of [
            [
                1,
                {
                    kind: "command",
                    command: { id: "movePerformers", params: { dx: 2 } },
                },
            ],
            [1, { kind: "undo", targetSeq: 1, expectGroup: 1 }],
            [1, { kind: "replace", byteHash: "ab", checksum: "cd" }],
        ] as const)
            dana.conn.send({
                type: "submit",
                v: 1,
                clientSeq,
                baseSeq: 0,
                entry,
            });
        const refused = dana.drain();
        expect(refused).toHaveLength(3);
        for (const message of refused)
            expect(message).toMatchObject({
                type: "rejected",
                clientSeq: 1,
                code: "watch_only",
            });
        // Nothing changed: no entry, no head, nobody else heard anything
        expect(store.getMeta()!.head).toBe(before.head);
        expect(store.getEntriesFrom(1, 100)).toHaveLength(before.entries);
        expect(store.getClient("dana")).toEqual(before.dana);
        expect(alex.drain()).toEqual([]);

        // The editor's entries, presence and heads still reach the watcher
        alex.conn.send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: 0,
            entry: {
                kind: "command",
                command: { id: "movePerformers", params: { dx: 4 } },
            },
        });
        alex.conn.send({ type: "presence", v: 1, state: { page: 3 } });
        const seen = dana.drain();
        expect(seen).toContainEqual(
            expect.objectContaining({
                type: "ordered",
                entry: expect.objectContaining({ seq: 1, clientId: "alex" }),
            }),
        );
        expect(seen).toContainEqual({
            type: "presence",
            clientId: "alex",
            state: { page: 3 },
        });
        // A watcher's presence still goes out (the editor sees who watches where)
        dana.conn.send({ type: "presence", v: 1, state: { page: 1 } });
        expect(alex.drain()).toContainEqual(
            expect.objectContaining({ type: "presence", clientId: "dana" }),
        );
        // Catch-up works for a watcher
        dana.conn.send({ type: "catchUp", v: 1, fromSeq: 1 });
        expect(dana.drain()).toContainEqual(
            expect.objectContaining({ type: "catchUp", head: 1 }),
        );
        // An unknown role is malformed, not silently an editor
        const odd = await joinClient(referee, sessionId, token, {
            clientId: "odd",
            role: "admin" as never,
        });
        expect(odd.drain()).toEqual([
            expect.objectContaining({ type: "error", code: "malformed" }),
        ]);
    });
});
