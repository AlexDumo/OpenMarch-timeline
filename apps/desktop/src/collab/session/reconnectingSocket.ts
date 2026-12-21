/**
 * One collaboration socket that comes back after it drops (ADR 0026 §2, §7 "Reconnecting"). No
 * DOM or Electron: the app hands it a factory for sockets that live in the main process
 * (`wsTransport.ts`), the tests hand it fakes.
 *
 * - Messages are JSON, one per frame. The referee's text `"pong"` and anything that isn't JSON
 *   are dropped.
 * - It reconnects with backoff (0.5 s doubling to 15 s, ±20 %), except after a close code of
 *   4001–4005 (the referee refused the join; ADR 0026 §4) or after `close()`: those are final.
 * - The referee sends `head` every 10 s, so a socket that hears nothing for `idleTimeoutMs` is
 *   taken as dead, closed and reconnected (a laptop that slept, a network that changed).
 * - Messages sent while it isn't open wait and go out, in order, once it is. After a reconnect the
 *   last `join` goes first by itself (a reconnect is a `join` with the same clientId), unless one
 *   is already waiting.
 */

/** Close codes after which the client never reconnects (ADR 0026 §4, `CLOSE_CODES`) */
export const FINAL_CLOSE_CODES: ReadonlySet<number> = new Set([
    4001, 4002, 4003, 4004, 4005,
]);

export const isFinalCloseCode = (code: number) => FINAL_CLOSE_CODES.has(code);

/** The close code reported when the socket is given up as silent */
export const IDLE_CLOSE_CODE = 4900;

export const BACKOFF_FIRST_MS = 500;
export const BACKOFF_MAX_MS = 15_000;
/** Three missed `head` messages */
export const IDLE_TIMEOUT_MS = 30_000;

/**
 * The wait before reconnect attempt `attempt` (0 for the first retry): doubling from
 * `BACKOFF_FIRST_MS` to `BACKOFF_MAX_MS`, then ±20 % so clients that dropped together don't
 * come back together. `random` is in [0, 1).
 */
export function backoffDelay(attempt: number, random: number): number {
    const base = Math.min(
        BACKOFF_MAX_MS,
        BACKOFF_FIRST_MS * 2 ** Math.max(0, attempt),
    );
    return Math.round(base * (0.8 + 0.4 * random));
}

export interface SocketHandlers {
    onOpen(): void;
    onMessage(text: string): void;
    onClose(code: number, reason: string): void;
}

/** A socket the factory opened; it reports through the handlers it was given */
export interface SocketLike {
    send(text: string): void;
    close(code?: number, reason?: string): void;
}

export type SocketFactory = (handlers: SocketHandlers) => SocketLike;

