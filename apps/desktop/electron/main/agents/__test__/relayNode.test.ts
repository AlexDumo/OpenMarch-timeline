// @vitest-environment node
// cspell:words mcpb
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The relay as a separate process, as a client runs it (Claude Desktop's `.mcpb` runs this script
 * with its own Node): stdout carries only MCP messages, and with no app listening it answers
 * "turn on AI agents" and exits when stdin closes (ADR 0022 Verification, Socket route).
 */
describe.skipIf(process.platform === "win32")("the Node relay", () => {
    it("writes only MCP messages to stdout and answers when the app isn't listening", async () => {
        const folder = fs.mkdtempSync(join(tmpdir(), "om-relay-"));
        const child = spawn(
            process.execPath,
            [
                "--import",
                "tsx",
                join(__dirname, "../relayNode.ts"),
                "--socket",
                join(folder, "mcp.sock"),
                "--not-running",
                "Open OpenMarch and turn on AI agents in Settings > Experimental.",
            ],
            { stdio: ["pipe", "pipe", "pipe"] },
        );
        let stdout = "";
        child.stdout.on(
            "data",
            (chunk: Buffer) => (stdout += chunk.toString()),
        );
        child.stdin.write(
            `${JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                    protocolVersion: "2025-06-18",
                    capabilities: {},
                    clientInfo: { name: "probe", version: "1" },
                },
            })}\n`,
        );
        child.stdin.end();
        const code = await new Promise<number | null>((resolve) =>
            child.once("exit", resolve),
        );
        fs.rmSync(folder, { recursive: true, force: true });
        expect(code).toBe(0);
        const lines = stdout.split("\n").filter((line) => line.length > 0);
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0]!)).toEqual({
            jsonrpc: "2.0",
            id: 1,
            error: {
                code: -32000,
                message:
                    "Open OpenMarch and turn on AI agents in Settings > Experimental.",
            },
        });
    }, 30_000);
});
