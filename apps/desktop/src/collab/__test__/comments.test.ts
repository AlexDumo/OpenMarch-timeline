/* eslint-disable max-lines-per-function */
import { afterAll, afterEach, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import {
    assertConverged,
    Harness,
    HostPool,
    uploadOf,
    type Client,
} from "./harness";

/**
 * Comments (council-3 comments track) through the real engine and the in-memory referee: they
 * reach every client, a latecomer gets them in its welcome, they never enter the ordered log and
 * the shows' checksums don't move.
 */

const pool = new HostPool();
let harness: Harness | null = null;

afterEach(() => {
    harness?.leaveAll();
    harness = null;
});
afterAll(() => pool.close());

const until = async (what: string, ok: () => boolean, ms = 5000) => {
    const end = Date.now() + ms;
    while (!ok()) {
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 10));
    }
};

const anchor = { pageId: 2, beat: 8, x: 10, y: -5, marcherIds: [1, 2] };

betterSqliteTestWithProxy(
    "comments reach everyone, reach a latecomer, and leave the log and checksums alone",
    async ({ task, marchersAndPages: _ }) => {
        const upload = uploadOf(getTempDotsPath(task));
        harness = await Harness.create(upload);
        const a: Client = await harness.join("A", await pool.get("A", upload));
        const b: Client = await harness.join("B", await pool.get("B", upload));
        await harness.settled();
        const headBefore = a.engine.status().confirmed;
        const sumBefore = await a.host.checksum();

        expect(
            a.engine.sendComment({
                kind: "add",
                id: "c1",
                anchor,
                text: "Two steps back",
                strokes: [{ points: [0, 0, 4, 0, 3, 1] }],
            }),
        ).toBe("sent");
        await until(
            "B to see the comment",
            () => b.engine.comments().length === 1,
        );
        expect(b.engine.comments()[0]).toMatchObject({
            id: "c1",
            author: { name: "A" },
            anchor,
            text: "Two steps back",
        });

        b.engine.sendComment({
            kind: "reply",
            commentId: "c1",
            id: "r1",
            text: "On it",
        });
        b.engine.sendComment({ kind: "resolve", commentId: "c1" });
        await until(
            "A to see it resolved",
            () => a.engine.comments()[0]?.resolved !== null,
        );
        expect(a.engine.comments()[0]!.replies.map((r) => r.text)).toEqual([
            "On it",
        ]);

        // B may not delete A's comment: refused to B alone
        const refusals: string[] = [];
        b.engine.onCommentRefused((r) => refusals.push(r.code));
        b.engine.sendComment({ kind: "delete", commentId: "c1" });
        await until("B's refusal", () => refusals.length === 1);
        expect(refusals).toEqual(["not_author"]);

        // A latecomer gets every comment in its welcome
        const c = await harness.join("C", await pool.get("C", upload));
        await until("C's comments", () => c.engine.comments().length === 1);
        expect(c.engine.comments()[0]!.resolved).not.toBeNull();

        // Nothing was ordered, nothing in the show changed
        expect(a.engine.status().confirmed).toBe(headBefore);
        expect(await a.host.checksum()).toBe(sumBefore);

        // The shows still agree
        await harness.settled();
        await assertConverged(harness, harness.clients);

        a.engine.sendComment({ kind: "delete", commentId: "c1" });
        await until("C to see it gone", () => c.engine.comments().length === 0);
    },
);
