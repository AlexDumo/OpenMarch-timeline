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
import { createFakeReferee, type FakeReferee } from "../headless/fakeReferee";
import type { HeadlessHost } from "../headless/headlessHost";
import { inProcessTransport } from "../headless/inProcessTransport";
import { createIsolatedClient } from "../headless/isolatedClient";

/**
 * Two (then three) headless clients, each with its own copy of the app's modules and its own
 * node:sqlite show, against a referee in this process (ADR 0026 Verification). They run registry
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
    referee: FakeReferee,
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
        connect: () => inProcessTransport(referee, { clientId: name }),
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

async function settled(referee: FakeReferee, clients: Client[]) {
    for (let i = 0; i < 400; i++) {
        if (
            clients.every(
                ({ engine }) =>
                    engine.status().confirmed === referee.head &&
                    engine.status().pending === 0 &&
                    engine.status().phase === "live",
            )
        )
            return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(
        `Clients didn't settle: head ${referee.head}, ${clients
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

betterSqliteTestWithProxy(
    "two clients run commands at once and end with the same show",
    async ({ task, marchersAndPages: _ }) => {
        const upload = uploadOf(getTempDotsPath(task));
        const uploadChecksum = await bytesChecksum(upload);
        const referee = createFakeReferee({
            snapshot: upload,
            checksum: uploadChecksum,
            appVersion: "test",
            fileVersion: "test",
        });
        const a = await joinClient(referee, "A", upload);
        // B reads unordered rows backwards: a read that relies on row order shows up as a mismatch
        const b = await joinClient(referee, "B", upload, [
            "PRAGMA reverse_unordered_selects = ON",
        ]);

        // Joining loaded the snapshot with the checksum it was uploaded with: nothing reported
        expect(referee.checksums.size).toBe(0);
        expect(await a.host.checksum()).toBe(uploadChecksum);
        expect(await b.host.checksum()).toBe(uploadChecksum);
        // The app's path (drizzle sqlite-proxy) and the raw path hash the same
        expect(await checksum(readerFromSqlite(a.host.file.raw))).toBe(
            uploadChecksum,
        );

        const marchersBefore = ids(a.host, "marchers");

        // At the same moment: A adds two trumpets and a page; B adds a flute. Both insert
        // marchers from the same max id, so one of them is reordered and reloads
        const [a1, b1] = await Promise.all([
            a.engine.submitCommand({
                id: "addMarchers",
                params: { marchers: [{ section: "Trumpet", count: 2 }] },
                context: { basic: false },
            }),
            b.engine.submitCommand({
                id: "addMarchers",
                params: { marchers: [{ section: "Flute", count: 1 }] },
                context: { basic: false },
            }),
        ]);
        expect(a1.kind).toBe("applied");
        expect(b1.kind).toBe("applied");
        const a2 = await a.engine.submitCommand({
            id: "addPages",
            params: { counts: [8] },
            context: { basic: false },
        });
        await settled(referee, [a, b]);

        // One of them reloaded (its insert was second) and ran again in its real place
        const reloads = [...a.notices, ...b.notices].filter(
            (n) => n.kind === "reloaded",
        );
        expect(reloads.length).toBeGreaterThanOrEqual(1);

        // B tags the new trumpets while A changes tempo… then A undoes its newest step
        const newMarchers = ids(a.host, "marchers").filter(
            (id) => !marchersBefore.includes(id),
        );
        expect(newMarchers).toHaveLength(3);
        const b2 = await b.engine.submitCommand({
            id: "tagMarchers",
            params: { new_tag: "New ones", add: newMarchers },
            context: { basic: false },
        });
        await settled(referee, [a, b]);
        expect(b2.kind, JSON.stringify(b2)).toBe("applied");
        // B's tag is the newest step: A can't undo (someone edited after A's step); B can
        expect(a.engine.status().canUndo).toBe(false);
        expect(b.engine.status().canUndo).toBe(true);
        await b.engine.undo();
        await settled(referee, [a, b]);
        expect(b.engine.status().canRedo).toBe(true);
        await b.engine.redo();
        await settled(referee, [a, b]);

        // Same show everywhere: checksums and every hashed line
        const [sumA, sumB] = [await a.host.checksum(), await b.host.checksum()];
        expect(sumB).toBe(sumA);
        expect(await linesOf(b.host)).toEqual(await linesOf(a.host));
        expect(sumA).not.toBe(uploadChecksum);
        expect(a2.kind).toBe("applied");

        // The row-id question (ADR 0026 Context): the new rows got the same ids on both clients
        expect(ids(b.host, "marchers")).toEqual(ids(a.host, "marchers"));
        expect(ids(b.host, "pages")).toEqual(ids(a.host, "pages"));
        expect(ids(b.host, "tags")).toEqual(ids(a.host, "tags"));

        // A snapshot taken by one client loads in a new client with its checksum (§7)
        const snapshotSeq = referee.head;
        referee.requestSnapshot("A", snapshotSeq);
        const hasSnapshot = () =>
            referee.getSnapshot(snapshotSeq).then(
                () => true,
                () => false,
            );
        for (let i = 0; i < 200 && !(await hasSnapshot()); i++)
            await new Promise((resolve) => setTimeout(resolve, 10));
        expect(await hasSnapshot()).toBe(true);
        const c = await joinClient(referee, "C", upload);
        await settled(referee, [a, b, c]);
        expect(await c.host.checksum()).toBe(sumA);
        expect(await linesOf(c.host)).toEqual(await linesOf(a.host));
        // Nobody reported a checksum that disagrees
        for (const bySeq of referee.checksums.values())
            expect(new Set(bySeq.values()).size).toBe(1);

        // eslint-disable-next-line no-console
        console.log(
            `collab convergence: ${referee.head} entries, reloads ${reloads.length}, marchers ${JSON.stringify(ids(a.host, "marchers").slice(-4))}`,
        );
    },
);
