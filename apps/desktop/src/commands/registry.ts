import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { getActionDefinition } from "@/shortcuts/definitions";
import { configureFieldCommand } from "./configureField";
import { commandResultSchema } from "./result";
import { swapMarchersCommand } from "./swapMarchers";
import type { AnyCommand } from "./types";

/**
 * Every command (fork #1503). A command flagged `forAgents` is an agent tool (ADR 0022 §3); a
 * command is flagged only once it has typed parameters, returns a result, runs headless and has
 * tests. The registry's actions that run one name it in the command (`actionId`).
 */
export const COMMANDS: readonly AnyCommand[] = [
    swapMarchersCommand,
    configureFieldCommand,
];

/** The commands agents may call: only those flagged `forAgents` */
export function agentCommands(): AnyCommand[] {
    return COMMANDS.filter((command) => command.forAgents !== undefined);
}

/** A JSON Schema, as `z.toJSONSchema` writes it */
export type JsonSchema = Record<string, unknown>;

/** An agent tool as MCP lists it (`tools/list`), for #1504's server */
export interface AgentTool {
    readonly name: string;
    readonly title: string;
    readonly description: string;
    readonly inputSchema: JsonSchema;
    readonly outputSchema: JsonSchema;
    readonly annotations: {
        readonly readOnlyHint: boolean;
        readonly destructiveHint: boolean;
        readonly idempotentHint: boolean;
        readonly openWorldHint: false;
    };
}

const SCHEMA_TARGET = { target: "draft-2020-12" } as const;

/**
 * The output schema every command shares: one object, `ok` telling success from refusal (ADR
 * 0022 §6). MCP wants `type: "object"` at the root, which a union doesn't say by itself.
 */
export function commandOutputSchema(): JsonSchema {
    return {
        type: "object",
        ...z.toJSONSchema(commandResultSchema, SCHEMA_TARGET),
    };
}

/**
 * `command`'s agent tool: its name, title and description in the app's language (saying when it
 * is Expert-only), the JSON Schema 2020-12 of its parameters and its result, and the behavior hints
 * from the registry, never set by hand (ADR 0022, Implementation notes > Tools and results).
 * Undefined for a command that isn't flagged.
 */
export function agentToolOf(command: AnyCommand): AgentTool | undefined {
    const forAgents = command.forAgents;
    if (!forAgents) return undefined;
    const expertOnly =
        command.expertOnly === true ||
        (command.actionId !== undefined &&
            getActionDefinition(command.actionId).expertOnly === true);
    const description = tolgee.t(forAgents.descriptionKey);
    return {
        name: forAgents.name,
        title: tolgee.t(forAgents.titleKey),
        description: expertOnly
            ? `${description} ${tolgee.t("commands.agents.expertOnlyNote")}`
            : description,
        inputSchema: z.toJSONSchema(command.params, {
            ...SCHEMA_TARGET,
            io: "input",
        }) as JsonSchema,
        outputSchema: commandOutputSchema(),
        annotations: {
            readOnlyHint: !command.writes,
            destructiveHint: command.writes && forAgents.destructive,
            idempotentHint: forAgents.idempotent,
            openWorldHint: false,
        },
    };
}

/** Every agent tool, in registry order */
export function agentTools(): AgentTool[] {
    return agentCommands()
        .map(agentToolOf)
        .filter((tool): tool is AgentTool => tool !== undefined);
}
