/**
 * What the Settings window and the editor read about the agents server from main: its status, the
 * URL route's token, and which agents are at work. Agents themselves can't reach any of this.
 * Plain types and names only: main and the renderer both import this file.
 */

/** Renderer to main (invoke): the server's status, with the socket's path and the token */
export const AGENTS_STATUS_CHANNEL = "agents:status";
/** Renderer to main (invoke): makes a new URL token; answers with it */
export const AGENTS_NEW_TOKEN_CHANNEL = "agents:newToken";
/** Main to every window: the status changed */
export const AGENTS_STATUS_CHANGED_CHANNEL = "agents:statusChanged";
/** Main to every window: an agent's call started or ended */
export const AGENTS_ACTIVITY_CHANNEL = "agents:activity";

export type RouteFailure =
    | "unsupported"
    | "path_too_long"
    | "folder"
    | "in_use"
    | "error"
    | "port_in_use"
    | "connection_file";

export type RouteState =
    | { readonly state: "off" }
    | { readonly state: "on" }
    | { readonly state: "unsupported" }
    | { readonly state: "failed"; readonly reason: RouteFailure };

export interface AgentsStatus {
    /** The Agents switch */
    readonly enabled: boolean;
    /** The owner-only socket the relay connects to (macOS and Linux) */
    readonly socket: RouteState;
    /** The opt-in URL route */
    readonly url: RouteState & { readonly port: number };
}

export interface AgentsStatusResponse extends AgentsStatus {
    /** The socket's path; null on Windows */
    readonly socketPath: string | null;
    /** The URL route's token, kept until New token; null before the URL route first ran */
    readonly token: string | null;
}

export interface AgentsActivityEvent {
    /** The agent's name, as its client reported it (cleaned); null when it sent none */
    readonly client: string | null;
    readonly tool: string;
    readonly phase: "start" | "end";
    /** Every agent with a call running now, after this event */
    readonly working: readonly (string | null)[];
}
