import {
    CLIENT_INFO_META_KEY,
    ProtocolError,
    ProtocolErrorCode,
    Server,
    type CallToolResult,
    type ListToolsResult,
    type McpServerFactory,
    type ServerContext,
} from "@modelcontextprotocol/server";
import { cleanAgentName } from "../../../src/agents/agentName";
import {
    isUnqueuedAgentTool,
    type AgentCallResult,
} from "../../../src/agents/protocol";
import { CallQueue, QueueRefusal } from "./callQueue";
import { BridgeRefusal, type RendererBridge } from "./rendererBridge";

/**
 * The MCP server the routes serve (ADR 0022 §1, §4, §6): tools only, through the SDK's low-level
 * request handlers. `tools/list` is the renderer's list; `tools/call` queues the call and hands it
 * to the renderer, which checks and runs it. Main only adds the refusals it alone can give:
 * `busy`, `cancelled` and `app_closed`, and `internal_error` for anything unexpected. No thrown
 * message reaches a client.
 */

/** The refusal codes main gives; the rest come from the renderer */
export type MainRefusalCode =
    | "busy"
    | "cancelled"
    | "app_closed"
    | "internal_error";

/** What a call is doing, for the app's "agent at work" indicator */
export interface AgentActivity {
    readonly client: string | null;
    readonly tool: string;
    readonly phase: "start" | "end";
}

export interface AgentServerDeps {
    readonly bridge: RendererBridge;
    readonly queue: CallQueue;
    readonly version: string;
    /** One plain sentence for each refusal main gives, in the app's language */
    readonly reason: (code: MainRefusalCode) => string;
    readonly onActivity?: (activity: AgentActivity) => void;
    /** How long `tools/list` waits for the editor window the first time, in ms */
    readonly listWaitMs?: number;
    /** For errors a client never sees; the default logs them */
    readonly onError?: (error: unknown) => void;
}

const SERVER_NAME = "openmarch";

/** The client's name: the one it reports, else (on the URL route) its `User-Agent`, cleaned */
function clientNameOf(
    server: Server,
    ctx: ServerContext,
    requestInfo: Request | undefined,
): string | null {
    // Deprecated, but backfilled per request on both eras
    const reported = server.getClientVersion();
    const envelope = ctx.mcpReq.envelope as
        | Record<string, { name?: unknown; title?: unknown } | undefined>
        | undefined;
    const fromEnvelope = envelope?.[CLIENT_INFO_META_KEY];
    return (
        cleanAgentName(reported?.title) ??
        cleanAgentName(reported?.name) ??
        cleanAgentName(fromEnvelope?.title) ??
        cleanAgentName(fromEnvelope?.name) ??
        cleanAgentName(requestInfo?.headers.get("user-agent"))
    );
}

/** A refusal main gives, as a tool result */
function refusalResult(
    code: MainRefusalCode,
    reason: string,
): AgentCallResult["result"] {
    return { ok: false, code, reason };
}

/**
 * The tool result for `result` (ADR 0022 §6): `structuredContent`, the same JSON as text, and a PNG
 * beside it when there is one; a refusal sets `isError`.
 */
export function toCallToolResult(
    result: AgentCallResult["result"],
    image?: AgentCallResult["image"],
): CallToolResult {
    return {
        structuredContent: result,
        content: [
            { type: "text", text: JSON.stringify(result) },
            ...(image
                ? [
                      {
                          type: "image" as const,
                          data: image.data,
                          mimeType: image.mimeType,
                      },
                  ]
                : []),
        ],
        isError: !result.ok,
    };
}

/**
 * What every OpenMarch tool shares, said once for the agent's model instead of in each tool
 * (council plan 2026-12-11). English: it is read by a model, not shown to the person.
 */
