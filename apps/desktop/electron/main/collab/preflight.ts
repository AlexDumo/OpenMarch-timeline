import { PROTOCOL_VERSION, type ServerMessage } from "@openmarch/collab";
import { socketUrl, type JoinLink } from "../../../src/collab/session/joinLink";

/**
 * Before the app closes the person's show to join a session, it asks the referee whether it may:
 * one `join` on a short-lived socket (ADR 0026 §4). That checks the link's token and the
 * versions, and names the snapshot to download, before anything on this computer changes. The
 * engine then joins for real, with the same clientId, after the window reloads.
 *
 * The file version: a session is pinned to its show's `user_version`, which a joining app can't
 * know before it has the show. It first offers the newest it can open; if the referee refuses
 * with `version_mismatch` naming the same app version and a file version this app opens, it joins
 * again with that one. (ADR issue, noted in the builder's report.)
 */

export type PreflightResult =
    | {
          readonly kind: "welcome";
          readonly welcome: Extract<ServerMessage, { type: "welcome" }>;
          readonly fileVersion: string;
      }
    | {
          readonly kind: "refused";
          readonly code: string;
          readonly required?: { appVersion: string; fileVersion: string };
      }
    | { readonly kind: "network"; readonly message: string };

const PREFLIGHT_TIMEOUT_MS = 15_000;

interface PreflightArgs {
    readonly link: JoinLink;
    readonly clientId: string;
    readonly userName: string;
    /** A watch-only join says so here too, so the referee never lists it as an editor */
    readonly watchOnly?: boolean;
    readonly appVersion: string;
    /** The newest file version this app opens, and the oldest */
    readonly maxFileVersion: number;
    readonly minFileVersion: number;
}

export async function preflightJoin(
    args: PreflightArgs,
): Promise<PreflightResult> {
    const first = await joinOnce(args, String(args.maxFileVersion));
    if (
        first.kind === "refused" &&
        first.code === "version_mismatch" &&
        first.required?.appVersion === args.appVersion
    ) {
        const wanted = Number(first.required.fileVersion);
        if (
            Number.isInteger(wanted) &&
            wanted >= args.minFileVersion &&
            wanted <= args.maxFileVersion &&
            String(wanted) !== String(args.maxFileVersion)
        )
            return joinOnce(args, String(wanted));
    }
    return first;
}

function joinOnce(
    args: PreflightArgs,
    fileVersion: string,
): Promise<PreflightResult> {
    return new Promise((resolve) => {
        let done = false;
        let socket: WebSocket | undefined;
        const finish = (result: PreflightResult) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
                socket?.close(1000, "checked");
            } catch {
                // Already closed
            }
            resolve(result);
        };
        const timer = setTimeout(
            () =>
                finish({
                    kind: "network",
                    message: "The server didn't answer",
                }),
            PREFLIGHT_TIMEOUT_MS,
        );
        let opened: WebSocket;
        try {
            opened = new WebSocket(socketUrl(args.link));
        } catch (error) {
            finish({ kind: "network", message: String(error) });
            return;
        }
        socket = opened;
        opened.addEventListener("open", () =>
            opened.send(
                JSON.stringify({
                    type: "join",
                    v: PROTOCOL_VERSION,
                    clientId: args.clientId,
                    appVersion: args.appVersion,
                    fileVersion,
                    user: { name: args.userName },
                    // i18n-ignore: the protocol's join role, not a menu item
                    ...(args.watchOnly ? { role: "watch" } : {}),
                }),
            ),
        );
        opened.addEventListener("message", (event: MessageEvent) => {
            if (typeof event.data !== "string") return;
            let message: ServerMessage;
            try {
                message = JSON.parse(event.data) as ServerMessage;
            } catch {
                return;
            }
            if (message.type === "welcome")
                finish({ kind: "welcome", welcome: message, fileVersion });
            else if (message.type === "refused")
                finish({
                    kind: "refused",
                    code: message.code,
                    ...(message.required ? { required: message.required } : {}),
                });
        });
        opened.addEventListener("close", (event: CloseEvent) => {
            const refusal = REFUSAL_BY_CLOSE_CODE[event.code];
            finish(
                refusal
                    ? { kind: "refused", code: refusal }
                    : {
                          kind: "network",
                          message: `closed ${event.code} ${event.reason}`,
                      },
            );
        });
        opened.addEventListener("error", () => undefined);
    });
}

/** A refusal whose message got lost still has its close code (ADR 0026 §4) */
const REFUSAL_BY_CLOSE_CODE: Record<number, string> = {
    4001: "bad_token",
    4002: "version_mismatch",
    4003: "protocol_mismatch",
    4004: "session_not_found",
    4005: "session_full",
};
