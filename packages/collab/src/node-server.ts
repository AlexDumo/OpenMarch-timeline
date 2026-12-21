import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import {
    CLOSE_CODES,
    CREATE_HEADERS,
    MAX_MESSAGE_BYTES,
    type ServerMessage,
} from "./protocol";
import {
    Session,
    defaultRandomBytes,
    generateSessionId,
    generateToken,
    type ClockFn,
    type RandomBytesFn,
    type SessionConnection,
    type SessionLogEvent,
} from "./referee";
import { InMemorySessionStore } from "./store";

export interface CollabNodeServerOptions {
    host?: string;
    port?: number;
    clock?: ClockFn;
    random?: RandomBytesFn;
    maxMembers?: number;
    /** Defaults to writing one line per session event to `process.stdout`. */
    log?: (line: string) => void;
}

export interface RunningCollabServer {
    readonly server: http.Server;
    readonly wss: WebSocketServer;
    readonly host: string;
    readonly port: number;
    readonly origin: string;
    close(): Promise<void>;
}

const MAX_HTTP_BODY_BYTES = 128 * 1024 * 1024; // 128 MiB cap for show uploads

function formatLogLine(ev: SessionLogEvent): string {
    const ts = new Date(ev.at).toISOString();
    const detailStr = ev.detail ? ` ${JSON.stringify(ev.detail)}` : "";
    return `${ts} [${ev.sessionId}] ${ev.event}${detailStr}`;
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function isLocalhostOrigin(origin: string): boolean {
    try {
        const u = new URL(origin);
        return (
            u.hostname === "localhost" ||
            u.hostname === "127.0.0.1" ||
            u.hostname === "[::1]"
        );
    } catch {
        return origin === "null" || origin.startsWith("file://");
    }
}

function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin;
    if (origin && isLocalhostOrigin(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    } else {
        res.setHeader("Access-Control-Allow-Origin", "*");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
    res.setHeader(
        "Access-Control-Allow-Headers",
        [
            "Content-Type",
            CREATE_HEADERS.appVersion,
            CREATE_HEADERS.fileVersion,
            CREATE_HEADERS.showName,
            CREATE_HEADERS.checksum,
        ].join(", "),
    );
    res.setHeader(
        "Access-Control-Expose-Headers",
        "X-OpenMarch-Checksum, X-OpenMarch-Byte-Hash",
    );
}

async function readBodyBytes(req: IncomingMessage): Promise<Uint8Array> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > MAX_HTTP_BODY_BYTES) {
            throw new Error("Body exceeds maximum allowed size");
        }
        chunks.push(buf);
    }
    const merged = Buffer.concat(chunks, total);
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload);
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(body);
}

function getHeaderString(
    req: IncomingMessage,
    name: string,
): string | undefined {
    const val = req.headers[name.toLowerCase()];
    if (typeof val === "string") return val;
    if (Array.isArray(val)) return val[0];
    return undefined;
}

/**
 * Starts a local HTTP + WebSocket collaboration referee server on 127.0.0.1 (ADR 0026 §2).
 */
