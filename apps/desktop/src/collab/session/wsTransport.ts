import type { CollabTransport } from "../engine/contract";
import type { CollabSocketEvent } from "./ipc";
import {
    ReconnectingSocket,
    type ReconnectingSocketOptions,
    type SocketHandlers,
    type SocketLike,
} from "./reconnectingSocket";

/**
 * The app's `CollabTransport` (ADR 0026 §2): one WebSocket to the session's referee, opened by the
 * main process and relayed over IPC (`ipc.ts` says why), with the reconnect rules of
 * `ReconnectingSocket`, and the snapshot and upload requests over HTTP, also in main.
 *
 * Beyond the contract it has `onOpen` (a reconnect is a `join` with the same clientId: the socket
 * resends the engine's last `join` by itself, ADR 0026 §7) and `state`.
 */

/** The part of the preload's `collab` API the transport uses */
export interface CollabSocketIpc {
    socketOpen(): Promise<number>;
    socketSend(id: number, text: string): void;
    socketClose(id: number, code: number, reason: string): void;
    onSocketEvent(
        listener: (id: number, event: CollabSocketEvent) => void,
    ): () => void;
    getSnapshot(seq: number): Promise<Uint8Array>;
    putSnapshot(seq: number, bytes: Uint8Array): Promise<void>;
    putUpload(clientSeq: number, bytes: Uint8Array): Promise<void>;
}

export interface WsTransport extends CollabTransport {
    onOpen(listener: (reconnect: boolean) => void): () => void;
    readonly state: ReconnectingSocket["state"];
    /** Opens the socket; messages sent before it opens wait */
    start(): void;
}

/**
 * A socket factory over IPC: main opens the socket and says which id it has; events for that id
 * come back on one channel.
 */
export function ipcSocketFactory(ipc: CollabSocketIpc) {
    return (handlers: SocketHandlers): SocketLike => {
        let id: number | null = null;
        let closedEarly: { code: number; reason: string } | null = null;
        const waiting: string[] = [];
        const stop = ipc.onSocketEvent((eventId, event) => {
            if (eventId !== id) return;
            if (event.kind === "open") handlers.onOpen();
            else if (event.kind === "message") handlers.onMessage(event.text);
            else {
                stop();
                handlers.onClose(event.code, event.reason);
            }
        });
        ipc.socketOpen().then(
            (opened) => {
                id = opened;
                if (closedEarly) {
                    ipc.socketClose(
                        opened,
                        closedEarly.code,
                        closedEarly.reason,
                    );
                    return;
                }
                for (const text of waiting.splice(0))
                    ipc.socketSend(opened, text);
            },
            (error: unknown) => {
                stop();
                console.warn("Couldn't open the collaboration socket", error);
                handlers.onClose(1006, "could not open");
            },
        );
        return {
            send: (text) => {
                if (id === null) waiting.push(text);
                else ipc.socketSend(id, text);
            },
            close: (code = 1000, reason = "closed") => {
                if (id === null) closedEarly = { code, reason };
                else ipc.socketClose(id, code, reason);
            },
        };
    };
}

/**
 * One socket for the engine (`CollabEngineOptions.connect`): messages wait until it opens, and a
 * drop closes it for good. The engine reconnects by calling `connect` again (ADR 0026 §7), so
 * this transport never retries on its own. Opened at once.
 */
export function createEngineTransport(
    ipc: CollabSocketIpc,
    options: Omit<ReconnectingSocketOptions, "reconnect" | "rejoin"> = {},
): WsTransport {
    const transport = createWsTransport(ipc, {
        ...options,
        reconnect: false,
        rejoin: false,
    });
    transport.start();
    return transport;
}

export function createWsTransport(
    ipc: CollabSocketIpc,
    options: ReconnectingSocketOptions = {},
): WsTransport {
    const socket = new ReconnectingSocket(ipcSocketFactory(ipc), options);
    return {
        start: () => socket.start(),
        get state() {
            return socket.state;
        },
        send: (message) => socket.send(message),
        onMessage: (listener) => socket.onMessage(listener),
        onClose: (listener) =>
            socket.onClose((code, reason) => listener(code, reason)),
        onOpen: (listener) => socket.onOpen(listener),
        getSnapshot: (seq) => ipc.getSnapshot(seq),
        putSnapshot: (seq, bytes) => ipc.putSnapshot(seq, bytes),
        putUpload: (clientSeq, bytes) => ipc.putUpload(clientSeq, bytes),
        close: () => socket.close(1000, "left"),
    };
}
