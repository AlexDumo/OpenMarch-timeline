/* eslint-disable max-lines-per-function */
import { afterAll, afterEach, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import {
    Harness,
    HostPool,
    run,
    replaceWrite,
    showInfo,
    uploadOf,
    type Client,
} from "./harness";

/**
 * Independent review of the collaboration prototype: scenarios that should converge (ADR 0026)
 * and, at the time of writing, don't. Each test states the ADR behavior it expects.
 */

const pool = new HostPool();
let harness: Harness | null = null;

afterEach(() => {
    harness?.leaveAll();
    harness = null;
});
afterAll(() => pool.close());

const hosts = {
    A: (show: Uint8Array) => pool.get("RA", show),
    B: (show: Uint8Array) => pool.get("RB", show),
    C: (show: Uint8Array) => pool.get("RC", show),
};

async function start(
    task: { id: string },
    names: ("A" | "B" | "C")[] = ["A", "B"],
): Promise<Client[]> {
    const upload = uploadOf(getTempDotsPath(task));
    harness = await Harness.create(upload);
    const clients: Client[] = [];
    for (const name of names)
        clients.push(await harness.join(name, await hosts[name](upload)));
    return clients;
}

const confirmedAt = (h: Harness, client: Client, seq: number) =>
    h.until(
        () =>
            client.engine.status().confirmed === seq &&
            client.engine.status().pending === 0,
        `${client.name} confirmed ${seq}`,
    );

betterSqliteTestWithProxy(
    "review 1: a pending submit ordered before the log was truncated doesn't block its sender forever after a reconnect",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const [, , p2] = show.pages;
        const first = show.marchers[show.marchers.length - 1]!;

        // A's acknowledgements stop arriving: its submit is ordered at 1, unknown to A
        a.down.hold();
        const outcome = await run(a, "movePerformers", {
            performers: show.marchers.slice(0, 2),
            toward: "front",
            steps: 2,
            when: { page: p2!.id },
        });
        expect(outcome.kind).toBe("applied");
        await h.until(() => h.head() === 1, "A's submit ordered");
        await confirmedAt(h, b, 1);

        // B writes outside the commands twice: two replaces, two snapshots. The referee keeps the
        // two newest snapshots and the log from the older one (§7), so seq 1 leaves the log
        await replaceWrite(b, [
            `UPDATE marchers SET name = 'R1' WHERE id = ${first}`,
        ]);
        await h.until(() => h.head() === 2, "R1 ordered");
        await confirmedAt(h, b, 2);
        await replaceWrite(b, [
            `UPDATE marchers SET name = 'R2' WHERE id = ${first}`,
        ]);
        await h.until(() => h.head() === 3, "R2 ordered");
        await confirmedAt(h, b, 3);
        expect(h.entries().map((e) => e.seq)).toEqual([3]);

        // A's socket drops and it reconnects: welcome.lastClientSeq = 1, so A doesn't resend; its
        // catch-up from 1 is answered from the snapshot at 3, which already holds A's edit
        a.transport().drop();
        a.down.release();

        // ADR 0026 §5.2/§7: A is back to live at head 3 with nothing pending
        await h.settled([a, b], 5_000);
    },
);

betterSqliteTestWithProxy(
    "review 2: a client still behind when a replace's file is pruned catches up instead of leaving the session",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b, c] = await start(task, ["A", "B", "C"]);
        const h = harness!;
        const show = await showInfo(a.host);
        const first = show.marchers[show.marchers.length - 1]!;

        // C is slow: nothing the referee sends reaches it for a while
        c.down.hold();

        // A and B take turns replacing the whole show (writes that aren't commands yet, §9)
        await replaceWrite(a, [
            `UPDATE marchers SET name = 'R1' WHERE id = ${first}`,
        ]);
        await h.until(() => h.head() === 1, "R1 ordered");
        await confirmedAt(h, b, 1);
        await replaceWrite(b, [
            `UPDATE marchers SET name = 'R2' WHERE id = ${first}`,
        ]);
        await h.until(() => h.head() === 2, "R2 ordered");
        await confirmedAt(h, a, 2);
        await replaceWrite(a, [
            `UPDATE marchers SET name = 'R3' WHERE id = ${first}`,
        ]);
        await h.until(() => h.head() === 3, "R3 ordered");

        // Retention (§7: the two newest snapshots) has dropped R1's file
        expect(await h.hasSnapshot(1)).toBe(false);

        // C hears about R1 now. ADR 0026 §7: a client that can't follow the log any more starts
        // over from the newest snapshot; it shouldn't end its session
        c.down.release();
        await h.settled([a, b, c], 10_000);
    },
);
