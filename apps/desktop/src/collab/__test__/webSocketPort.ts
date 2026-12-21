import { CREATE_HEADERS, type CreateSessionResponse } from "@openmarch/collab";
import type { RefereePort } from "../headless/inProcessTransport";

/**
 * A referee over the network (ADR 0026 §2): `POST /sessions`, the session's socket and its HTTP
 * file routes, as `wrangler dev` serves the Durable Object adapter or the Node server does. For
 * the harness: the engine talks to it through `inProcessTransport`, as to the in-memory one.
 */

/** Creates a session from `upload` on the referee at `origin` */
export async function createRemoteSession(
    origin: string,
    upload: Uint8Array,
    checksum: string,
): Promise<CreateSessionResponse> {
    const res = await fetch(`${origin}/sessions`, {
        method: "POST",
        headers: {
            [CREATE_HEADERS.appVersion]: "test",
            [CREATE_HEADERS.fileVersion]: "test",
            [CREATE_HEADERS.showName]: "Show",
            [CREATE_HEADERS.checksum]: checksum,
        },
        body: upload,
    });
    if (res.status !== 201)
        throw new Error(
            `Creating a session: ${res.status} ${await res.text()}`,
        );
    return (await res.json()) as CreateSessionResponse;
}

export function webSocketRefereePort(
    origin: string,
    sessionId: string,
    token: string,
): RefereePort {
    const base = `${origin}/sessions/${sessionId}`;
    const ok = async (res: Response, what: string) => {
        if (!res.ok)
            throw new Error(`${what}: ${res.status} ${await res.text()}`);
        return res;
    };
    return {
        connect(toClient) {
            const socket = new WebSocket(
                `${base.replace(/^http/, "ws")}/socket?token=${token}`,
            );
            const queued: string[] = [];
            let closed = false;
            socket.addEventListener("open", () => {
                for (const text of queued.splice(0)) socket.send(text);
            });
            socket.addEventListener("message", (event: MessageEvent) => {
                const text = String(event.data);
                // A text "pong" answers a "ping"; the engine never pings
                if (text === "pong") return;
                toClient.send(JSON.parse(text) as unknown);
            });
            socket.addEventListener("close", (event: CloseEvent) => {
                if (closed) return;
                closed = true;
                toClient.close(event.code, event.reason);
            });
            return {
                receive(message) {
                    const text = JSON.stringify(message);
                    if (socket.readyState === WebSocket.OPEN) socket.send(text);
                    else if (socket.readyState === WebSocket.CONNECTING)
                        queued.push(text);
                },
                close() {
                    closed = true;
                    socket.close(1000, "closed");
                },
            };
        },
        async getSnapshot(seq) {
            const res = await ok(
                await fetch(`${base}/snapshots/${seq}?token=${token}`),
                `Snapshot ${seq}`,
            );
            return new Uint8Array(await res.arrayBuffer());
        },
        async putSnapshot(seq, clientId, bytes) {
            await ok(
                await fetch(
                    `${base}/snapshots/${seq}?token=${token}&clientId=${encodeURIComponent(clientId)}`,
                    { method: "PUT", body: bytes },
                ),
                `Uploading snapshot ${seq}`,
            );
        },
        async putUpload(clientId, clientSeq, bytes) {
            await ok(
                await fetch(
                    `${base}/uploads/${encodeURIComponent(clientId)}/${clientSeq}?token=${token}`,
                    { method: "PUT", body: bytes },
                ),
                `Uploading replace ${clientSeq}`,
            );
        },
    };
}