export interface SocketTimers {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

const realTimers: SocketTimers = {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type SocketState = "idle" | "connecting" | "open" | "waiting" | "closed";

export interface ReconnectingSocketOptions {
    timers?: SocketTimers;
    random?: () => number;
    idleTimeoutMs?: number;
    /** Resend the last `join` first after a reconnect. Default true */
    rejoin?: boolean;
    /**
     * Reconnect after a drop. Default true. False for the engine's sockets: the engine opens a
     * new one itself after every drop (its `connect`), so each socket closes for good
     */
    reconnect?: boolean;
}

const isJoin = (message: unknown) =>
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === "join";

export class ReconnectingSocket {
    private readonly timers: SocketTimers;
    private readonly random: () => number;
    private readonly idleTimeoutMs: number;
    private readonly rejoin: boolean;
    private readonly reconnect: boolean;

    private current: SocketLike | null = null;
    /** Bumped for each socket, so events from one given up on are ignored */
    private generation = 0;
    private stateNow: SocketState = "idle";
    private attempt = 0;
    private opened = false;
    private retryTimer: unknown = null;
    private idleTimer: unknown = null;
    private queue: string[] = [];
    private lastJoin: string | null = null;
    private finalCode: number | null = null;

    private readonly messageListeners = new Set<(message: unknown) => void>();
    private readonly closeListeners = new Set<
        (code: number, reason: string, final: boolean) => void
    >();
    private readonly openListeners = new Set<(reconnect: boolean) => void>();

    constructor(
        private readonly factory: SocketFactory,
        options: ReconnectingSocketOptions = {},
    ) {
        this.timers = options.timers ?? realTimers;
        this.random = options.random ?? Math.random;
        this.idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
        this.rejoin = options.rejoin ?? true;
        this.reconnect = options.reconnect ?? true;
    }

    get state(): SocketState {
        return this.stateNow;
    }

    /** The code that ended it for good, if one did */
    get endedWith(): number | null {
        return this.finalCode;
    }

    /** Opens the first socket. Calling it again does nothing */
    start(): void {
        if (this.stateNow !== "idle") return;
        this.connect();
    }

    send(message: unknown): void {
        if (this.stateNow === "closed") return;
        const text = JSON.stringify(message);
        if (isJoin(message)) this.lastJoin = text;
        if (this.stateNow === "open" && this.current) this.current.send(text);
        else this.queue.push(text);
    }

    /** Closes it for good: no reconnect */
    close(code = 1000, reason = "closed"): void {
        if (this.stateNow === "closed") return;
        this.clearTimers();
        const socket = this.current;
        this.current = null;
        this.generation++;
        this.finish(code, reason);
        try {
            socket?.close(code, reason);
        } catch {
            // Already gone
        }
    }

    onMessage(listener: (message: unknown) => void): () => void {
        this.messageListeners.add(listener);
        return () => this.messageListeners.delete(listener);
    }

    /** Every drop, `final` when no reconnect follows */
    onClose(
        listener: (code: number, reason: string, final: boolean) => void,
    ): () => void {
        this.closeListeners.add(listener);
        return () => this.closeListeners.delete(listener);
    }

    /** Each time a socket opens; `reconnect` after the first */
    onOpen(listener: (reconnect: boolean) => void): () => void {
        this.openListeners.add(listener);
        return () => this.openListeners.delete(listener);
    }

    private connect(): void {
        this.stateNow = "connecting";
        const generation = ++this.generation;
        const live = () => generation === this.generation;
        try {
            this.current = this.factory({
                onOpen: () => {
                    if (live()) this.handleOpen();
                },
                onMessage: (text) => {
                    if (live()) this.handleMessage(text);
                },
                onClose: (code, reason) => {
                    if (live()) this.handleClose(code, reason);
                },
            });
        } catch (error) {
            console.warn("Couldn't open the collaboration socket", error);
            this.handleClose(1006, "could not open");
        }
    }

    private handleOpen(): void {
        const reconnect = this.opened;
        this.opened = true;
        this.stateNow = "open";
        const waiting = this.queue;
        this.queue = [];
        const socket = this.current;
        if (!socket) return;
        if (
            reconnect &&
            this.rejoin &&
            this.lastJoin !== null &&
            !waiting.some((text) => isJoin(JSON.parse(text)))
        )
            socket.send(this.lastJoin);
        for (const text of waiting) socket.send(text);
        this.armIdle();
        for (const listener of [...this.openListeners]) listener(reconnect);
    }

    private handleMessage(text: string): void {
        // The referee is talking: the backoff starts over at the next drop
        this.attempt = 0;
        this.armIdle();
        if (text === "pong") return;
        let message: unknown;
        try {
            message = JSON.parse(text);
        } catch {
            console.warn("Dropped a collaboration message that isn't JSON");
            return;
        }
        for (const listener of [...this.messageListeners]) listener(message);
    }

    private handleClose(code: number, reason: string): void {
        this.current = null;
        this.generation++;
        this.clearTimers();
        if (isFinalCloseCode(code) || !this.reconnect) {
            this.finish(code, reason);
            return;
        }
        this.stateNow = "waiting";
        for (const listener of [...this.closeListeners])
            listener(code, reason, false);
        // A listener may have closed it for good
        if (this.stateNow !== "waiting") return;
        const delay = backoffDelay(this.attempt, this.random());
        this.attempt++;
        this.retryTimer = this.timers.setTimeout(() => {
            this.retryTimer = null;
            if (this.stateNow === "waiting") this.connect();
        }, delay);
    }

    private finish(code: number, reason: string): void {
        this.stateNow = "closed";
        this.finalCode = code;
        this.queue = [];
        for (const listener of [...this.closeListeners])
            listener(code, reason, true);
    }

    private armIdle(): void {
        if (this.idleTimer !== null) this.timers.clearTimeout(this.idleTimer);
        this.idleTimer = this.timers.setTimeout(() => {
            this.idleTimer = null;
            if (this.stateNow !== "open") return;
            const socket = this.current;
            // Given up on: what it says from now on is ignored
            this.handleClose(IDLE_CLOSE_CODE, "no message from the server");
            try {
                socket?.close(IDLE_CLOSE_CODE, "idle");
            } catch {
                // Already gone
            }
        }, this.idleTimeoutMs);
    }

    private clearTimers(): void {
        if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer);
        if (this.idleTimer !== null) this.timers.clearTimeout(this.idleTimer);
        this.retryTimer = null;
        this.idleTimer = null;
    }
}
