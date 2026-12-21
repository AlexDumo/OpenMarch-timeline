import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
    DurableObjectSessionStore,
    type DurableObjectStorageLike,
} from "../../durable-object/src/sql-store";
import {
    MAX_COMMENT_TEXT,
    type ClientMessage,
    type CommentOp,
    type ServerMessage,
    type SessionComment,
} from "../protocol";
import { Session, type SessionConnection } from "../referee";
import { InMemorySessionStore, type SessionStore } from "../store";

/** A session over `store` with a clock the test moves */
async function makeSession(store: SessionStore, start = 1_000) {
    const clock = { now: start };
    const session = new Session({ store, clock: () => clock.now });
    if (!store.getMeta())
        await session.initialize({
            sessionId: "CMT0000001",
            token: "token",
            appVersion: "0.2.0",
            fileVersion: "21",
            showName: "Comments",
            checksum: "chk-0",
            bytes: new Uint8Array([1, 2, 3]),
        });
    return { session, clock };
}

let connections = 0;
function join(session: Session, clientId: string, name: string) {
    const messages: ServerMessage[] = [];
    const conn: SessionConnection = {
        id: `conn-${++connections}`,
        send: (m) => messages.push(structuredClone(m)),
        close() {},
    };
    session.attachConnection(conn);
    const send = (m: ClientMessage) => session.handleParsedMessage(conn, m);
    send({
        type: "join",
        v: 1,
        clientId,
        appVersion: "0.2.0",
        fileVersion: "21",
        user: { name },
    });
    return {
        conn,
        messages,
        send,
        comment: (op: CommentOp) => send({ type: "comment", v: 1, op }),
        welcome: () =>
            messages.find((m) => m.type === "welcome") as Extract<
                ServerMessage,
                { type: "welcome" }
            >,
        last: () => messages[messages.length - 1],
        drain: () => messages.splice(0, messages.length),
    };
}

const anchor = { pageId: 3, beat: 16, x: 12.5, y: -4, marcherIds: [7, 8] };
const arrow = [{ points: [0, 0, 4, 2, 8, 0] }, { points: [8, 0, 6, -1] }];

