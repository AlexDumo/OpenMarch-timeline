import { agentCommands, agentToolOf } from "@/commands/registry";
import { agentCommandResultSchema } from "@/commands/result";
import { runCommand } from "@/commands/runCommand";
import type { AnyCommand } from "@/commands/types";
import type { AgentToolSpec } from "./agentTool";
import { agentText } from "./agentText";
import { decodeAgentIds } from "./agentIds";
import { agentResult, idRefusal } from "./agentResults";
import { contextTools } from "./tools/contextTools";
import { pagePreviewTool } from "./tools/pagePreview";
import { readTools } from "./tools/readTools";
import { undoTool } from "./tools/undoTool";

/**
 * Every tool agents see (ADR 0022 §3), the same for the whole run of the app whatever the mode, the
 * open show or the caller: the read tools, the context and history tools, the page preview, the
 * registry's commands flagged for agents, and `undo_my_last_change`. There is no generic "run
 * commands", script, SQL or action-by-name tool.
 */

/**
 * A registry command as an agent tool: it runs through `runCommand` on the agent surface, its ids
 * decoded from the agent's prefixed strings on the way in and encoded on the way out
 */
function commandTool(command: AnyCommand): AgentToolSpec | undefined {
    const listing = agentToolOf(command);
    if (!listing) return undefined;
    return {
        listing,
        output: agentCommandResultSchema,
        takesShow: command.writes,
        run: async (args, { agent, signal }) => {
            const decoded = decodeAgentIds(command.params, args);
            if ("error" in decoded)
                return {
                    result: idRefusal(
                        decoded.error.path,
                        decoded.error.kind,
                        agentText("commands.refusals.invalidParams", {
                            param: decoded.error.path,
                        }),
                    ),
                };
            const outcome = await runCommand(command, decoded.value, {
                surface: "agent",
                signal,
                agent,
            });
            return {
                result: agentResult(outcome.result),
                ...(outcome.revision === undefined
                    ? {}
                    : { revision: outcome.revision }),
            };
        },
    };
}

export function allAgentTools(): AgentToolSpec[] {
    return [
        ...readTools(),
        ...contextTools(),
        pagePreviewTool(),
        ...agentCommands()
            .map(commandTool)
            .filter((tool): tool is AgentToolSpec => tool !== undefined),
        undoTool(),
    ];
}
