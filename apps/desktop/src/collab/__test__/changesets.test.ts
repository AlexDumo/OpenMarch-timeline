/* eslint-disable max-lines-per-function */
import { afterAll, afterEach, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import {
    assertConverged,
    Harness,
    HostPool,
    REVERSE_UNORDERED,
    report,
    showInfo,
    uploadOf,
    type Client,
    type Params,
} from "./harness";

/**
 * Row changes on the wire and the loser re-running (council 2's verdict, steps 1 and 2), on the
 * convergence harness: headless clients whose hosts capture each finished edit as SQLite
 * changesets, against the in-memory referee. A person's edit here is a registry command run as
 * the person, with no session router: its write reaches `transactionWithHistory` on the app's own
 * connection and so goes through the session write gate, as a canvas drag does in the app.
 * Client B reads unordered rows backwards.
 */

const pool = new HostPool();
let harness: Harness | null = null;

afterEach(() => {
    harness?.leaveAll();
    harness = null;
});
afterAll(() => pool.close());

const ROW_CHANGES = { rowChanges: true } as const;
const hosts = {
    A: (show: Uint8Array) => pool.get("rowsA", show, [], ROW_CHANGES),
    B: (show: Uint8Array) =>
        pool.get("rowsB", show, [REVERSE_UNORDERED], ROW_CHANGES),
};

async function start(task: { id: string }): Promise<Client[]> {
    const upload = uploadOf(getTempDotsPath(task));
    harness = await Harness.create(upload, { history: false });
    const clients: Client[] = [];
    for (const name of ["A", "B"] as const)
        clients.push(await harness.join(name, await hosts[name](upload)));
    for (const client of clients)
        Object.assign(client.engine.stats, {
            lost: 0,
            rerun: 0,
            turnedBack: 0,
            rewinds: 0,
            rewindMs: 0,
            reloads: 0,
            changesSent: 0,
            changesBytes: 0,
        });
    return clients;
}

/** A person's edit: the command runs in the app as theirs, and its write goes through the gate */
async function edit(client: Client, id: string, params: Params) {
    const { modules } = client.host;
    const command = modules.COMMANDS.find((c) => c.id === id);
    if (!command) throw new Error(`No command ${id}`);
    const outcome = await modules.runCommand(command as never, params, {
        surface: "person",
    });
    expect(
        outcome.result.ok,
        `${client.name} ${id} ${JSON.stringify(outcome.result)}`,
    ).toBe(true);
    return outcome;
}

/** Both edit at the same moment: each is in its own show before either hears of the other's */
async function atOnce(
    h: Harness,
    first: Client,
    second: Client,
    runFirst: () => Promise<unknown>,
    runSecond: () => Promise<unknown>,
) {
    for (const c of [first, second]) {
        c.up.hold();
        c.down.hold();
    }
    await Promise.all([runFirst(), runSecond()]);
    // `first`'s submit reaches the referee first: it wins, `second` runs again
    for (const c of [first, second]) {
        c.up.release();
        c.down.release();
    }
    await h.settled([first, second]);
}

const converged = (h: Harness, label: string) =>
    assertConverged(h, h.clients, label, { history: false });

/** Where `performer` stands at the page's flag, as "x,y" in the resolver's own units */
async function at(client: Client, performer: number, pageId: number) {
    const { modules } = client.host;
    await modules.timelineResolverSettled();
    const resolver = modules.useTimelineResolverStore.getState().resolver!;
    const page = (await showInfo(client.host)).pages.find(
        (p) => p.id === pageId,
    )!;
    const [x, y] = resolver.positionAt(performer, page.flag);
    return `${x},${y}`;
}

const place = (performers: number[], pageId: number, y: number): Params => ({
    positions: performers.map((performer, i) => ({
        performer,
        x_steps: -8 + 4 * i,
        y_steps: y,
    })),
    when: { page: pageId },
});

const kinds = (h: Harness) => h.entries().map((e) => e.entry.kind);
const noticesOf = (client: Client) => client.notices.map((n) => n.kind);

betterSqliteTestWithProxy(
    "two people drag on different pages at the same moment: both edits are kept",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const four = show.marchers.slice(0, 4);
        const others = show.marchers.slice(4, 8);
        const p2 = show.pages[2]!;
        const p5 = show.pages[5]!;

        await atOnce(
            h,
            a,
            b,
            () => edit(a, "placePerformers", place(four, p2.id, 12)),
            () => edit(b, "placePerformers", place(others, p5.id, 30)),
        );
        await converged(h, "drags on different pages");

        // Both drags are in both shows
        const want2 = await at(a, four[0]!, p2.id);
        const want5 = await at(b, others[0]!, p5.id);
        expect(await at(b, four[0]!, p2.id)).toBe(want2);
        expect(await at(a, others[0]!, p5.id)).toBe(want5);
        // They went as row changes: no command, no whole show
        expect(kinds(h)).toEqual(["changes", "changes"]);
        // B lost the race: it took its drag back, took A's in and ran its drag again
        expect(b.engine.stats).toMatchObject({
            lost: 1,
            rerun: 1,
            turnedBack: 0,
            rewinds: 1,
            reloads: 0,
        });
        expect(a.engine.stats).toMatchObject({ lost: 0, reloads: 0 });
        expect(noticesOf(a)).toEqual([]);
        expect(noticesOf(b)).toEqual([]);
        report(
            `different pages: B's rewind took ${b.engine.stats.rewindMs} ms; entries ${JSON.stringify(kinds(h))}`,
        );
    },
    120_000,
);