describe("Comments on a session (council-3 comments track)", () => {
    it("adds, replies, resolves, reopens and deletes, broadcasting each to everyone", async () => {
        const { session, clock } = await makeSession(
            new InMemorySessionStore(),
        );
        const alice = join(session, "alice", "Alice");
        const bob = join(session, "bob", "Bob");
        expect(alice.welcome().comments).toEqual([]);
        alice.drain();
        bob.drain();

        clock.now = 2_000;
        alice.comment({
            kind: "add",
            id: "c1",
            anchor,
            text: "Move this set 2 steps back",
            strokes: arrow,
        });
        const added = bob.last();
        expect(added).toMatchObject({
            type: "comment",
            comment: {
                id: "c1",
                author: { clientId: "alice", name: "Alice", color: 0 },
                at: 2_000,
                anchor,
                text: "Move this set 2 steps back",
                strokes: arrow,
                replies: [],
                resolved: null,
            },
        });
        // The sender hears it too: its confirmation
        expect(alice.last()).toEqual(added);

        clock.now = 3_000;
        bob.comment({
            kind: "reply",
            commentId: "c1",
            id: "r1",
            text: "On it",
        });
        expect(alice.last()).toMatchObject({
            type: "comment",
            comment: {
                replies: [
                    {
                        id: "r1",
                        author: { clientId: "bob", name: "Bob", color: 1 },
                        at: 3_000,
                        text: "On it",
                    },
                ],
            },
        });

        clock.now = 4_000;
        bob.comment({ kind: "resolve", commentId: "c1" });
        expect(alice.last()).toMatchObject({
            type: "comment",
            comment: { resolved: { by: { clientId: "bob" }, at: 4_000 } },
        });

        alice.comment({ kind: "reopen", commentId: "c1" });
        expect(bob.last()).toMatchObject({
            type: "comment",
            comment: { id: "c1", resolved: null },
        });

        alice.comment({ kind: "delete", commentId: "c1" });
        expect(bob.last()).toEqual({ type: "commentDeleted", commentId: "c1" });
        expect(alice.last()).toEqual({
            type: "commentDeleted",
            commentId: "c1",
        });
        expect(session.store.listComments()).toEqual([]);
    });

    it("lets only the author delete, and refuses bad ops to the sender alone", async () => {
        const { session } = await makeSession(new InMemorySessionStore());
        const alice = join(session, "alice", "Alice");
        const bob = join(session, "bob", "Bob");
        alice.comment({
            kind: "add",
            id: "c1",
            anchor,
            text: "Hi",
            strokes: [],
        });
        alice.drain();
        bob.drain();

        bob.comment({ kind: "delete", commentId: "c1" });
        expect(bob.drain()).toEqual([
            {
                type: "commentRefused",
                commentId: "c1",
                code: "not_author",
                message: expect.any(String),
            },
        ]);
        expect(alice.drain()).toEqual([]);
        expect(session.store.getComment("c1")).not.toBeNull();

        bob.comment({ kind: "resolve", commentId: "nope" });
        expect(bob.last()).toMatchObject({ code: "not_found" });
        bob.comment({ kind: "add", id: "c2", anchor, text: "  ", strokes: [] });
        expect(bob.last()).toMatchObject({ code: "malformed" });
        bob.comment({
            kind: "add",
            id: "c3",
            anchor,
            text: "x".repeat(MAX_COMMENT_TEXT + 1),
            strokes: [],
        });
        expect(bob.last()).toMatchObject({ code: "too_large" });
        bob.comment({
            kind: "add",
            id: "c4",
            anchor,
            text: "",
            strokes: [{ points: [1, 2, 3] }],
        });
        expect(bob.last()).toMatchObject({ code: "malformed" });
        // Someone else's id
        bob.comment({
            kind: "add",
            id: "c1",
            anchor,
            text: "Mine",
            strokes: [],
        });
        expect(bob.last()).toMatchObject({ code: "malformed" });
        expect(alice.drain()).toEqual([]);

        // A drawing alone is a comment
        bob.comment({
            kind: "add",
            id: "c5",
            anchor,
            text: "",
            strokes: arrow,
        });
        expect(alice.last()).toMatchObject({
            type: "comment",
            comment: { id: "c5" },
        });
    });

    it("treats a resent add or reply as the same one", async () => {
        const { session } = await makeSession(new InMemorySessionStore());
        const alice = join(session, "alice", "Alice");
        const add: CommentOp = {
            kind: "add",
            id: "c1",
            anchor,
            text: "Once",
            strokes: [],
        };
        alice.comment(add);
        alice.comment(add);
        alice.comment({ kind: "reply", commentId: "c1", id: "r1", text: "a" });
        alice.comment({ kind: "reply", commentId: "c1", id: "r1", text: "a" });
        expect(session.store.listComments()).toHaveLength(1);
        expect(session.store.getComment("c1")!.replies).toHaveLength(1);
        expect(
            alice.messages.filter((m) => m.type === "commentRefused"),
        ).toEqual([]);
    });

    it("gives a latecomer every comment in its welcome, resolved ones too", async () => {
        const { session } = await makeSession(new InMemorySessionStore());
        const alice = join(session, "alice", "Alice");
        alice.comment({
            kind: "add",
            id: "c1",
            anchor,
            text: "One",
            strokes: arrow,
        });
        alice.comment({
            kind: "add",
            id: "c2",
            anchor,
            text: "Two",
            strokes: [],
        });
        alice.comment({ kind: "resolve", commentId: "c2" });

        const carol = join(session, "carol", "Carol");
        const comments = carol.welcome().comments!;
        expect(
            comments.map((c) => [c.id, c.resolved?.by.name ?? null]),
        ).toEqual([
            ["c1", null],
            ["c2", "Alice"],
        ]);
        expect(comments[0]!.strokes).toEqual(arrow);
    });

    it("never touches the ordered log, the head or the checksums", async () => {
        const { session } = await makeSession(new InMemorySessionStore());
        const alice = join(session, "alice", "Alice");
        alice.comment({
            kind: "add",
            id: "c1",
            anchor,
            text: "One",
            strokes: [],
        });
        alice.comment({ kind: "resolve", commentId: "c1" });
        expect(session.store.getMeta()!.head).toBe(0);
        expect(session.store.getEntriesFrom(1, 100)).toEqual([]);
        expect(
            alice.messages.some(
                (m) => m.type === "ordered" || m.type === "head",
            ),
        ).toBe(false);
    });

    it("lets every member comment (no edit role gates it)", async () => {
        // A watch-only seat is a member like any other here: the role, when it comes, gates submit
        const { session } = await makeSession(new InMemorySessionStore());
        const writer = join(session, "writer", "Writer");
        const watcher = join(session, "watcher", "Watcher");
        watcher.comment({
            kind: "add",
            id: "w1",
            anchor,
            text: "Seen from the box",
            strokes: [],
        });
        expect(writer.last()).toMatchObject({
            type: "comment",
            comment: { author: { name: "Watcher" } },
        });
    });
});

