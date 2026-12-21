import { DurableObject } from "cloudflare:workers";
import {
    CLOSE_CODES,
    CREATE_HEADERS,
    type ServerMessage,
} from "../../src/protocol";
import { Session, type SessionConnection } from "../../src/referee";
import {
    DurableObjectSessionStore,
    type DurableObjectStorageLike,
} from "./sql-store";

interface SocketAttachment {
    connId: string;
    clientId: string | null;
    joined: boolean;
}

const TEXT_DECODER = new TextDecoder();

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function jsonResponse(payload: unknown, status = 200): Response {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8" },
    });
}

/**
 * One Cloudflare Durable Object per collaborative session (ADR 0026 §12).
 *
 * Uses SQLite storage (`ctx.storage.sql` + `transactionSync`), WebSocket Hibernation
 * (`ctx.acceptWebSocket`, `serializeAttachment`, `setWebSocketAutoResponse` for ping/pong),
 * and Durable Object Alarms (never `setInterval`).
 */
export class SessionDurableObject extends DurableObject {
    private readonly store: DurableObjectSessionStore;
    private readonly session: Session;
    private readonly wsMap = new WeakMap<
        CfWebSocket,
        { connId: string; conn: SessionConnection; lastClientId: string | null }
    >();

    constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
        super(ctx, env);
        // Handle "ping" -> "pong" without waking the DO from hibernation (ADR 0026 §2, §12)
        this.ctx.setWebSocketAutoResponse(
            new WebSocketRequestResponsePair("ping", "pong"),
        );

        this.store = new DurableObjectSessionStore(
            this.ctx.storage as unknown as DurableObjectStorageLike,
        );
        this.ctx.blockConcurrencyWhile(async () => {
            this.store.initSchema();
        });

        this.session = new Session({
            store: this.store,
            onLog: (ev) => {
                const detail = ev.detail ? ` ${JSON.stringify(ev.detail)}` : "";
                console.log(
                    `${new Date(ev.at).toISOString()} [${ev.sessionId}] ${ev.event}${detail}`,
                );
            },
        });

