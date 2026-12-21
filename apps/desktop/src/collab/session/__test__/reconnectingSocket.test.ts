import { describe, expect, it } from "vitest";
import {
    backoffDelay,
    BACKOFF_MAX_MS,
    IDLE_CLOSE_CODE,
    isFinalCloseCode,
    ReconnectingSocket,
    type SocketHandlers,
    type SocketTimers,
} from "../reconnectingSocket";
import {
    createEngineTransport,
    createWsTransport,
    type CollabSocketIpc,
} from "../wsTransport";
import type { CollabSocketEvent } from "../ipc";

/** Timers the test moves by hand */
function fakeTimers() {
    let now = 0;
    let nextId = 1;
    const pending = new Map<number, { at: number; run: () => void }>();
    const timers: SocketTimers = {
        setTimeout: (run, ms) => {
            const id = nextId++;
            pending.set(id, { at: now + ms, run });
            return id;
        },
        clearTimeout: (id) => {
            pending.delete(id as number);
        },
    };
    const advance = (ms: number) => {
        const until = now + ms;
        for (;;) {
            const due = [...pending.entries()]
                .filter(([, t]) => t.at <= until)
                .sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            pending.delete(due[0]);
            now = due[1].at;
            due[1].run();
        }
        now = until;
    };
    return { timers, advance, pendingCount: () => pending.size };
}

interface FakeSocket {
    handlers: SocketHandlers;
    sent: string[];
    closedWith: number | null;
}

function fakeFactory() {
    const sockets: FakeSocket[] = [];
    const factory = (handlers: SocketHandlers) => {
        const socket: FakeSocket = { handlers, sent: [], closedWith: null };
        sockets.push(socket);
        return {
            send: (text: string) => socket.sent.push(text),
            close: (code?: number) => {
                socket.closedWith = code ?? 1000;
            },
        };
    };
    return { factory, sockets };
}

function setup() {
    const { timers, advance, pendingCount } = fakeTimers();
    const { factory, sockets } = fakeFactory();
    const socket = new ReconnectingSocket(factory, {
        timers,
        random: () => 0.5,
        idleTimeoutMs: 30_000,
    });
    const closes: [number, boolean][] = [];
    socket.onClose((code, _reason, final) => closes.push([code, final]));
    const received: unknown[] = [];
    socket.onMessage((message) => received.push(message));
    return { socket, sockets, advance, closes, received, pendingCount };
}

describe("backoffDelay", () => {
    it("doubles from half a second and stops at the cap, with jitter", () => {
        expect(backoffDelay(0, 0.5)).toBe(500);
        expect(backoffDelay(1, 0.5)).toBe(1000);
        expect(backoffDelay(3, 0.5)).toBe(4000);
        expect(backoffDelay(20, 0.5)).toBe(BACKOFF_MAX_MS);
        expect(backoffDelay(0, 0)).toBe(400);
        expect(backoffDelay(0, 0.999)).toBeLessThanOrEqual(600);
    });
});

describe("isFinalCloseCode", () => {
    it("is final for the referee's refusals only", () => {
        for (const code of [4001, 4002, 4003, 4004, 4005])
            expect(isFinalCloseCode(code)).toBe(true);
        for (const code of [1000, 1001, 1006, 1011, 4000, 4006, 4900])
            expect(isFinalCloseCode(code)).toBe(false);
    });
});