/** Node's `node:sqlite` dressed as a Durable Object's storage (as durable-object-store.test.ts) */
function sqliteStorage(): { storage: DurableObjectStorageLike; close(): void } {
    const db = new DatabaseSync(":memory:");
    let depth = 0;
    return {
        storage: {
            sql: {
                exec(query: string, ...bindings: unknown[]) {
                    const stmt = db.prepare(query);
                    const params = bindings.map((b) =>
                        b === undefined ? null : b,
                    ) as Array<null | number | bigint | string | Uint8Array>;
                    if (query.trimStart().toUpperCase().startsWith("SELECT")) {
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
                if (depth > 0) return closure();
                depth++;
                db.exec("BEGIN IMMEDIATE");
                try {
                    const result = closure();
                    db.exec("COMMIT");
                    return result;
                } catch (error) {
                    db.exec("ROLLBACK");
                    throw error;
                } finally {
                    depth--;
                }
            },
        },
        close: () => db.close(),
    };
}

describe("Comments in the Durable Object store", () => {
    it("persists comments across a restart and sends them in the next welcome", async () => {
        const { storage, close } = sqliteStorage();
        try {
            const store1 = new DurableObjectSessionStore(storage);
            store1.initSchema();
            const first = await makeSession(store1);
            const alice = join(first.session, "alice", "Alice");
            first.clock.now = 5_000;
            alice.comment({
                kind: "add",
                id: "c1",
                anchor,
                text: "Two steps back",
                strokes: arrow,
            });
            alice.comment({
                kind: "add",
                id: "c2",
                anchor,
                text: "Gone soon",
                strokes: [],
            });
            alice.comment({
                kind: "reply",
                commentId: "c1",
                id: "r1",
                text: "Done",
            });
            alice.comment({ kind: "resolve", commentId: "c1" });
            alice.comment({ kind: "delete", commentId: "c2" });

            // Eviction: a new store and Session over the same SQLite database
            const store2 = new DurableObjectSessionStore(storage);
            store2.initSchema();
            const second = await makeSession(store2, 9_000);
            const bob = join(second.session, "bob", "Bob");
            const comments = bob.welcome().comments!;
            expect(comments).toHaveLength(1);
            const c1 = comments[0] as SessionComment;
            expect(c1).toMatchObject({
                id: "c1",
                at: 5_000,
                anchor,
                strokes: arrow,
                replies: [{ id: "r1", text: "Done" }],
                resolved: { by: { clientId: "alice" } },
            });
            // Snapshots and checksums are untouched by comments
            expect(store2.getMeta()!.head).toBe(0);
            expect(store2.listSnapshots().map((s) => s.seq)).toEqual([0]);
        } finally {
            close();
        }
    });
});