export const SERVER_INSTRUCTIONS = [
    "OpenMarch designs marching band drill: performers (marchers and props) on a field, pages (sets of positions) over musical counts, and a timeline with a start flag and a playhead.",
    "Ids carry their kind: m_41 is a marcher or prop, pg_31 a page, cu_12 a cue. A page id is not its number: page pg_31 may be the show's 5th page. Read ids from the tools; never build them from names or numbers.",
    "Start with get_show_summary. Pass its show.id as `show` to every change; if another show is open, the change is refused with show_changed.",
    "Every result carries show.revision. Pass the revision you read as `expect_revision` on a change that depends on what you read; if the show changed since, it is refused with stale_revision and nothing changes: read again, then retry.",
    "Tools never act on the person's selection by themselves. Call get_context to read what they selected and their time selection; pass its ids, or its `context` token as `when`, which is refused with context_changed if they changed it since.",
    "Each change is one undo step. Its result says what changed (`changed`, `report`) and gives its `step` id: describe_step reads it back, undo_my_last_change takes it back while it is the newest change.",
    'Tools that need the person\'s confirmation return `status: "waiting_for_person"` and a `request_id` at once. Call `wait_for_request` with that `request_id` to wait for their answer (up to ~30 s; call it again if still waiting), or `cancel_request` to withdraw it.',
    "A refusal changes nothing. Its `code` says why, `param` names the parameter by its full path, and `expected` says what it takes.",
].join("\n"); // i18n-ignore: read by the agent's model, not shown to the person

/** A factory for one server instance per request (URL route) or per connection (socket route) */
export function createAgentServerFactory(
    deps: AgentServerDeps,
): McpServerFactory {
    const onError =
        deps.onError ??
        ((error: unknown) => console.error("Agents: a request failed", error));
    return (context) => {
        // The low-level server: tools are the renderer's, registered by hand (Implementation notes)
        const server = new Server(
            { name: SERVER_NAME, title: "OpenMarch", version: deps.version }, // i18n-ignore: product name
            { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS },
        );
        server.onerror = onError;

        server.setRequestHandler("tools/list", async () => {
            if (deps.bridge.toolList.length === 0)
                await deps.bridge.whenReady(deps.listWaitMs ?? 30_000);
            if (deps.bridge.toolList.length === 0)
                throw new ProtocolError(
                    ProtocolErrorCode.InternalError,
                    deps.reason("app_closed"),
                );
            // The renderer builds each schema with an object at its root (`jsonSchemaOf`)
            return {
                tools: [
                    ...deps.bridge.toolList,
                ] as unknown as ListToolsResult["tools"],
            };
        });

        server.setRequestHandler("tools/call", async (request, ctx) => {
            const name = request.params.name;
            const tool = deps.bridge.tool(name);
            // An unknown tool is a protocol fault, not a refusal (ADR 0022 §6)
            if (!tool)
                throw new ProtocolError(
                    ProtocolErrorCode.InvalidParams,
                    `Unknown tool: ${name.slice(0, 64)}`,
                );
            const client = clientNameOf(server, ctx, context.requestInfo);
            const signal = ctx.mcpReq.signal;
            let result: AgentCallResult["result"];
            let image: AgentCallResult["image"];
            try {
                const runCall = async () => {
                    deps.onActivity?.({ client, tool: name, phase: "start" });
                    try {
                        return await deps.bridge.call(
                            name,
                            request.params.arguments ?? {},
                            client,
                            signal,
                            { readOnly: tool.annotations.readOnlyHint },
                        );
                    } finally {
                        deps.onActivity?.({ client, tool: name, phase: "end" });
                    }
                };
                // `wait_for_request` waits up to ~30 s for the person; running it outside the
                // queue keeps other agent calls moving while the person decides.
                const answer = isUnqueuedAgentTool(name)
                    ? signal.aborted
                        ? (() => {
                              throw new QueueRefusal("cancelled");
                          })()
                        : await deps.bridge.call(
                              name,
                              request.params.arguments ?? {},
                              client,
                              signal,
                              { readOnly: tool.annotations.readOnlyHint },
                          )
                    : await deps.queue.run(runCall, signal);
                result = answer.result;
                image = answer.image;
            } catch (error) {
                const code: MainRefusalCode =
                    error instanceof QueueRefusal
                        ? error.code
                        : error instanceof BridgeRefusal
                          ? error.code
                          : "internal_error";
                if (code === "internal_error") onError(error);
                result = refusalResult(code, deps.reason(code));
            }
            return server.projectCallToolResult(
                toCallToolResult(result, image),
                tool.outputSchema,
            );
        });
        return server;
    };
}