        // Rehydrate any WebSockets that survived hibernation
        for (const ws of this.ctx.getWebSockets()) {
            const attachment =
                ws.deserializeAttachment() as SocketAttachment | null;
            const connId = attachment?.connId ?? crypto.randomUUID();
            const conn = this.wrapWebSocket(ws, connId);
            this.wsMap.set(ws, {
                connId,
                conn,
                lastClientId: attachment?.clientId ?? null,
            });
            if (attachment?.joined && attachment.clientId) {
                this.session.reattachJoinedConnection(
                    conn,
                    attachment.clientId,
                );
            } else {
                this.session.attachConnection(conn);
            }
        }
    }

    async fetch(request: Request): Promise<Response> {
        const url = new URL(request.url);
        const path = url.pathname;

        // Internal create from Worker `POST /sessions`
        if (request.method === "POST" && path === "/internal/create") {
            if (this.store.getMeta() !== null) {
                return jsonResponse({ error: "session_exists" }, 409);
            }
            const sessionId = request.headers.get("x-openmarch-session-id");
            const token = request.headers.get("x-openmarch-session-token");
            const appVersion = request.headers.get(CREATE_HEADERS.appVersion);
            const fileVersion = request.headers.get(CREATE_HEADERS.fileVersion);
            const rawShowName =
                request.headers.get(CREATE_HEADERS.showName) ?? "";
            const checksum = request.headers.get(CREATE_HEADERS.checksum);

            if (
                !sessionId ||
                !token ||
                !appVersion ||
                !fileVersion ||
                !checksum
            ) {
                return jsonResponse(
                    {
                        error: "malformed",
                        message: "Missing required session creation headers",
                    },
                    400,
                );
            }

            let showName = rawShowName;
            try {
                showName = decodeURIComponent(rawShowName);
            } catch {
                // Keep raw string
            }

            const bytes = new Uint8Array(await request.arrayBuffer());
            await this.session.initialize({
                sessionId,
                token,
                appVersion,
                fileVersion,
                showName,
                checksum,
                bytes,
            });
            await this.syncAlarm();
            return jsonResponse({ ok: true }, 201);
        }

        // Join helper page: GET /s/:sessionId
        const joinMatch = /^\/s\/([^/]+)$/.exec(path);
        if (request.method === "GET" && joinMatch) {
            const sessionId = decodeURIComponent(joinMatch[1]!);
            const meta = this.session.getMeta();
            const accept = request.headers.get("accept") ?? "";
            if (accept.includes("application/json")) {
                return jsonResponse(
                    {
                        sessionId,
                        exists: meta !== null,
                        showName: meta?.showName,
                        appVersion: meta?.appVersion,
                        fileVersion: meta?.fileVersion,
                        message: meta
                            ? "Copy this full join URL (including the #token fragment) and paste it into OpenMarch → Join Collaborative Session."
                            : "This collaborative session was not found or has ended.",
                    },
                    meta ? 200 : 404,
                );
            }
            const title = meta
                ? `Join ${escapeHtml(meta.showName || sessionId)} — OpenMarch`
                : "Session not found — OpenMarch";
            const body = meta
                ? `<h1>Join OpenMarch Collaborative Session</h1>
<p>Show: <strong>${escapeHtml(meta.showName || "(untitled)")}</strong></p>
<p>Session ID: <code>${escapeHtml(sessionId)}</code> (OpenMarch ${escapeHtml(meta.appVersion)}, file v${escapeHtml(meta.fileVersion)})</p>
<p>Copy the full URL from your browser address bar (including the <code>#token</code> part) and paste it into <strong>OpenMarch → Join Collaborative Session</strong>.</p>`
                : `<h1>Session not found</h1>
<p>Session <code>${escapeHtml(sessionId)}</code> does not exist or has ended.</p>`;
            return new Response(
                `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`,
                {
                    status: meta ? 200 : 404,
                    headers: { "Content-Type": "text/html; charset=utf-8" },
                },
            );
        }

        // WebSocket: GET /sessions/:sessionId/socket?token=...
        if (/^\/sessions\/[^/]+\/socket$/.test(path)) {
            if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
                return jsonResponse(
                    {
                        error: "upgrade_required",
                        message: "Expected WebSocket",
                    },
                    426,
                );
            }
            const token = url.searchParams.get("token");
            const pair = new WebSocketPair();
            const client = pair[0];
            const server = pair[1];
            this.ctx.acceptWebSocket(server);

            const auth = await this.session.verifyToken(token);
            if (!auth.ok) {
                const refusal: ServerMessage = {
                    type: "refused",
                    code: auth.code,
                    message:
                        auth.code === "session_not_found"
                            ? "Session not found"
                            : "Invalid session token",
                };
                server.send(JSON.stringify(refusal));
                server.close(CLOSE_CODES[auth.code], auth.code);
                return new Response(null, { status: 101, webSocket: client });
            }

            const connId = crypto.randomUUID();
            const conn = this.wrapWebSocket(server, connId);
            const attachment: SocketAttachment = {
                connId,
                clientId: null,
                joined: false,
            };
            server.serializeAttachment(attachment);
            this.wsMap.set(server, { connId, conn, lastClientId: null });
            this.session.attachConnection(conn);
            await this.syncAlarm();

            return new Response(null, { status: 101, webSocket: client });
        }

        // Snapshots: GET or PUT /sessions/:sessionId/snapshots/:seq
        const snapMatch = /^\/sessions\/[^/]+\/snapshots\/(\d+)$/.exec(path);
        if (
            snapMatch &&
            (request.method === "GET" || request.method === "PUT")
        ) {
            const seq = Number(snapMatch[1]!);
            const token = url.searchParams.get("token");
            const auth = await this.session.verifyToken(token);
            if (!auth.ok) {
                return jsonResponse(
                    { error: auth.code },
                    auth.code === "session_not_found" ? 404 : 401,
                );
            }

            if (request.method === "GET") {
                const snap = this.session.getSnapshot(seq);
                if (!snap) {
                    return jsonResponse({ error: "snapshot_not_found" }, 404);
                }
                const body = new Uint8Array(snap.bytes.byteLength);
                body.set(snap.bytes);
                return new Response(body, {
                    status: 200,
                    headers: {
                        "Content-Type": "application/octet-stream",
                        "X-OpenMarch-Checksum": snap.meta.checksum,
                        "X-OpenMarch-Byte-Hash": snap.meta.byteHash,
                    },
                });
            }

            const clientId = url.searchParams.get("clientId");
            if (!clientId) {
                return jsonResponse(
                    { error: "malformed", message: "Missing clientId" },
                    400,
                );
            }
            const bytes = new Uint8Array(await request.arrayBuffer());
            try {
                const stored = await this.session.putSnapshot(
                    seq,
                    clientId,
                    bytes,
                );
                await this.syncAlarm();
                return jsonResponse(stored, 200);
            } catch (err) {
                return jsonResponse(
                    {
                        error: "bad_request",
                        message:
                            err instanceof Error ? err.message : String(err),
                    },
                    400,
                );
            }
        }

        // Replace uploads: PUT /sessions/:sessionId/uploads/:clientId/:clientSeq
        const uploadMatch = /^\/sessions\/[^/]+\/uploads\/([^/]+)\/(\d+)$/.exec(
            path,
        );
        if (uploadMatch && request.method === "PUT") {
            const clientId = decodeURIComponent(uploadMatch[1]!);
            const clientSeq = Number(uploadMatch[2]!);
            const token = url.searchParams.get("token");
            const auth = await this.session.verifyToken(token);
            if (!auth.ok) {
                return jsonResponse(
                    { error: auth.code },
                    auth.code === "session_not_found" ? 404 : 401,
                );
            }
            const bytes = new Uint8Array(await request.arrayBuffer());
            try {
                const stored = await this.session.putUpload(
                    clientId,
                    clientSeq,
                    bytes,
                );
                await this.syncAlarm();
                return jsonResponse(stored, 200);
            } catch (err) {
                return jsonResponse(
                    {
                        error: "bad_request",
                        message:
                            err instanceof Error ? err.message : String(err),
                    },
                    400,
                );
            }
        }

        return jsonResponse({ error: "not_found" }, 404);
    }

    async webSocketMessage(
        ws: CfWebSocket,
        message: string | ArrayBuffer,
    ): Promise<void> {
        const entry = this.getOrRehydrateSocket(ws);
        const text =
            typeof message === "string"
                ? message
                : TEXT_DECODER.decode(new Uint8Array(message));
        this.session.handleRawMessage(entry.conn, text);

        const joinedClientId = this.session.getClientIdForConnection(
            entry.connId,
        );
        if (joinedClientId !== entry.lastClientId) {
            entry.lastClientId = joinedClientId;
            ws.serializeAttachment({
                connId: entry.connId,
                clientId: joinedClientId,
                joined: joinedClientId !== null,
            } satisfies SocketAttachment);
        }

        await this.syncAlarm();
    }

    async webSocketClose(
        ws: CfWebSocket,
        _code: number,
        _reason: string,
        _wasClean: boolean,
    ): Promise<void> {
        const entry = this.wsMap.get(ws);
        const attachment =
            ws.deserializeAttachment() as SocketAttachment | null;
        const connId = entry?.connId ?? attachment?.connId;
        if (connId) {
            this.session.handleDisconnect(connId);
        }
        this.wsMap.delete(ws);
        await this.syncAlarm();
    }

    async webSocketError(ws: CfWebSocket, _error: unknown): Promise<void> {
        const entry = this.wsMap.get(ws);
        const attachment =
            ws.deserializeAttachment() as SocketAttachment | null;
        const connId = entry?.connId ?? attachment?.connId;
        if (connId) {
            this.session.handleDisconnect(connId);
        }
        this.wsMap.delete(ws);
        await this.syncAlarm();
    }

    async alarm(): Promise<void> {
        this.session.tick();
        await this.syncAlarm();
    }

    private getOrRehydrateSocket(ws: CfWebSocket): {
        connId: string;
        conn: SessionConnection;
        lastClientId: string | null;
    } {
        const existing = this.wsMap.get(ws);
        if (existing) return existing;
        const attachment =
            ws.deserializeAttachment() as SocketAttachment | null;
        const connId = attachment?.connId ?? crypto.randomUUID();
        const conn = this.wrapWebSocket(ws, connId);
        const entry = {
            connId,
            conn,
            lastClientId: attachment?.clientId ?? null,
        };
        this.wsMap.set(ws, entry);
        if (attachment?.joined && attachment.clientId) {
            this.session.reattachJoinedConnection(conn, attachment.clientId);
        } else {
            this.session.attachConnection(conn);
        }
        return entry;
    }

    private wrapWebSocket(ws: CfWebSocket, connId: string): SessionConnection {
        return {
            id: connId,
            send(message: ServerMessage) {
                try {
                    ws.send(JSON.stringify(message));
                } catch {
                    // Socket closed concurrently
                }
            },
            sendRaw(text: string) {
                try {
                    ws.send(text);
                } catch {
                    // Socket closed concurrently
                }
            },
            close(code = 1000, reason = "") {
                try {
                    ws.close(code, reason);
                } catch {
                    // Already closed
                }
            },
        };
    }

    private async syncAlarm(): Promise<void> {
        const next = this.session.nextAlarmAt();
        const existing = await this.ctx.storage.getAlarm();
        if (next === null) {
            if (existing !== null) {
                await this.ctx.storage.deleteAlarm();
            }
            return;
        }
        const target = Math.max(Date.now() + 50, next);
        if (existing === null || Math.abs(existing - target) > 250) {
            await this.ctx.storage.setAlarm(target);
        }
    }
}
