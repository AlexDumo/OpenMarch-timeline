import { describe, expect, it } from "vitest";
import { ACTIONS } from "@/shortcuts/definitions";
import { agentCommands, agentToolOf, agentTools, COMMANDS } from "../registry";

describe("the command registry", () => {
    it("has unique ids and tool names, and names only real actions", () => {
        expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
        const names = agentCommands().map((c) => c.forAgents!.name);
        expect(new Set(names).size).toBe(names.length);
        for (const name of names) expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
        for (const command of COMMANDS)
            if (command.actionId)
                expect(ACTIONS).toHaveProperty(command.actionId);
    });

    it("lists the two reference commands for agents", () => {
        expect(agentTools().map((t) => t.name)).toEqual([
            "swap_marchers",
            "configure_field",
        ]);
    });

    it("gives every tool a title, a description, both schemas and its hints", () => {
        for (const tool of agentTools()) {
            expect(tool.title).not.toBe("");
            expect(tool.title).not.toMatch(/^commands\./);
            expect(tool.description).not.toMatch(/^commands\./);
            expect(tool.inputSchema).toMatchObject({
                $schema: "https://json-schema.org/draft/2020-12/schema",
                type: "object",
                additionalProperties: false,
            });
            expect(tool.outputSchema).toMatchObject({ type: "object" });
            // Write tools aren't read-only; no tool reaches the outside world
            expect(tool.annotations.readOnlyHint).toBe(false);
            expect(tool.annotations.openWorldHint).toBe(false);
            expect(JSON.parse(JSON.stringify(tool))).toEqual(tool);
        }
    });

    it("makes ids required for agents: no parameter comes from the selection", () => {
        const swap = agentTools().find((t) => t.name === "swap_marchers")!;
        expect(swap.inputSchema).toMatchObject({
            required: ["marchers"],
            properties: {
                marchers: { type: "array", minItems: 2, maxItems: 2 },
            },
        });
        expect(swap.annotations).toMatchObject({
            destructiveHint: true,
            idempotentHint: false,
        });
        const field = agentTools().find((t) => t.name === "configure_field")!;
        expect(field.inputSchema).toMatchObject({ required: ["template"] });
        expect(field.annotations.idempotentHint).toBe(true);
    });

    it("says in the description when a tool is Expert-only", () => {
        const tool = agentToolOf({
            ...COMMANDS[0]!,
            expertOnly: true,
        })!;
        expect(tool.description).toMatch(/Expert mode/);
    });
});
