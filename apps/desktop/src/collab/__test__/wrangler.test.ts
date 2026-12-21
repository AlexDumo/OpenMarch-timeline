/* eslint-disable max-lines-per-function */
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import {
    assertConverged,
    Harness,
    HostPool,
    REVERSE_UNORDERED,
    replaceWrite,
    report,
    run,
    showInfo,
    uploadOf,
    type Client,
} from "./harness";

/**
 * One scripted scenario against the Cloudflare Durable Object adapter as `wrangler dev` runs it
 * on this machine (workerd, local SQLite storage; no account, no network beyond localhost): two
 * headless clients over real WebSockets and HTTP compete, undo, reconnect with submits in flight
 * and replace the show, then must have the same show as each other (ADR 0026 Verification).
 *
 * Opt-in (it starts wrangler, about 10 s): `COLLAB_WRANGLER=1`.
 */

const enabled = process.env.COLLAB_WRANGLER === "1";
const collabPackage = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../../packages/collab",
);

const freePort = () =>
    new Promise<number>((resolve, reject) => {
        const server = net.createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as net.AddressInfo;
            server.close(() => resolve(port));
        });
    });

async function startWrangler(): Promise<{
    origin: string;
    proc: ChildProcess;
}> {
    const port = await freePort();
    const proc = spawn(
        "pnpm",
        [
            "exec",
            "wrangler",
            "dev",
            "--config",
            "durable-object/wrangler.toml",
            "--ip",
            "127.0.0.1",
            "--port",
            String(port),
            "--inspector-port",
            String(await freePort()),
            "--show-interactive-dev-session=false",
            // A fresh session store each run
            "--persist-to",
            path.join(pool.dir, "wrangler-state"),
        ],
        {
            cwd: collabPackage,
            stdio: ["ignore", "pipe", "pipe"],
            env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
        },
    );
    let logs = "";
    proc.stdout?.on("data", (d: Buffer) => (logs += d.toString()));
    proc.stderr?.on("data", (d: Buffer) => (logs += d.toString()));
    const origin = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        try {
            if ((await fetch(`${origin}/s/NONE`)).status === 404)
                return { origin, proc };
        } catch {
            // Not listening yet
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    proc.kill("SIGTERM");
    throw new Error(`wrangler dev didn't start:\n${logs}`);
}

const pool = new HostPool();
let wrangler: ChildProcess | null = null;
let harness: Harness | null = null;

afterAll(async () => {
    harness?.leaveAll();
    if (wrangler && wrangler.exitCode === null) {
        const proc = wrangler;
        proc.kill("SIGTERM");
        await new Promise<void>((resolve) => {
            proc.once("exit", () => resolve());
            setTimeout(resolve, 5000);
        });
    }
    await pool.close();
});

async function atOnce(
    h: Harness,
    clients: Client[],
    runs: (() => Promise<unknown>)[],
) {
    for (const c of clients) {
        c.up.hold();
        c.down.hold();
    }
    const outcomes = await Promise.all(runs.map((r) => r()));
    for (const c of clients) {
        c.up.release();
        c.down.release();
    }
    await h.settled(clients);
    return outcomes;
}

describe.runIf(enabled)("against wrangler dev", () => {
    betterSqliteTestWithProxy(
        "competing edits, undo, a reconnect and a replace converge on the Durable Object referee",
        async ({ task, marchersAndPages: _ }) => {
            const started = Date.now();
            const upload = uploadOf(getTempDotsPath(task));
            const server = await startWrangler();
            wrangler = server.proc;
            const h = await Harness.remote(server.origin, upload);
            harness = h;
            const a = await h.join("A", await pool.get("A", upload));
            const b = await h.join(
                "B",
                await pool.get("B", upload, [REVERSE_UNORDERED]),
            );
            const show = await showInfo(a.host);
            const [, p1, p2, , p4, p5] = show.pages;
            const someone = show.marchers.slice(0, 6);

            // Counts inserted while performers move on a later page
            const first = await atOnce(
                h,
                [a, b],
                [
                    () =>
                        run(a, "setTimeSignature", {
                            measure: 2,
                            time_signature: "5/4",
                            only_this_measure: true,
                        }),
                    () =>
                        run(b, "movePerformers", {
                            performers: someone,
                            toward: "front",
                            steps: 4,
                            when: { page: p4!.id },
                        }),
                ],
            );
            expect(first.map((o) => (o as { kind: string }).kind)).toEqual([
                "applied",
                "applied",
            ]);
            await assertConverged(
                h,
                [a, b],
                "wrangler: time signature vs move",
            );

            // A shape placed by each at once, on pages a move apart
            await atOnce(
                h,
                [a, b],
                [
                    () =>
                        run(a, "placeShape", {
                            performers: show.marchers.slice(0, 5),
                            when: { page: p2!.id },
                            shape: {
                                kind: "circle",
                                center: { x_steps: 0, y_steps: 40 },
                                radius_steps: 6,
                            },
                        }),
                    () =>
                        run(b, "placePerformers", {
                            positions: someone.map((performer, i) => ({
                                performer,
                                x_steps: -10 + 4 * i,
                                y_steps: 20,
                            })),
                            when: { page: p5!.id },
                        }),
                ],
            );
            await assertConverged(h, [a, b], "wrangler: shape vs place");

            // A's own newest step (nobody's after it, ADR 0026 §6) undone, then redone
            await run(a, "movePerformers", {
                performers: someone.slice(2, 4),
                toward: "side_2",
                steps: 2,
                when: { page: p4!.id },
            });
            await h.settled();
            expect(a.engine.status().canUndo).toBe(true);
            await a.engine.undo();
            await h.settled();
            await a.engine.redo();
            await h.settled();
            await assertConverged(h, [a, b], "wrangler: undo and redo");

            // B's socket drops while one submit is ordered but unanswered and another never got
            // there: it reconnects, resends only the missing one, and each is ordered once
            const headBefore = h.head();
            b.down.hold();
            await run(b, "setTempo", {
                range: { first_page: p1!.id, last_page: p1!.id },
                bpm: 132,
            });
            await new Promise((resolve) => setTimeout(resolve, 300));
            b.up.hold();
            await run(b, "movePerformers", {
                performers: someone.slice(0, 2),
                toward: "back",
                steps: 2,
                when: { page: p5!.id },
            });
            b.transport().drop();
            b.up.release();
            b.down.release();
            await h.settled();
            expect(h.head()).toBe(headBefore + 2);
            const submits = b.sent
                .filter((m) => (m as { type: string }).type === "submit")
                .map((m) => (m as { clientSeq: number }).clientSeq);
            // The tempo once; the move, then the move again after reconnecting
            const last = submits.at(-1)!;
            expect(submits.slice(-3)).toEqual([last - 1, last, last]);
            await assertConverged(h, [a, b], "wrangler: reconnect");

            // A replaces the whole show (a write that isn't a command, ADR 0026 §9)
            await replaceWrite(a, [
                `UPDATE marchers SET name = 'Replaced' WHERE id = ${show.marchers.at(-1)}`,
            ]);
            await h.settled();
            const state = await assertConverged(h, [a, b], "wrangler: replace");
            expect(
                b.host.file.raw
                    .prepare("SELECT name FROM marchers WHERE id = ?")
                    .get(show.marchers.at(-1)!),
            ).toEqual({ name: "Replaced" });

            report(
                `wrangler dev: head ${h.head()}, notices ${JSON.stringify(h.noticeCounts())}, positions ${state.positions.length}, ${Math.round((Date.now() - started) / 1000)} s`,
            );

            // Row changes (council 2's verdict) on the same Durable Object: a new session whose
            // clients send each edit as its changes. Two drags at the same moment are both kept
            h.leaveAll();
            const rows = await Harness.remote(server.origin, upload, {
                history: false,
            });
            harness = rows;
            const ra = await rows.join(
                "RA",
                await pool.get("RA", upload, [], { rowChanges: true }),
            );
            const rb = await rows.join(
                "RB",
                await pool.get("RB", upload, [REVERSE_UNORDERED], {
                    rowChanges: true,
                }),
            );
            // A person's edit: the command runs as theirs and its write goes through the gate
            const drag = (client: Client, pageId: number, y: number) => {
                const { modules } = client.host;
                const command = modules.COMMANDS.find(
                    (c) => c.id === "placePerformers",
                )!;
                return modules.runCommand(
                    command as never,
                    {
                        positions: someone.map((performer, i) => ({
                            performer,
                            x_steps: -10 + 4 * i,
                            y_steps: y,
                        })),
                        when: { page: pageId },
                    },
                    { surface: "person" },
                );
            };
            await atOnce(
                rows,
                [ra, rb],
                [() => drag(ra, p2!.id, 12), () => drag(rb, p5!.id, 30)],
            );
            await assertConverged(
                rows,
                [ra, rb],
                "wrangler: row changes, two drags at once",
                { history: false },
            );
            const lost = ra.engine.stats.lost + rb.engine.stats.lost;
            const rerun = ra.engine.stats.rerun + rb.engine.stats.rerun;
            expect([lost, rerun]).toEqual([1, 1]);
            expect(ra.engine.stats.reloads + rb.engine.stats.reloads).toBe(0);
            const sentKinds = [...ra.sent, ...rb.sent]
                .filter((m) => (m as { type: string }).type === "submit")
                .map((m) => (m as { entry: { kind: string } }).entry.kind);
            expect(new Set(sentKinds)).toEqual(new Set(["changes"]));
            report(
                `wrangler dev, row changes: head ${rows.head()}, lost ${lost}, run again ${rerun}, reloads 0`,
            );
        },
        180_000,
    );
});