describe("ReconnectingSocket", () => {
    it("queues messages until the socket opens, then sends them in order", () => {
        const { socket, sockets } = setup();
        socket.start();
        socket.send({ type: "join", v: 1 });
        socket.send({ type: "presence", v: 1 });
        expect(sockets[0].sent).toEqual([]);
        sockets[0].handlers.onOpen();
        expect(sockets[0].sent.map((t) => JSON.parse(t).type)).toEqual([
            "join",
            "presence",
        ]);
    });

    it("parses JSON messages and drops pong and garbage", () => {
        const { socket, sockets, received } = setup();
        socket.start();
        sockets[0].handlers.onOpen();
        sockets[0].handlers.onMessage('{"type":"head","head":3}');
        sockets[0].handlers.onMessage("pong");
        sockets[0].handlers.onMessage("{not json");
        expect(received).toEqual([{ type: "head", head: 3 }]);
    });

    it("reconnects after an ordinary drop with backoff and resends the join first", () => {
        const { socket, sockets, advance, closes } = setup();
        socket.start();
        socket.send({ type: "join", v: 1, clientId: "c1" });
        sockets[0].handlers.onOpen();
        sockets[0].handlers.onClose(1006, "gone");
        expect(closes).toEqual([[1006, false]]);
        expect(socket.state).toBe("waiting");
        // Sent while away: waits for the next socket
        socket.send({ type: "catchUp", v: 1, fromSeq: 4 });
        advance(499);
        expect(sockets).toHaveLength(1);
        advance(1);
        expect(sockets).toHaveLength(2);
        sockets[1].handlers.onOpen();
        expect(sockets[1].sent.map((t) => JSON.parse(t).type)).toEqual([
            "join",
            "catchUp",
        ]);
        // The second drop in a row waits twice as long
        sockets[1].handlers.onClose(1006, "gone");
        advance(999);
        expect(sockets).toHaveLength(2);
        advance(1);
        expect(sockets).toHaveLength(3);
    });

    it("starts the backoff over once the referee has said something", () => {
        const { socket, sockets, advance } = setup();
        socket.start();
        sockets[0].handlers.onClose(1006, "gone");
        advance(500);
        sockets[1].handlers.onClose(1006, "gone");
        advance(1000);
        sockets[2].handlers.onOpen();
        sockets[2].handlers.onMessage('{"type":"welcome"}');
        sockets[2].handlers.onClose(1006, "gone");
        advance(500);
        expect(sockets).toHaveLength(4);
    });

    it("never reconnects after a refusal's close code (4001–4005)", () => {
        for (const code of [4001, 4002, 4003, 4004, 4005]) {
            const { socket, sockets, advance, closes, pendingCount } = setup();
            socket.start();
            sockets[0].handlers.onOpen();
            sockets[0].handlers.onClose(code, "refused");
            advance(60_000);
            expect(sockets).toHaveLength(1);
            expect(socket.state).toBe("closed");
            expect(socket.endedWith).toBe(code);
            expect(closes).toEqual([[code, true]]);
            expect(pendingCount()).toBe(0);
            // Nothing more goes out
            socket.send({ type: "presence" });
            expect(sockets[0].sent).toEqual([]);
        }
    });

    it("with reconnect off, an ordinary drop is final (the engine reconnects)", () => {
        const { timers, advance } = fakeTimers();
        const { factory, sockets } = fakeFactory();
        const socket = new ReconnectingSocket(factory, {
            timers,
            reconnect: false,
        });
        const closes: [number, boolean][] = [];
        socket.onClose((code, _reason, final) => closes.push([code, final]));
        socket.start();
        socket.send({ type: "join", v: 1 });
        sockets[0].handlers.onOpen();
        expect(sockets[0].sent).toEqual(['{"type":"join","v":1}']);
        sockets[0].handlers.onClose(1006, "gone");
        advance(60_000);
        expect(sockets).toHaveLength(1);
        expect(socket.state).toBe("closed");
        expect(closes).toEqual([[1006, true]]);
    });

    it("never reconnects after close()", () => {
        const { socket, sockets, advance, closes } = setup();
        socket.start();
        sockets[0].handlers.onOpen();
        socket.close(1000, "left");
        expect(sockets[0].closedWith).toBe(1000);
        // The socket's own close event arrives later and is ignored
        sockets[0].handlers.onClose(1000, "left");
        advance(60_000);
        expect(sockets).toHaveLength(1);
        expect(closes).toEqual([[1000, true]]);
    });

    it("stops retrying when closed while waiting to reconnect", () => {
        const { socket, sockets, advance } = setup();
        socket.start();
        sockets[0].handlers.onClose(1006, "gone");
        socket.close();
        advance(60_000);
        expect(sockets).toHaveLength(1);
    });

    it("gives up on a silent socket and reconnects", () => {
        const { socket, sockets, advance, closes } = setup();
        socket.start();
        sockets[0].handlers.onOpen();
        advance(20_000);
        sockets[0].handlers.onMessage('{"type":"head","head":1}');
        advance(29_999);
        expect(closes).toEqual([]);
        advance(1);
        expect(closes).toEqual([[IDLE_CLOSE_CODE, false]]);
        expect(sockets[0].closedWith).toBe(IDLE_CLOSE_CODE);
        // What the dead socket says afterwards is ignored
        sockets[0].handlers.onClose(1006, "late");
        expect(closes).toHaveLength(1);
        advance(500);
        expect(sockets).toHaveLength(2);
    });
});

describe("createWsTransport", () => {
    function fakeIpc() {
        const listeners = new Set<(id: number, e: CollabSocketEvent) => void>();
        const sent: [number, string][] = [];
        const closed: [number, number][] = [];
        let nextId = 1;
        const ipc: CollabSocketIpc = {
            socketOpen: () => Promise.resolve(nextId++),
            socketSend: (id, text) => sent.push([id, text]),
            socketClose: (id, code) => closed.push([id, code]),
            onSocketEvent: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            getSnapshot: () => Promise.resolve(new Uint8Array([1])),
            putSnapshot: () => Promise.resolve(),
            putUpload: () => Promise.resolve(),
        };
        const emit = (id: number, event: CollabSocketEvent) =>
            [...listeners].forEach((l) => l(id, event));
        return { ipc, emit, sent, closed };
    }

    it("gives the engine one socket per connect, opened at once", async () => {
        const { ipc, emit, sent } = fakeIpc();
        const transport = createEngineTransport(ipc);
        const closes: number[] = [];
        transport.onClose((code) => closes.push(code));
        transport.send({ type: "join", v: 1 });
        await Promise.resolve();
        emit(1, { kind: "open" });
        expect(sent).toEqual([[1, '{"type":"join","v":1}']]);
        emit(1, { kind: "close", code: 1006, reason: "gone" });
        expect(closes).toEqual([1006]);
        expect(transport.state).toBe("closed");
    });

    it("relays the socket over IPC and reports a final close to the engine", async () => {
        const { ipc, emit, sent } = fakeIpc();
        const transport = createWsTransport(ipc);
        const messages: unknown[] = [];
        const closes: number[] = [];
        transport.onMessage((m) => messages.push(m));
        transport.onClose((code) => closes.push(code));
        transport.start();
        transport.send({ type: "join", v: 1 });
        await Promise.resolve();
        emit(1, { kind: "open" });
        expect(sent).toEqual([[1, '{"type":"join","v":1}']]);
        emit(1, { kind: "message", text: '{"type":"head","head":2}' });
        // Another socket's events aren't this one's
        emit(7, { kind: "message", text: '{"type":"head","head":9}' });
        expect(messages).toEqual([{ type: "head", head: 2 }]);
        emit(1, { kind: "close", code: 4004, reason: "session_not_found" });
        expect(closes).toEqual([4004]);
        expect(transport.state).toBe("closed");
        transport.close();
    });
});
