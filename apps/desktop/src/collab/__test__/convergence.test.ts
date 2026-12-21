/* eslint-disable max-lines-per-function */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import { checksum, checksumLines, readerFromSqlite } from "../checksum";
import type { CollabNotice } from "../engine/contract";
import { CollabEngine } from "../engine/engine";
import { createInMemoryReferee, type SessionLogEvent } from "@openmarch/collab";
import type { HeadlessHost } from "../headless/headlessHost";
import {
    inProcessTransport,
    type RefereePort,
} from "../headless/inProcessTransport";
import { memoryRefereePort } from "../headless/memoryRefereePort";
import { createIsolatedClient } from "../headless/isolatedClient";

/**
 * Two (then three) headless clients, each with its own copy of the app's modules and its own
 * node:sqlite show, against the in-memory referee in this process (ADR 0026 Verification). They run registry
 * commands at the same time; afterwards every client must have the same checksum and the same
 * authored tables.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openmarch-collab-"));
const hosts: HeadlessHost[] = [];
const engines: CollabEngine[] = [];

afterEach(() => {
    for (const engine of engines.splice(0)) engine.leave();
    for (const host of hosts.splice(0)) host.close();
});

/** The uploaded show (ADR 0026 §3): the fixture with its undo and redo history cleared */
function uploadOf(fixture: string): Uint8Array {
    const work = path.join(
        dir,
        `upload-${Math.random().toString(36).slice(2)}.dots`,
    );
    fs.copyFileSync(fixture, work);
    const db = new DatabaseSync(work);
    db.exec("DELETE FROM history_undo; DELETE FROM history_redo;");
    const out = `${work}.vacuum`;
    db.exec(`VACUUM INTO '${out}'`);
    db.close();
    const bytes = new Uint8Array(fs.readFileSync(out));
    fs.rmSync(out);
    fs.rmSync(work);
    return bytes;
}

async function bytesChecksum(bytes: Uint8Array): Promise<string> {
    const file = path.join(
        dir,
        `sum-${Math.random().toString(36).slice(2)}.dots`,
    );
    fs.writeFileSync(file, bytes);
    const db = new DatabaseSync(file);
    try {
        return await checksum(readerFromSqlite(db));
    } finally {
        db.close();
        fs.rmSync(file);
    }
}

async function joinClient(
    port: RefereePort,
    name: string,
    upload: Uint8Array,
    pragmas: string[] = [],
) {
    const file = path.join(
        dir,
        `${name}-${Math.random().toString(36).slice(2)}.dots`,
    );
    // Whatever is there is replaced by the session's snapshot on join
    fs.writeFileSync(file, upload);
    const host = await createIsolatedClient(file, { pragmas });
    hosts.push(host);
    const notices: CollabNotice[] = [];
    const engine = new CollabEngine({
        host,
        clientId: name,
        user: { name },
        appVersion: "test",
        fileVersion: "test",
        connect: () => inProcessTransport(port, { clientId: name }),
        log: () => undefined,
    });
    engines.push(engine);
    engine.onNotice((n) => notices.push(n));
    // Every write in this client's app is the session's now: commands pass, anything else is
    // refused (so a command writing outside its own connection would show up as a failure)
    host.modules.setSessionWriteGate({
        policy: host.modules.blockEverySessionWrite,
        submitReplace: (write) => engine.submitReplace(write),
    });
    await engine.start();
    return { host, engine, notices, name };
}

type Client = Awaited<ReturnType<typeof joinClient>>;

