import {
    CLOSE_CODES,
    CREATE_HEADERS,
    type ClientMessage,
    type CreateSessionResponse,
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
import { InMemorySessionStore, type SessionStore } from "./store";

export type CreateSessionHeadersInput =
    | {
          [CREATE_HEADERS.appVersion]: string;
          [CREATE_HEADERS.fileVersion]: string;
          [CREATE_HEADERS.showName]: string;
          [CREATE_HEADERS.checksum]: string;
      }
    | {
          appVersion: string;
          fileVersion: string;
          showName: string;
          checksum: string;
      };

export interface InMemoryRefereeOptions {
    clock?: ClockFn;
    random?: RandomBytesFn;
    /** Origin used to construct `joinUrl` (defaults to `http://127.0.0.1:8787`) */
    origin?: string;
    maxMembers?: number;
    onLog?: (event: SessionLogEvent) => void;
}

export interface InMemoryConnection {
    /** Sends a client message object (JSON-encoded) or raw text frame (e.g. `"ping"`). */
    send(msg: ClientMessage | string | Record<string, unknown>): void;
    /** Closes the connection from the client side. */
    close(code?: number, reason?: string): void;
    /** Resolves once initial session/token authentication completes. */
    readonly ready: Promise<void>;
    readonly closed: boolean;
}

export interface InMemoryReferee {
    createSession(
        bytes: Uint8Array,
        headers: CreateSessionHeadersInput,
        originOverride?: string,
    ): Promise<CreateSessionResponse>;

    connect(
        sessionId: string,
        token: string,
        onMessage: (msg: ServerMessage | string) => void,
        onClose?: (code: number, reason: string) => void,
    ): InMemoryConnection;

    getSnapshot(
        sessionId: string,
        token: string,
        seq: number,
    ): Promise<Uint8Array>;

    putSnapshot(
        sessionId: string,
        token: string,
        seq: number,
        clientId: string,
        bytes: Uint8Array,
    ): Promise<void>;

    putUpload(
        sessionId: string,
        token: string,
        clientId: string,
        clientSeq: number,
        bytes: Uint8Array,
    ): Promise<void>;

    /** Runs due time-based tasks for one session (or all sessions if omitted). */
    tick(sessionId?: string): void;

    /** Returns the next scheduled alarm timestamp for a session, or `null`. */
    nextAlarmAt(sessionId: string): number | null;

    getSession(sessionId: string): Session | undefined;
    getStore(sessionId: string): SessionStore | undefined;

    /**
     * Mounts an existing `SessionStore` into this referee (useful for simulating a restart
     * against persisted storage).
     */
    mountStore(store: SessionStore): Session;
}

export class RefereeHttpError extends Error {
    readonly status: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "RefereeHttpError";
        this.status = status;
        this.code = code;
    }
}

function normalizeCreateHeaders(headers: CreateSessionHeadersInput): {
    appVersion: string;
    fileVersion: string;
    showName: string;
    checksum: string;
} {
    if ("appVersion" in headers) {
        return {
            appVersion: headers.appVersion,
            fileVersion: headers.fileVersion,
            showName: headers.showName,
            checksum: headers.checksum,
        };
    }
    let decodedShowName = headers[CREATE_HEADERS.showName];
    try {
        decodedShowName = decodeURIComponent(decodedShowName);
    } catch {
        // Keep raw string if not URI-encoded
    }
    return {
        appVersion: headers[CREATE_HEADERS.appVersion],
        fileVersion: headers[CREATE_HEADERS.fileVersion],
        showName: decodedShowName,
        checksum: headers[CREATE_HEADERS.checksum],
    };
}

/**
 * Creates an in-memory collaboration referee that tests and the desktop convergence harness
 * can drive directly without sockets (ADR 0026).
 */
