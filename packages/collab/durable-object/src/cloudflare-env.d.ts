declare module "cloudflare:workers" {
    export class DurableObject<Env = unknown> {
        protected readonly ctx: DurableObjectState;
        protected readonly env: Env;
        constructor(ctx: DurableObjectState, env: Env);
    }
}

interface CfWebSocket extends WebSocket {
    serializeAttachment(value: unknown): void;
    deserializeAttachment(): unknown;
}

declare class WebSocketPair {
    0: CfWebSocket;
    1: CfWebSocket;
    constructor();
}

declare class WebSocketRequestResponsePair {
    readonly request: string;
    readonly response: string;
    constructor(request: string, response: string);
}

interface DurableObjectSqlCursor {
    toArray(): Record<string, unknown>[];
}

interface DurableObjectSqlStorage {
    exec(query: string, ...bindings: unknown[]): DurableObjectSqlCursor;
}

interface DurableObjectStorage {
    readonly sql: DurableObjectSqlStorage;
    transactionSync<T>(closure: () => T): T;
    getAlarm(): Promise<number | null>;
    setAlarm(scheduledTime: number | Date): Promise<void>;
    deleteAlarm(): Promise<void>;
}

interface DurableObjectState {
    readonly storage: DurableObjectStorage;
    blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
    acceptWebSocket(ws: CfWebSocket, tags?: string[]): void;
    getWebSockets(tag?: string): CfWebSocket[];
    setWebSocketAutoResponse(pair?: WebSocketRequestResponsePair): void;
}

interface DurableObjectId {
    toString(): string;
}

interface DurableObjectStub {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

interface DurableObjectNamespace<_T = unknown> {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): DurableObjectStub;
}

interface ResponseInit {
    webSocket?: CfWebSocket | null;
}

declare namespace Cloudflare {
    interface Env {
        SESSION: DurableObjectNamespace;
    }
}
