import { agentCommands, agentToolOf } from "@/commands/registry";
import { commandResultSchema } from "@/commands/result";
import { runCommand } from "@/commands/runCommand";
import type { AnyCommand } from "@/commands/types";
import type { AgentToolSpec } from "./agentTool";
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

/** A registry command as an agent tool: it runs through `runCommand` on the agent surface */
function commandTool(command: AnyCommand): AgentToolSpec | undefined {
    const listing = agentToolOf(command);
    if (!listing) return undefined;
    return {
        listing,
        output: commandResultSchema,
        takesShow: command.writes,
        run: async (args, { agent, signal }) => {
            const outcome = await runCommand(command, args, {
                surface: "agent",
                signal,
                agent,
            });
            return {
                result: outcome.result,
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