export function createInMemoryReferee(
    options: InMemoryRefereeOptions = {},
): InMemoryReferee {
    const clock: ClockFn = options.clock ?? (() => Date.now());
    const random: RandomBytesFn = options.random ?? defaultRandomBytes;
    const defaultOrigin = options.origin ?? "http://127.0.0.1:8787";

    const sessions = new Map<string, Session>();
    let nextConnCounter = 1;

    function makeSession(store: SessionStore): Session {
        return new Session({
            store,
            clock,
            random,
            maxMembers: options.maxMembers,
            onLog: options.onLog,
        });
    }

    async function requireAuthorizedSession(
        sessionId: string,
        token: string,
    ): Promise<Session> {
        const session = sessions.get(sessionId);
        if (!session) {
            throw new RefereeHttpError(
                404,
                "session_not_found",
                `Session ${sessionId} not found`,
            );
        }
        const check = await session.verifyToken(token);
        if (!check.ok) {
            throw new RefereeHttpError(
                check.code === "session_not_found" ? 404 : 401,
                check.code,
                check.code === "session_not_found"
                    ? `Session ${sessionId} not found`
                    : "Invalid session token",
            );
        }
        return session;
    }

    return {
        async createSession(
            bytes: Uint8Array,
            headers: CreateSessionHeadersInput,
            originOverride?: string,
        ): Promise<CreateSessionResponse> {
            const parsed = normalizeCreateHeaders(headers);
            if (!parsed.appVersion || !parsed.fileVersion || !parsed.checksum) {
                throw new RefereeHttpError(
                    400,
                    "malformed",
                    "Missing required session creation headers",
                );
            }
            let sessionId = generateSessionId(random);
            while (sessions.has(sessionId)) {
                sessionId = generateSessionId(random);
            }
            const token = generateToken(random);
            const store = new InMemorySessionStore();
            const session = makeSession(store);
            await session.initialize({
                sessionId,
                token,
                appVersion: parsed.appVersion,
                fileVersion: parsed.fileVersion,
                showName: parsed.showName,
                checksum: parsed.checksum,
                bytes,
            });
            sessions.set(sessionId, session);
            const origin = originOverride ?? defaultOrigin;
            return {
                sessionId,
                token,
                joinUrl: `${origin}/s/${sessionId}#${token}`,
            };
        },

        connect(
            sessionId: string,
            token: string,
            onMessage: (msg: ServerMessage | string) => void,
            onClose?: (code: number, reason: string) => void,
        ): InMemoryConnection {
            const connId = `mem-${nextConnCounter++}`;
            let isClosed = false;
            let authedSession: Session | null = null;
            const preAuthQueue: string[] = [];

            const deliverClose = (code: number, reason: string) => {
                if (isClosed) return;
                isClosed = true;
                preAuthQueue.length = 0;
                onClose?.(code, reason);
            };

            const sessionConn: SessionConnection = {
                id: connId,
                send(message: ServerMessage) {
                    if (isClosed) return;
                    onMessage(structuredClone(message));
                },
                sendRaw(text: string) {
                    if (isClosed) return;
                    onMessage(text);
                },
                close(code = 1000, reason = "") {
                    deliverClose(code, reason);
                },
            };

            const ready = (async () => {
                const session = sessions.get(sessionId);
                if (!session) {
                    if (!isClosed) {
                        onMessage({
                            type: "refused",
                            code: "session_not_found",
                            message: `Session ${sessionId} not found`,
                        });
                        deliverClose(
                            CLOSE_CODES.session_not_found,
                            "session_not_found",
                        );
                    }
                    return;
                }
                const auth = await session.verifyToken(token);
                if (!auth.ok) {
                    if (!isClosed) {
                        onMessage({
                            type: "refused",
                            code: auth.code,
                            message:
                                auth.code === "session_not_found"
                                    ? `Session ${sessionId} not found`
                                    : "Invalid session token",
                        });
                        deliverClose(CLOSE_CODES[auth.code], auth.code);
                    }
                    return;
                }
                if (isClosed) return;
                authedSession = session;
                session.attachConnection(sessionConn);
                while (preAuthQueue.length > 0 && !isClosed) {
                    const nextRaw = preAuthQueue.shift()!;
                    session.handleRawMessage(sessionConn, nextRaw);
                }
            })();

            return {
                send(msg: ClientMessage | string | Record<string, unknown>) {
                    if (isClosed) return;
                    const raw =
                        typeof msg === "string" ? msg : JSON.stringify(msg);
                    if (authedSession) {
                        authedSession.handleRawMessage(sessionConn, raw);
                    } else {
                        preAuthQueue.push(raw);
                    }
                },
                close(code = 1000, reason = "") {
                    if (isClosed) return;
                    const session = authedSession;
                    deliverClose(code, reason);
                    session?.handleDisconnect(connId);
                },
                ready,
                get closed() {
                    return isClosed;
                },
            };
        },

        async getSnapshot(
            sessionId: string,
            token: string,
            seq: number,
        ): Promise<Uint8Array> {
            const session = await requireAuthorizedSession(sessionId, token);
            const snap = session.getSnapshot(seq);
            if (!snap) {
                throw new RefereeHttpError(
                    404,
                    "snapshot_not_found",
                    `Snapshot ${seq} not found`,
                );
            }
            return snap.bytes;
        },

        async putSnapshot(
            sessionId: string,
            token: string,
            seq: number,
            clientId: string,
            bytes: Uint8Array,
        ): Promise<void> {
            const session = await requireAuthorizedSession(sessionId, token);
            if (!clientId) {
                throw new RefereeHttpError(
                    400,
                    "malformed",
                    "Missing clientId",
                );
            }
            await session.putSnapshot(seq, clientId, bytes);
        },

        async putUpload(
            sessionId: string,
            token: string,
            clientId: string,
            clientSeq: number,
            bytes: Uint8Array,
        ): Promise<void> {
            const session = await requireAuthorizedSession(sessionId, token);
            await session.putUpload(clientId, clientSeq, bytes);
        },

        tick(sessionId?: string): void {
            if (sessionId !== undefined) {
                sessions.get(sessionId)?.tick();
                return;
            }
            for (const session of sessions.values()) {
                session.tick();
            }
        },

        nextAlarmAt(sessionId: string): number | null {
            return sessions.get(sessionId)?.nextAlarmAt() ?? null;
        },

        getSession(sessionId: string): Session | undefined {
            return sessions.get(sessionId);
        },

        getStore(sessionId: string): SessionStore | undefined {
            return sessions.get(sessionId)?.store;
        },

        mountStore(store: SessionStore): Session {
            const meta = store.getMeta();
            if (!meta) {
                throw new Error("Cannot mount uninitialized SessionStore");
            }
            const session = makeSession(store);
            sessions.set(meta.sessionId, session);
            return session;
        },
    };
}
