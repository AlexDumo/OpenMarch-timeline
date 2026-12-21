/* eslint-disable max-lines-per-function */
import { afterAll, afterEach, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import {
    assertConverged,
    Harness,
    HostPool,
    replaceWrite,
    run,
    showInfo,
    uploadOf,
} from "./harness";

/**
 * A watch-only seat in the convergence harness: the watcher's own edits are refused before they
 * run (nothing on the wire), a submit forced onto the wire is refused by the referee, and the
 * watcher stays in step with the editor's edits, bit for bit. The show is `marchersAndPages`.
 */

const pool = new HostPool();
let harness: Harness | null = null;
afterEach(() => {
    harness?.leaveAll();
    harness = null;
});
afterAll(() => pool.close());

betterSqliteTestWithProxy(
    "a watcher stays in step with the editor's edits and can't edit",
    async ({ task, marchersAndPages: _ }) => {
        const upload = uploadOf(getTempDotsPath(task));
        const h = (harness = await Harness.create(upload));
        const alex = await h.join("Alex", await pool.get("A", upload));
        const dana = await h.join("Dana", await pool.get("W", upload), {
            role: "watch",
        });
        expect(
            alex.engine.members().find((m) => m.clientId === "Dana")?.role,
        ).toBe("watch");

        const show = await showInfo(alex.host);
        const [, p1, , , p4] = show.pages;
        const someone = show.marchers.slice(0, 6);

        // The writer edits: counts, a move, a split
        for (const [id, params] of [
            [
                "setTimeSignature",
                { measure: 2, time_signature: "5/4", only_this_measure: true },
            ],
            [
                "movePerformers",
                {
                    performers: someone,
                    toward: "front",
                    steps: 4,
                    when: { page: p4!.id },
                },
            ],
            ["splitPage", { page: p1!.id, at_count: 3 }],
        ] as const) {
            const outcome = await run(alex, id, params);
            expect(outcome.kind, id).toBe("applied");
        }

        await h.settled([alex, dana]);
        expect(h.head()).toBe(3);

        // The watcher's command is refused before it runs: nothing changes, nothing is sent
        const headBefore = h.head();
        const sentBefore = dana.sent.length;
        const refused = await run(dana, "movePerformers", {
            performers: someone,
            toward: "back",
            steps: 2,
            when: { page: p4!.id },
        });
        expect(refused).toEqual({ kind: "blocked", reason: "watching" });
        await expect(
            dana.engine.submitReplace(async () => {
                throw new Error("a watcher's write never runs");
            }),
        ).resolves.toEqual({ kind: "blocked", reason: "watching" });
        expect(
            dana.sent
                .slice(sentBefore)
                .some((m) => (m as { type: string }).type === "submit"),
        ).toBe(false);

        // A submit forced onto the wire (a client that ignores its own role) is refused there
        dana.transport().send({
            type: "submit",
            v: 1,
            clientSeq: 1,
            baseSeq: headBefore,
            entry: {
                kind: "command",
                command: { id: "movePerformers", params: {} },
            },
        });
        await h.settled([alex, dana]);
        expect(h.head()).toBe(headBefore);
        expect(h.entries().every((entry) => entry.clientId === "Alex")).toBe(
            true,
        );

        // A replace from the writer (a write that isn't a command) reaches the watcher too
        await replaceWrite(alex, [
            "INSERT INTO tags (name) VALUES ('watched')",
        ]);
        await assertConverged(
            h,
            [alex, dana],
            "watcher after the writer's edits",
        );
        expect(dana.engine.status().canUndo).toBe(false);
    },
);