export async function startCollabServer(
    options: CollabNodeServerOptions = {},
): Promise<RunningCollabServer> {
    const host = options.host ?? "127.0.0.1";
    const requestedPort = options.port ?? 8787;
    const clock: ClockFn = options.clock ?? (() => Date.now());
    const random: RandomBytesFn = options.random ?? defaultRandomBytes;
    const logLine =
        options.log ?? ((line: string) => process.stdout.write(`${line}\n`));

    const sessions = new Map<string, Session>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    let nextConnId = 1;

    function scheduleSessionTimer(sessionId: string): void {
        const existing = timers.get(sessionId);
        if (existing) {
            clearTimeout(existing);
            timers.delete(sessionId);
        }
        const session = sessions.get(sessionId);
        if (!session) return;
        const nextAt = session.nextAlarmAt();
        if (nextAt === null) return;
        const delay = Math.max(10, nextAt - clock());
        const timer = setTimeout(() => {
            timers.delete(sessionId);
            const current = sessions.get(sessionId);
            if (!current) return;
            current.tick();
            scheduleSessionTimer(sessionId);
        }, delay);
        timer.unref?.();
        timers.set(sessionId, timer);
    }

    const wss = new WebSocketServer({
        noServer: true,
        // Allow slightly over MAX_MESSAGE_BYTES so we can return a protocol `too_large` message
        maxPayload: MAX_MESSAGE_BYTES * 2,
    });

    const server = http.createServer(async (req, res) => {
        applyCorsHeaders(req, res);

        if (req.method === "OPTIONS") {
            res.statusCode = 204;
            res.end();
            return;
        }

        const url = new URL(
            req.url ?? "/",
            `http://${req.headers.host ?? `${host}:${requestedPort}`}`,
        );
        const path = url.pathname;

        try {
            // POST /sessions — create a collaborative session (ADR 0026 §3)
            if (req.method === "POST" && path === "/sessions") {
                const appVersion = getHeaderString(
                    req,
                    CREATE_HEADERS.appVersion,
                );
                const fileVersion = getHeaderString(
                    req,
                    CREATE_HEADERS.fileVersion,
                );
                const rawShowName =
                    getHeaderString(req, CREATE_HEADERS.showName) ?? "";
                const checksum = getHeaderString(req, CREATE_HEADERS.checksum);

                if (!appVersion || !fileVersion || !checksum) {
                    sendJson(res, 400, {
                        error: "malformed",
                        message:
                            "Missing required headers: x-openmarch-app-version, x-openmarch-file-version, x-openmarch-checksum",
                    });
                    return;
                }

                let showName = rawShowName;
                try {
                    showName = decodeURIComponent(rawShowName);
                } catch {
                    // Keep raw string if not URI-encoded
                }

                const bytes = await readBodyBytes(req);
                let sessionId = generateSessionId(random);
                while (sessions.has(sessionId)) {
                    sessionId = generateSessionId(random);
                }
                const token = generateToken(random);

                const store = new InMemorySessionStore();
                const session = new Session({
                    store,
                    clock,
                    random,
                    maxMembers: options.maxMembers,
                    onLog: (ev) => logLine(formatLogLine(ev)),
                });
                await session.initialize({
                    sessionId,
                    token,
                    appVersion,
                    fileVersion,
                    showName,
                    checksum,
                    bytes,
                });
                sessions.set(sessionId, session);
                scheduleSessionTimer(sessionId);

                const origin = `http://${req.headers.host ?? `${host}:${(server.address() as AddressInfo | null)?.port ?? requestedPort}`}`;
                sendJson(res, 201, {
                    sessionId,
                    token,
                    joinUrl: `${origin}/s/${sessionId}#${token}`,
                });
                return;
            }

            // GET /s/:sessionId — human/app join helper page
            const joinMatch = /^\/s\/([^/]+)$/.exec(path);
            if (req.method === "GET" && joinMatch) {
                const sessionId = decodeURIComponent(joinMatch[1]!);
                const session = sessions.get(sessionId);
                const meta = session?.getMeta() ?? null;
                const accept = req.headers.accept ?? "";
                if (accept.includes("application/json")) {
                    sendJson(res, meta ? 200 : 404, {
                        sessionId,
                        exists: meta !== null,
                        showName: meta?.showName,
                        appVersion: meta?.appVersion,
                        fileVersion: meta?.fileVersion,
                        message: meta
                            ? "Copy this full join URL (including the #token fragment) and paste it into OpenMarch → Join Collaborative Session."
                            : "This collaborative session was not found or has ended.",
                    });
                    return;
                }
                res.statusCode = meta ? 200 : 404;
                res.setHeader("Content-Type", "text/html; charset=utf-8");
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
                res.end(
                    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`,
                );
                return;
            }

            // GET or PUT /sessions/:sessionId/snapshots/:seq
            const snapMatch = /^\/sessions\/([^/]+)\/snapshots\/(\d+)$/.exec(
                path,
            );
            if (snapMatch && (req.method === "GET" || req.method === "PUT")) {
                const sessionId = decodeURIComponent(snapMatch[1]!);
                const seq = Number(snapMatch[2]!);
                const token = url.searchParams.get("token");
                const session = sessions.get(sessionId);
                if (!session) {
                    sendJson(res, 404, { error: "session_not_found" });
                    return;
                }
                const auth = await session.verifyToken(token);
                if (!auth.ok) {
                    sendJson(
                        res,
                        auth.code === "session_not_found" ? 404 : 401,
                        {
                            error: auth.code,
                        },
                    );
                    return;
                }

                if (req.method === "GET") {
                    const snap = session.getSnapshot(seq);
                    if (!snap) {
                        sendJson(res, 404, { error: "snapshot_not_found" });
                        return;
                    }
                    res.statusCode = 200;
                    res.setHeader("Content-Type", "application/octet-stream");
                    res.setHeader("X-OpenMarch-Checksum", snap.meta.checksum);
                    res.setHeader("X-OpenMarch-Byte-Hash", snap.meta.byteHash);
                    res.end(Buffer.from(snap.bytes));
                    return;
                }

                const clientId = url.searchParams.get("clientId");
                if (!clientId) {
                    sendJson(res, 400, {
                        error: "malformed",
                        message: "Missing clientId query parameter",
                    });
                    return;
                }
                const bytes = await readBodyBytes(req);
                const stored = await session.putSnapshot(seq, clientId, bytes);
                scheduleSessionTimer(sessionId);
                sendJson(res, 200, stored);
                return;
            }

            // PUT /sessions/:sessionId/uploads/:clientId/:clientSeq
            const uploadMatch =
                /^\/sessions\/([^/]+)\/uploads\/([^/]+)\/(\d+)$/.exec(path);
            if (uploadMatch && req.method === "PUT") {
                const sessionId = decodeURIComponent(uploadMatch[1]!);
                const clientId = decodeURIComponent(uploadMatch[2]!);
                const clientSeq = Number(uploadMatch[3]!);
                const token = url.searchParams.get("token");
                const session = sessions.get(sessionId);
                if (!session) {
                    sendJson(res, 404, { error: "session_not_found" });
                    return;
                }
                const auth = await session.verifyToken(token);
                if (!auth.ok) {
                    sendJson(
                        res,
                        auth.code === "session_not_found" ? 404 : 401,
                        {
                            error: auth.code,
                        },
                    );
                    return;
                }
                const bytes = await readBodyBytes(req);
                const stored = await session.putUpload(
                    clientId,
                    clientSeq,
                    bytes,
                );
                scheduleSessionTimer(sessionId);
                sendJson(res, 200, stored);
                return;
            }

            sendJson(res, 404, { error: "not_found" });
        } catch (error) {
            sendJson(res, 400, {
                error: "bad_request",
                message: error instanceof Error ? error.message : String(error),
            });
        }
    });

    server.on("upgrade", (req, socket, head) => {
        const url = new URL(
            req.url ?? "/",
            `http://${req.headers.host ?? `${host}:${requestedPort}`}`,
        );
        const wsMatch = /^\/sessions\/([^/]+)\/socket$/.exec(url.pathname);
        if (!wsMatch) {
            socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
            socket.destroy();
            return;
        }

        const sessionId = decodeURIComponent(wsMatch[1]!);
        const token = url.searchParams.get("token");

        wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
            // Frames can arrive while the token is still being hashed (a client sends `join` as
            // soon as the socket opens): hold them until the connection is attached, then replay
            type Frame = { data: WebSocket.RawData; isBinary: boolean };
            const early: Frame[] = [];
            let deliver: ((frame: Frame) => void) | null = null;
            let closedEarly = false;
            ws.on("message", (data, isBinary) => {
                if (deliver) deliver({ data, isBinary });
                else early.push({ data, isBinary });
            });
            ws.on("close", () => {
                if (!deliver) closedEarly = true;
            });
            void (async () => {
                const session = sessions.get(sessionId);
                if (!session) {
                    ws.send(
                        JSON.stringify({
                            type: "refused",
                            code: "session_not_found",
                            message: `Session ${sessionId} not found`,
                        } satisfies ServerMessage),
                    );
                    ws.close(
                        CLOSE_CODES.session_not_found,
                        "session_not_found",
                    );
                    return;
                }

                const auth = await session.verifyToken(token);
                if (!auth.ok) {
                    ws.send(
                        JSON.stringify({
                            type: "refused",
                            code: auth.code,
                            message:
                                auth.code === "session_not_found"
                                    ? `Session ${sessionId} not found`
                                    : "Invalid session token",
                        } satisfies ServerMessage),
                    );
                    ws.close(CLOSE_CODES[auth.code], auth.code);
                    return;
                }

                const connId = `ws-${nextConnId++}`;
                const conn: SessionConnection = {
                    id: connId,
                    send(message: ServerMessage) {
                        if (ws.readyState === ws.OPEN) {
                            ws.send(JSON.stringify(message));
                        }
                    },
                    sendRaw(text: string) {
                        if (ws.readyState === ws.OPEN) {
                            ws.send(text);
                        }
                    },
                    close(code = 1000, reason = "") {
                        if (
                            ws.readyState === ws.OPEN ||
                            ws.readyState === ws.CONNECTING
                        ) {
                            ws.close(code, reason);
                        }
                    },
                };

                session.attachConnection(conn);
                scheduleSessionTimer(sessionId);

                if (closedEarly) {
                    session.handleDisconnect(connId);
                    scheduleSessionTimer(sessionId);
                    return;
                }
                deliver = ({ data, isBinary }) => {
                    if (isBinary) {
                        conn.send({
                            type: "error",
                            code: "malformed",
                            message:
                                "Binary WebSocket frames are not supported",
                        });
                        return;
                    }
                    const text =
                        typeof data === "string"
                            ? data
                            : Buffer.isBuffer(data)
                              ? data.toString("utf8")
                              : Array.isArray(data)
                                ? Buffer.concat(data).toString("utf8")
                                : Buffer.from(data).toString("utf8");
                    session.handleRawMessage(conn, text);
                    scheduleSessionTimer(sessionId);
                };
                for (const frame of early.splice(0)) deliver(frame);

                ws.on("close", () => {
                    session.handleDisconnect(connId);
                    scheduleSessionTimer(sessionId);
                });

                ws.on("error", () => {
                    session.handleDisconnect(connId);
                    scheduleSessionTimer(sessionId);
                });
            })();
        });
    });

    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(requestedPort, host, () => {
            server.off("error", reject);
            resolve();
        });
    });

    const address = server.address() as AddressInfo;
    const actualPort = address.port;
    const origin = `http://${host}:${actualPort}`;
    logLine(
        `${new Date(clock()).toISOString()} [-] server_listening ${JSON.stringify({ origin })}`,
    );

    return {
        server,
        wss,
        host,
        port: actualPort,
        origin,
        async close(): Promise<void> {
            for (const timer of timers.values()) {
                clearTimeout(timer);
            }
            timers.clear();
            for (const client of wss.clients) {
                client.close(1001, "server_shutdown");
            }
            await new Promise<void>((resolve) => wss.close(() => resolve()));
            server.closeAllConnections?.();
            await new Promise<void>((resolve, reject) =>
                server.close((err) => (err ? reject(err) : resolve())),
            );
        },
    };
}