betterSqliteTestWithProxy(
    "two people drag the same performer at the same moment: the later one wins and both converge",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const one = show.marchers.slice(0, 1);
        const p3 = show.pages[3]!;

        await atOnce(
            h,
            a,
            b,
            () => edit(a, "placePerformers", place(one, p3.id, 10)),
            () => edit(b, "placePerformers", place(one, p3.id, 40)),
        );
        await converged(h, "the same performer");

        // B's drag ran again on top of A's: it is the one that stays, on both
        const solo = new HostPool();
        try {
            const upload = uploadOf(getTempDotsPath(task));
            const ref = await Harness.create(upload, { history: false });
            const only = await ref.join(
                "ref",
                await solo.get("ref", upload, [], ROW_CHANGES),
            );
            await edit(only, "placePerformers", place(one, p3.id, 40));
            await ref.settled();
            const want = await at(only, one[0]!, p3.id);
            ref.leaveAll();
            expect(await at(a, one[0]!, p3.id)).toBe(want);
            expect(await at(b, one[0]!, p3.id)).toBe(want);
        } finally {
            await solo.close();
        }
        expect(b.engine.stats).toMatchObject({ lost: 1, rerun: 1 });
        expect(a.engine.stats.reloads + b.engine.stats.reloads).toBe(0);
    },
    180_000,
);

betterSqliteTestWithProxy(
    "two people add marchers at the same moment: no id is handed out twice",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const before = (await showInfo(a.host)).marchers;

        await atOnce(
            h,
            a,
            b,
            () =>
                edit(a, "addMarchers", {
                    marchers: [{ section: "Trumpet", count: 2 }],
                }),
            () =>
                edit(b, "addMarchers", {
                    marchers: [{ section: "Flute", count: 2 }],
                }),
        );
        await converged(h, "both add marchers");

        const after = (await showInfo(a.host)).marchers;
        const added = after.filter((id) => !before.includes(id));
        expect(added).toHaveLength(4);
        expect(new Set(added).size).toBe(4);
        const sections = (client: Client) =>
            (
                client.host.file.raw
                    .prepare(
                        `SELECT id, section FROM marchers WHERE id IN (${added.join(",")}) ORDER BY id`,
                    )
                    .all() as { id: number; section: string }[]
            ).map((row) => `${row.id}:${row.section}`);
        expect(sections(a)).toEqual(sections(b));
        // Two of each, whoever got which ids
        expect(sections(a).filter((s) => s.endsWith("Trumpet"))).toHaveLength(
            2,
        );
        expect(sections(a).filter((s) => s.endsWith("Flute"))).toHaveLength(2);
        expect(b.engine.stats).toMatchObject({ lost: 1, rerun: 1 });
        report(`add marchers: ids ${JSON.stringify(sections(a))}`);
    },
    120_000,
);

betterSqliteTestWithProxy(
    "a count insert racing a drag: the drag is turned back with the message",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const four = show.marchers.slice(0, 4);
        const p2 = show.pages[2]!;
        const p5 = show.pages[5]!;
        const before = await at(b, four[0]!, p5.id);

        await atOnce(
            h,
            a,
            b,
            // A inserts four counts in page 2 (the app's own Insert counts, not a command)
            () =>
                a.host.modules.insertCounts({
                    at: p2.range!.start + 2,
                    count: 4,
                    duration: 0.5,
                    drill: "keep" as never,
                }),
            () => edit(b, "placePerformers", place(four, p5.id, 30)),
        );
        await converged(h, "count insert vs drag");

        // B's drag was taken back and not run again: it named counts that have moved
        expect(b.notices).toEqual([
            {
                kind: "redo_needed",
                because: "counts_changed",
                label: "moveMarchers",
            },
        ]);
        expect(b.engine.stats).toMatchObject({
            lost: 1,
            rerun: 0,
            turnedBack: 1,
            reloads: 0,
        });
        expect(kinds(h)).toEqual(["changes"]);
        // The counts are in, on both; the performer is where it was, four counts later
        const after = await showInfo(b.host);
        expect(after.pages.find((p) => p.id === p5.id)!.range!.start).toBe(
            p5.range!.start + 4,
        );
        expect(await at(b, four[0]!, p5.id)).toBe(before);

        // Done again, it lands on page 5's new counts
        await edit(b, "placePerformers", place(four, p5.id, 30));
        await converged(h, "the drag done again");
        expect(await at(a, four[0]!, p5.id)).not.toBe(before);
    },
    120_000,
);

