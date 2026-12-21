import { CREATE_HEADERS } from "../../src/protocol";
import { generateSessionId, generateToken } from "../../src/referee";
import { SessionDurableObject } from "./session-do";

export { SessionDurableObject };

export interface Env {
    SESSION: DurableObjectNamespace<SessionDurableObject>;
}

function withCors(request: Request, response: Response): Response {
    // WebSocket upgrade responses (101) cannot have their headers cloned into a new Response
    if (response.status === 101) return response;
    const headers = new Headers(response.headers);
    const origin = request.headers.get("Origin");
    headers.set("Access-Control-Allow-Origin", origin ?? "*");
    headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
    headers.set(
        "Access-Control-Allow-Headers",
        [
            "Content-Type",
            CREATE_HEADERS.appVersion,
            CREATE_HEADERS.fileVersion,
            CREATE_HEADERS.showName,
            CREATE_HEADERS.checksum,
        ].join(", "),
    );
    headers.set(
        "Access-Control-Expose-Headers",
        "X-OpenMarch-Checksum, X-OpenMarch-Byte-Hash",
    );
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        if (request.method === "OPTIONS") {
            return withCors(request, new Response(null, { status: 204 }));
        }

        const url = new URL(request.url);
        const path = url.pathname;

        // POST /sessions — allocate sessionId + token and initialize one DO for it
        if (request.method === "POST" && path === "/sessions") {
            const body = await request.arrayBuffer();
            for (let attempt = 0; attempt < 3; attempt++) {
                const sessionId = generateSessionId();
                const token = generateToken();
                const id = env.SESSION.idFromName(sessionId);
                const stub = env.SESSION.get(id);

                const headers = new Headers();
                for (const key of Object.values(CREATE_HEADERS)) {
                    const val = request.headers.get(key);
                    if (val !== null) headers.set(key, val);
                }
                headers.set("x-openmarch-session-id", sessionId);
                headers.set("x-openmarch-session-token", token);

                const res = await stub.fetch("https://do/internal/create", {
                    method: "POST",
                    headers,
                    body: body.slice(0),
                });

                if (res.status === 409) continue;
                if (!res.ok) return withCors(request, res);

                return withCors(
                    request,
                    new Response(
                        JSON.stringify({
                            sessionId,
                            token,
                            joinUrl: `${url.origin}/s/${sessionId}#${token}`,
                        }),
                        {
                            status: 201,
                            headers: {
                                "Content-Type":
                                    "application/json; charset=utf-8",
                            },
                        },
                    ),
                );
            }
            return withCors(
                request,
                new Response(
                    JSON.stringify({ error: "session_id_collision" }),
                    {
                        status: 500,
                        headers: {
                            "Content-Type": "application/json; charset=utf-8",
                        },
                    },
                ),
            );
        }

        // Route /sessions/:sessionId/... to the Durable Object for :sessionId
        const sessionMatch = /^\/sessions\/([^/]+)(\/.*)?$/.exec(path);
        if (sessionMatch) {
            const sessionId = decodeURIComponent(sessionMatch[1]!);
            const stub = env.SESSION.get(env.SESSION.idFromName(sessionId));
            const res = await stub.fetch(request);
            return withCors(request, res);
        }

        // Route /s/:sessionId join helper page to the Durable Object for :sessionId
        const joinMatch = /^\/s\/([^/]+)$/.exec(path);
        if (request.method === "GET" && joinMatch) {
            const sessionId = decodeURIComponent(joinMatch[1]!);
            const stub = env.SESSION.get(env.SESSION.idFromName(sessionId));
            const res = await stub.fetch(request);
            return withCors(request, res);
        }

        return withCors(
            request,
            new Response(JSON.stringify({ error: "not_found" }), {
                status: 404,
                headers: { "Content-Type": "application/json; charset=utf-8" },
            }),
        );
    },
};
