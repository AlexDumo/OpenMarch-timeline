import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
    CREATE_HEADERS,
    type CreateSessionResponse,
    type ServerMessage,
} from "../protocol";
import { sha256Hex } from "../referee";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "../..");

async function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address() as net.AddressInfo;
            const port = addr.port;
            srv.close(() => resolve(port));
        });
    });
}

function nextFrame(ws: WebSocket): Promise<string> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error("Timed out waiting for WebSocket frame")),
            5000,
        );
        ws.once("message", (d) => {
            clearTimeout(timer);
            resolve(d.toString());
        });
    });
}

function waitOpen(ws: WebSocket): Promise<void> {
    return new Promise((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
    });
}

describe("Cloudflare Durable Object adapter via local wrangler dev", () => {
    let proc: ChildProcess | null = null;

    afterEach(async () => {
        if (proc && proc.exitCode === null) {
            proc.kill("SIGTERM");
            await new Promise<void>((resolve) => {
                proc!.once("exit", () => resolve());
                setTimeout(resolve, 3000);
            });
        }
        proc = null;
    });

    it("drives two WebSocket clients through create, snapshot, ping/pong, join, submit/ordered, replace, and reconnect deduplication", async () => {
        const port = await getFreePort();
        const inspectorPort = await getFreePort();
        proc = spawn(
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
                String(inspectorPort),
                "--show-interactive-dev-session=false",
            ],
            {
                cwd: pkgRoot,
                stdio: ["ignore", "pipe", "pipe"],
                env: {
                    ...process.env,
                    WRANGLER_SEND_METRICS: "false",
                },
            },
        );

        let logs = "";
        proc.stdout?.on("data", (d) => {
            logs += d.toString();
        });
        proc.stderr?.on("data", (d) => {
            logs += d.toString();
        });

        // Wait for local wrangler dev server to listen
        const origin = `http://127.0.0.1:${port}`;
        const deadline = Date.now() + 25_000;
        let ready = false;
        while (Date.now() < deadline) {
            try {
                const res = await fetch(`${origin}/s/NONEXISTENT`);
                if (res.status === 404) {
                    ready = true;
                    break;
                }
            } catch {
                // Not listening yet
            }
            await new Promise((r) => setTimeout(r, 200));
        }
        if (!ready) {
            throw new Error(
                `wrangler dev failed to start within 25s:\n${logs}`,
            );
        }

        // 1. Create session
        const initial = new Uint8Array([11, 22, 33, 44]);
        const createRes = await fetch(`${origin}/sessions`, {
            method: "POST",
            headers: {
                [CREATE_HEADERS.appVersion]: "0.2.0",
                [CREATE_HEADERS.fileVersion]: "21",
                [CREATE_HEADERS.showName]: encodeURIComponent("Wrangler DO"),
                [CREATE_HEADERS.checksum]: "chk-0",
            },
            body: initial,
        });
        expect(createRes.status).toBe(201);
        const created = (await createRes.json()) as CreateSessionResponse;

        // 2. Download initial snapshot
        const snap0Res = await fetch(
            `${origin}/sessions/${created.sessionId}/snapshots/0?token=${created.token}`,
        );
        expect(snap0Res.status).toBe(200);
        expect(new Uint8Array(await snap0Res.arrayBuffer())).toEqual(initial);

        // 3. Connect two WebSocket clients
        const ws1 = new WebSocket(
            `ws://127.0.0.1:${port}/sessions/${created.sessionId}/socket?token=${created.token}`,
        );
        const ws2 = new WebSocket(
            `ws://127.0.0.1:${port}/sessions/${created.sessionId}/socket?token=${created.token}`,
        );
        await Promise.all([waitOpen(ws1), waitOpen(ws2)]);

        // Auto-response ping/pong (WebSocket Hibernation API)
        const pongP = nextFrame(ws1);
        ws1.send("ping");
        expect(await pongP).toBe("pong");

        // Join both clients
        const w1P = nextFrame(ws1);
        ws1.send(
            JSON.stringify({
                type: "join",
                v: 1,
                clientId: "alice",
                appVersion: "0.2.0",
                fileVersion: "21",
                user: { name: "Alice" },
            }),
        );
        expect(JSON.parse(await w1P)).toMatchObject({
            type: "welcome",
            clientId: "alice",
            color: 0,
        });

        const m1P = nextFrame(ws1);
        const w2P = nextFrame(ws2);
        ws2.send(
            JSON.stringify({
                type: "join",
                v: 1,
                clientId: "bob",
                appVersion: "0.2.0",
                fileVersion: "21",
                user: { name: "Bob" },
            }),
        );
        expect(JSON.parse(await w2P)).toMatchObject({
            type: "welcome",
            clientId: "bob",
            color: 1,
        });
        expect(JSON.parse(await m1P)).toMatchObject({ type: "members" });

        // Submit command from Alice -> broadcast to both
        const o1P = nextFrame(ws1);
        const o2P = nextFrame(ws2);
        ws1.send(
            JSON.stringify({
                type: "submit",
                v: 1,
                clientSeq: 1,
                baseSeq: 0,
                entry: {
                    kind: "command",
                    command: { id: "move", params: { x: 5 } },
                },
            }),
        );
        const [o1, o2] = [
            JSON.parse(await o1P) as ServerMessage,
            JSON.parse(await o2P) as ServerMessage,
        ];
        expect(o1).toMatchObject({ type: "ordered", entry: { seq: 1 } });
        expect(o2).toEqual(o1);

        // Upload replace from Bob and submit
        const repBytes = new Uint8Array([55, 66, 77]);
        const repHash = await sha256Hex(repBytes);
        const upRes = await fetch(
            `${origin}/sessions/${created.sessionId}/uploads/bob/1?token=${created.token}`,
            { method: "PUT", body: repBytes },
        );
        expect(upRes.status).toBe(200);

        const r1P = nextFrame(ws1);
        const r2P = nextFrame(ws2);
        ws2.send(
            JSON.stringify({
                type: "submit",
                v: 1,
                clientSeq: 1,
                baseSeq: 1,
                entry: {
                    kind: "replace",
                    byteHash: repHash,
                    checksum: "chk-2",
                },
            }),
        );
        expect(JSON.parse(await r1P)).toMatchObject({
            type: "ordered",
            entry: { seq: 2 },
        });
        expect(JSON.parse(await r2P)).toMatchObject({
            type: "ordered",
            entry: { seq: 2 },
        });

        // Reconnect Alice -> sees persisted head = 2, lastClientSeq = 1, and resubmits are deduplicated
        ws1.close();
        const ws1b = new WebSocket(
            `ws://127.0.0.1:${port}/sessions/${created.sessionId}/socket?token=${created.token}`,
        );
        await waitOpen(ws1b);
        const wbP = nextFrame(ws1b);
        ws1b.send(
            JSON.stringify({
                type: "join",
                v: 1,
                clientId: "alice",
                appVersion: "0.2.0",
                fileVersion: "21",
                user: { name: "Alice" },
            }),
        );
        expect(JSON.parse(await wbP)).toMatchObject({
            type: "welcome",
            head: 2,
            lastClientSeq: 1,
            color: 0,
        });

        const dedupP = nextFrame(ws1b);
        ws1b.send(
            JSON.stringify({
                type: "submit",
                v: 1,
                clientSeq: 1,
                baseSeq: 0,
                entry: {
                    kind: "command",
                    command: { id: "move", params: { x: 5 } },
                },
            }),
        );
        expect(JSON.parse(await dedupP)).toEqual(o1);

        ws1b.close();
        ws2.close();
    }, 30_000);
});
