import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
    CLOSE_CODES,
    CREATE_HEADERS,
    type CreateSessionResponse,
    type ServerMessage,
} from "../protocol";
import { startCollabServer, type RunningCollabServer } from "../node-server";
import { sha256Hex } from "../referee";

function nextFrame(ws: WebSocket): Promise<string> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error("Timed out waiting for WebSocket frame")),
            5000,
        );
        ws.once("message", (data) => {
            clearTimeout(timer);
            resolve(data.toString());
        });
    });
}

function waitOpen(ws: WebSocket): Promise<void> {
    return new Promise((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
    });
}

function waitClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
    return new Promise((resolve) => {
        ws.once("close", (code, reason) =>
            resolve({ code, reason: reason.toString() }),
        );
    });
}

describe("Node HTTP + WebSocket referee server (node-server.ts)", () => {
    let running: RunningCollabServer | null = null;

    afterEach(async () => {
        if (running) {
            await running.close();
            running = null;
        }
    });

    it("serves session creation, join helper HTML/JSON, snapshots, uploads, CORS, and WebSocket sync", async () => {
        const logs: string[] = [];
        running = await startCollabServer({
            host: "127.0.0.1",
            port: 0,
            log: (line) => logs.push(line),
        });

        const initial = new Uint8Array([1, 2, 3, 4, 5, 6]);
        const createRes = await fetch(`${running.origin}/sessions`, {
            method: "POST",
            headers: {
                Origin: "http://localhost:5173",
                [CREATE_HEADERS.appVersion]: "0.2.0",
                [CREATE_HEADERS.fileVersion]: "21",
                [CREATE_HEADERS.showName]: encodeURIComponent("Local Demo"),
                [CREATE_HEADERS.checksum]: "chk-0",
            },
            body: initial,
        });
        expect(createRes.status).toBe(201);
        expect(createRes.headers.get("access-control-allow-origin")).toBe(
            "http://localhost:5173",
        );
        const created = (await createRes.json()) as CreateSessionResponse;
        expect(created.joinUrl).toBe(
            `${running.origin}/s/${created.sessionId}#${created.token}`,
        );

        // GET /s/:sessionId HTML & JSON
        const htmlRes = await fetch(`${running.origin}/s/${created.sessionId}`);
        expect(htmlRes.status).toBe(200);
        expect(await htmlRes.text()).toContain("Local Demo");

        const jsonRes = await fetch(
            `${running.origin}/s/${created.sessionId}`,
            {
                headers: { Accept: "application/json" },
            },
        );
        expect(jsonRes.status).toBe(200);
        expect(await jsonRes.json()).toMatchObject({
            sessionId: created.sessionId,
            exists: true,
            showName: "Local Demo",
        });

        // GET snapshot 0
        const snapRes = await fetch(
            `${running.origin}/sessions/${created.sessionId}/snapshots/0?token=${created.token}`,
        );
        expect(snapRes.status).toBe(200);
        expect(new Uint8Array(await snapRes.arrayBuffer())).toEqual(initial);

        // Bad token over WebSocket -> refused bad_token + close 4001
        const badWs = new WebSocket(
            `ws://127.0.0.1:${running.port}/sessions/${created.sessionId}/socket?token=nope`,
        );
        const badMsgP = nextFrame(badWs);
        const badCloseP = waitClose(badWs);
        expect(JSON.parse(await badMsgP)).toMatchObject({
            type: "refused",
            code: "bad_token",
        });
        expect((await badCloseP).code).toBe(CLOSE_CODES.bad_token);

        // Two real WebSocket clients join, ping/pong, submit command, and submit replace
        const ws1 = new WebSocket(
            `ws://127.0.0.1:${running.port}/sessions/${created.sessionId}/socket?token=${created.token}`,
        );
        const ws2 = new WebSocket(
            `ws://127.0.0.1:${running.port}/sessions/${created.sessionId}/socket?token=${created.token}`,
        );
        await Promise.all([waitOpen(ws1), waitOpen(ws2)]);

        const pongP = nextFrame(ws1);
        ws1.send("ping");
        expect(await pongP).toBe("pong");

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

        // Submit command -> both receive ordered seq 1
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
                    command: { id: "move", params: { dx: 1 } },
                },
            }),
        );
        const [o1, o2] = [
            JSON.parse(await o1P) as ServerMessage,
            JSON.parse(await o2P) as ServerMessage,
        ];
        expect(o1).toMatchObject({ type: "ordered", entry: { seq: 1 } });
        expect(o2).toEqual(o1);

        // Upload replace via HTTP PUT and submit replace -> downloadable at snapshots/2
        const repBytes = new Uint8Array([9, 8, 7, 6]);
        const repHash = await sha256Hex(repBytes);
        const upRes = await fetch(
            `${running.origin}/sessions/${created.sessionId}/uploads/bob/1?token=${created.token}`,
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

        const snap2Res = await fetch(
            `${running.origin}/sessions/${created.sessionId}/snapshots/2?token=${created.token}`,
        );
        expect(snap2Res.status).toBe(200);
        expect(new Uint8Array(await snap2Res.arrayBuffer())).toEqual(repBytes);

        ws1.close();
        ws2.close();
        expect(logs.some((l) => l.includes("session_created"))).toBe(true);
        expect(logs.some((l) => l.includes("entry_ordered"))).toBe(true);
    });
});