/** Every client live, nothing pending, all at the same confirmed seq, twice in a row */
async function settled(clients: Client[]) {
    let calm = 0;
    for (let i = 0; i < 1000; i++) {
        const statuses = clients.map(({ engine }) => engine.status());
        const head = Math.max(...statuses.map((s) => s.head));
        if (
            statuses.every(
                (s) =>
                    s.confirmed === head &&
                    s.pending === 0 &&
                    s.phase === "live",
            )
        ) {
            if (++calm === 2) return;
        } else calm = 0;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(
        `Clients didn't settle: ${clients
            .map(
                ({ name, engine }) =>
                    `${name} ${JSON.stringify(engine.status())}`,
            )
            .join("; ")}`,
    );
}

/** The show's hashed lines on one client, read raw (not through the app's db) */
async function linesOf(host: HeadlessHost): Promise<string[]> {
    const lines: string[] = [];
    for await (const line of checksumLines(readerFromSqlite(host.file.raw)))
        lines.push(line);
    return lines;
}

const ids = (host: HeadlessHost, table: string) =>
    host.file.raw
        .prepare(`SELECT id FROM ${table} ORDER BY id`)
        .all()
        .map((row) => Number((row as { id: number }).id));

const run = (client: Client, id: string, params: Record<string, unknown>) =>
    client.engine.submitCommand({ id, params, context: { basic: false } });

betterSqliteTestWithProxy(
    "two clients run commands at once and end with the same show; a third joins from a snapshot",
    async ({ task, marchersAndPages: _ }) => {
        const upload = uploadOf(getTempDotsPath(task));
        const uploadChecksum = await bytesChecksum(upload);
        let now = 1_000_000;
        const events: SessionLogEvent[] = [];
        const referee = createInMemoryReferee({
            clock: () => now,
            onLog: (event) => events.push(event),
        });
        const { sessionId, token } = await referee.createSession(upload, {
            appVersion: "test",
            fileVersion: "test",
            showName: "Show",
            checksum: uploadChecksum,
        });
        const port = memoryRefereePort(referee, sessionId, token);
        const a = await joinClient(port, "A", upload);
        // B reads unordered rows backwards: a read that relies on row order shows up as a mismatch
        const b = await joinClient(port, "B", upload, [
            "PRAGMA reverse_unordered_selects = ON",
        ]);

        // Joining loaded the snapshot with the checksum it was uploaded with
        expect(await a.host.checksum()).toBe(uploadChecksum);
        expect(await b.host.checksum()).toBe(uploadChecksum);
        // The app's path (drizzle sqlite-proxy) and the raw path hash the same
        expect(await checksum(readerFromSqlite(a.host.file.raw))).toBe(
            uploadChecksum,
        );

        const marchersBefore = ids(a.host, "marchers");

        // At the same moment: A adds two trumpets; B adds a flute. Both insert marchers from the
        // same max id, so one of them is reordered and reloads
        const [a1, b1] = await Promise.all([
            run(a, "addMarchers", {
                marchers: [{ section: "Trumpet", count: 2 }],
            }),
            run(b, "addMarchers", {
                marchers: [{ section: "Flute", count: 1 }],
            }),
        ]);
        expect(a1.kind).toBe("applied");
        expect(b1.kind).toBe("applied");
        expect((await run(a, "addPages", { counts: [8] })).kind).toBe(
            "applied",
        );
        await settled([a, b]);
        const reloads = () =>
            [...a.notices, ...b.notices].filter((n) => n.kind === "reloaded")
                .length;
        expect(reloads()).toBeGreaterThanOrEqual(1);

        // B tags the new marchers, then undoes and redoes it
        const newMarchers = ids(a.host, "marchers").filter(
            (id) => !marchersBefore.includes(id),
        );
        expect(newMarchers).toHaveLength(3);
        const b2 = await run(b, "tagMarchers", {
            new_tag: "New ones",
            add: newMarchers,
        });
        expect(b2.kind, JSON.stringify(b2)).toBe("applied");
        await settled([a, b]);
        // B's tag is the newest step: A can't undo (someone edited after A's step); B can
        expect(a.engine.status().canUndo).toBe(false);
        expect(b.engine.status().canUndo).toBe(true);
        await b.engine.undo();
        await settled([a, b]);
        expect(b.engine.status().canRedo).toBe(true);
        await b.engine.redo();
        await settled([a, b]);

        // Same show everywhere: checksums and every hashed line
        const sumA = await a.host.checksum();
        expect(await b.host.checksum()).toBe(sumA);
        expect(await linesOf(b.host)).toEqual(await linesOf(a.host));
        expect(sumA).not.toBe(uploadChecksum);

        // The row-id question (ADR 0026 Context): the new rows got the same ids on both clients
        expect(ids(b.host, "marchers")).toEqual(ids(a.host, "marchers"));
        expect(ids(b.host, "pages")).toEqual(ids(a.host, "pages"));
        expect(ids(b.host, "tags")).toEqual(ids(a.host, "tags"));

        // More edits from both at once, up to the checkpoint at 50, where both report checksums
        while (a.engine.status().confirmed < 50) {
            const left = 50 - a.engine.status().confirmed;
            if (left >= 2)
                await Promise.all([
                    run(a, "addPages", { counts: [2] }),
                    run(b, "addPages", { counts: [4] }),
                ]);
            else await run(a, "addPages", { counts: [2] });
            await settled([a, b]);
        }
        expect(a.engine.status().confirmed).toBe(50);
        expect(await linesOf(b.host)).toEqual(await linesOf(a.host));

        // 30 s idle: the referee asks A for a snapshot at 50, trusted by B's checksum (§7)
        now += 31_000;
        referee.tick(sessionId);
        const hasSnapshot = () =>
            referee.getSnapshot(sessionId, token, 50).then(
                () => true,
                () => false,
            );
        for (let i = 0; i < 200 && !(await hasSnapshot()); i++)
            await new Promise((resolve) => setTimeout(resolve, 10));
        expect(await hasSnapshot()).toBe(true);

        // C joins from that snapshot: loaded in a new client, it has the checksum it was taken with
        const c = await joinClient(port, "C", upload);
        expect(c.engine.debugState().baseSeq).toBe(50);
        await settled([a, b, c]);
        expect(await c.host.checksum()).toBe(await a.host.checksum());
        expect(await linesOf(c.host)).toEqual(await linesOf(a.host));
        // Nobody reported a checksum that disagrees
        expect(events.filter((e) => e.event === "checksum_mismatch")).toEqual(
            [],
        );

        // eslint-disable-next-line no-console
        console.log(
            `collab convergence: ${a.engine.status().confirmed} entries, reloads ${reloads()}, marchers ${JSON.stringify(ids(a.host, "marchers").slice(-4))}`,
        );
    },
);