betterSqliteTestWithProxy(
    "edits arrive without a reload; undo travels; checksums match at the checkpoint",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const four = show.marchers.slice(0, 4);
        const pages = show.pages.slice(1);

        // How long a drag takes from the drop on A to being in B's show
        const applyMs: number[] = [];
        const applyChanges = b.host.applyChanges!.bind(b.host);
        (b.host as { applyChanges: typeof applyChanges }).applyChanges = async (
            changes,
        ) => {
            const t = performance.now();
            await applyChanges(changes);
            applyMs.push(performance.now() - t);
        };
        const arrivals: number[] = [];
        for (let i = 0; i < 20; i++) {
            const page = pages[i % pages.length]!;
            const head = h.head();
            const arrived = new Promise<number>((resolve) => {
                const stop = b.engine.subscribe(() => {
                    if (b.engine.status().confirmed <= head) return;
                    stop();
                    resolve(performance.now());
                });
            });
            const started = performance.now();
            await edit(a, "placePerformers", place(four, page.id, 6 + i));
            arrivals.push((await arrived) - started);
        }
        await converged(h, "twenty drags");
        const sorted = [...arrivals].sort((x, y) => x - y);
        const stats = a.engine.stats;
        report(
            `drag of 4 performers, drop on A to in B's show: median ${sorted[10]!.toFixed(1)} ms, max ${sorted[19]!.toFixed(1)} ms (the edit itself included); B's apply alone: median ${[...applyMs].sort((x, y) => x - y)[10]!.toFixed(1)} ms`,
        );
        report(
            `changeset size: ${Math.round(stats.changesBytes / stats.changesSent)} bytes for a drag of 4 performers (${stats.changesSent} sent)`,
        );
        expect(a.engine.stats.reloads + b.engine.stats.reloads).toBe(0);

        // A's undo of its newest drag travels as a change
        const beforeUndo = await at(b, four[0]!, pages[19 % pages.length]!.id);
        expect(a.engine.status().canUndo).toBe(true);
        expect(b.engine.status().canUndo).toBe(false);
        await a.engine.undo();
        await converged(h, "undo");
        expect(await at(b, four[0]!, pages[19 % pages.length]!.id)).not.toBe(
            beforeUndo,
        );
        expect(a.engine.status().canRedo).toBe(true);
        await a.engine.redo();
        await converged(h, "redo");
        expect(await at(b, four[0]!, pages[19 % pages.length]!.id)).toBe(
            beforeUndo,
        );

        // Past the checkpoint at 50: both report the same checksum, an agent's command (still
        // replayed on every client) included
        for (let i = 0; i < 16; i++) {
            const who = i % 2 === 0 ? a : b;
            await edit(
                who,
                "placePerformers",
                place(four, pages[i % 3]!.id, 40 + i),
            );
            await h.settled();
        }
        const replayed = await a.engine.submitCommand({
            id: "placePerformers",
            params: place(four, pages[1]!.id, 2),
            context: { basic: false },
        });
        expect(replayed.kind).toBe("applied");
        for (let i = 0; i < 16; i++) {
            await edit(b, "placePerformers", place(four, pages[2]!.id, i));
            await h.settled();
        }
        await converged(h, "past the checkpoint");
        expect(h.head()).toBeGreaterThan(50);
        expect(h.eventsOf("checksum_mismatch")).toEqual([]);
        const reported = h.events.filter((e) =>
            /checksum/.test(String(e.event)),
        );
        report(
            `head ${h.head()}; checksum events at the referee: ${JSON.stringify([...new Set(reported.map((e) => e.event))])}; entries by kind ${JSON.stringify(
                kinds(h).reduce<Record<string, number>>((n, k) => {
                    n[k] = (n[k] ?? 0) + 1;
                    return n;
                }, {}),
            )}`,
        );
        expect(a.engine.stats.reloads + b.engine.stats.reloads).toBe(0);
    },
    240_000,
);
