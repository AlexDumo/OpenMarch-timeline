// cspell:words mcps
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
    AgentDriver,
    DriverResult,
    DriverRunOptions,
    ToolCallRecord,
} from "./types";

/**
 * Strips `ELECTRON_RUN_AS_NODE` from inherited environment so child MCP relays
 * spawned by `claude` or `cursor-agent` start Electron normally even when the
 * harness is run from an Electron-hosted terminal.
 */
function cleanEnv(
    extra?: Readonly<Record<string, string>>,
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
        if (k === "ELECTRON_RUN_AS_NODE") continue;
        if (typeof v === "string") out[k] = v;
    }
    if (extra) {
        Object.assign(out, extra);
    }
    return out;
}

function messageBlocks(
    event: Record<string, unknown>,
): Record<string, unknown>[] {
    if (!event.message || typeof event.message !== "object") return [];
    const content = (event.message as { content?: unknown }).content;
    if (!Array.isArray(content)) return [];
    return content.filter((b): b is Record<string, unknown> =>
        Boolean(b && typeof b === "object"),
    );
}

/**
 * Parses NDJSON `stream-json` lines emitted by `claude -p --output-format stream-json --verbose`
 * (and compatible CLIs) into tool call records and final assistant text.
 */
export function parseClaudeStreamJson(stdout: string): {
    toolCalls: ToolCallRecord[];
    finalText: string;
} {
    const callsById = new Map<
        string,
        { tool: string; input: unknown; output?: unknown; isError?: boolean }
    >();
    const orderedIds: string[] = [];
    let finalText = "";

    for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        let event: Record<string, unknown>;
        try {
            event = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
            continue;
        }

        if (event.type === "assistant") {
            for (const b of messageBlocks(event)) {
                if (b.type === "tool_use" && typeof b.name === "string") {
                    const id =
                        typeof b.id === "string"
                            ? b.id
                            : `call_${orderedIds.length}`;
                    callsById.set(id, { tool: b.name, input: b.input });
                    orderedIds.push(id);
                } else if (b.type === "text" && typeof b.text === "string") {
                    finalText = b.text;
                }
            }
        } else if (event.type === "user") {
            for (const b of messageBlocks(event)) {
                if (
                    b.type === "tool_result" &&
                    typeof b.tool_use_id === "string"
                ) {
                    const existing = callsById.get(b.tool_use_id);
                    if (existing) {
                        existing.output = b.content;
                        existing.isError = Boolean(b.is_error);
                    }
                }
            }
        } else if (
            event.type === "result" &&
            typeof event.result === "string"
        ) {
            finalText = event.result;
        }
    }

    const toolCalls: ToolCallRecord[] = orderedIds
        .map((id) => callsById.get(id))
        .filter((c): c is NonNullable<typeof c> => c !== undefined);

    return { toolCalls, finalText };
}

function runSubprocess(
    command: string,
    args: readonly string[],
    options: {
        cwd: string;
        env: Record<string, string>;
        timeoutMs: number;
    },
): Promise<{
    exitCode: number | null;
    stdout: string;
    stderr: string;
    durationMs: number;
    timedOut: boolean;
}> {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const child = spawn(command, [...args], {
            cwd: options.cwd,
            env: options.env,
            stdio: ["ignore", "pipe", "pipe"],
        });

        let stdout = "";
        let stderr = "";
        let timedOut = false;

        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
        });

        const timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            setTimeout(() => child.kill("SIGKILL"), 3_000).unref();
        }, options.timeoutMs);

        child.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({
                exitCode: code,
                stdout,
                stderr,
                durationMs: Date.now() - start,
                timedOut,
            });
        });
    });
}

/**
 * Claude Code CLI driver (`claude -p`).
 * Runs in an empty temp working directory with `--tools ""` and `--strict-mcp-config`
 * so the model has zero access to the repository or filesystem and must solve every task
 * purely through OpenMarch's MCP tools.
 */
export const claudeDriver: AgentDriver = {
    id: "claude",
    description:
        "Claude Code CLI (`claude -p`) with --strict-mcp-config and MCP-only tools",
    async run(options: DriverRunOptions): Promise<DriverResult> {
        const mcpConfigPath = path.join(options.workDir, "mcp-config.json");
        const serverEntry: Record<string, unknown> = {
            command: options.mcpServer.command,
            args: [...options.mcpServer.args],
        };
        if (
            options.mcpServer.env &&
            Object.keys(options.mcpServer.env).length > 0
        ) {
            serverEntry.env = options.mcpServer.env;
        }
        fs.writeFileSync(
            mcpConfigPath,
            JSON.stringify(
                { mcpServers: { [options.mcpServer.name]: serverEntry } },
                null,
                2,
            ),
            "utf8",
        );

        const args = [
            "-p",
            options.prompt,
            "--mcp-config",
            mcpConfigPath,
            "--strict-mcp-config",
            "--tools",
            "",
            "--permission-mode",
            "bypassPermissions",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--disable-slash-commands",
            ...(options.model ? ["--model", options.model] : []),
        ];

        try {
            const proc = await runSubprocess("claude", args, {
                cwd: options.workDir,
                env: cleanEnv(),
                timeoutMs: options.timeoutMs,
            });
            const { toolCalls, finalText } = parseClaudeStreamJson(proc.stdout);
            return {
                exitCode: proc.exitCode,
                durationMs: proc.durationMs,
                toolCalls,
                finalText,
                stderr: proc.stderr,
                ...(proc.timedOut
                    ? { error: `Timed out after ${options.timeoutMs} ms` }
                    : proc.exitCode !== 0
                      ? { error: `claude exited with code ${proc.exitCode}` }
                      : {}),
            };
        } catch (err) {
            return {
                exitCode: null,
                durationMs: 0,
                toolCalls: [],
                finalText: "",
                stderr: "",
                error: err instanceof Error ? err.message : String(err),
            };
        }
    },
};

/**
 * Cursor Agent CLI driver (`cursor-agent -p`).
 * Ready to plug in once `cursor-agent` is installed and logged in on the machine;
 * writes a workspace `.cursor/mcp.json` in `workDir` and parses stream-json events.
 */
export const cursorAgentDriver: AgentDriver = {
    id: "cursor",
    description:
        "Cursor CLI (`cursor-agent -p`) using .cursor/mcp.json in the task workDir",
    async run(options: DriverRunOptions): Promise<DriverResult> {
        const cursorDir = path.join(options.workDir, ".cursor");
        fs.mkdirSync(cursorDir, { recursive: true });
        const mcpConfigPath = path.join(cursorDir, "mcp.json");
        fs.writeFileSync(
            mcpConfigPath,
            JSON.stringify(
                {
                    mcpServers: {
                        [options.mcpServer.name]: {
                            command: options.mcpServer.command,
                            args: [...options.mcpServer.args],
                            ...(options.mcpServer.env
                                ? { env: options.mcpServer.env }
                                : {}),
                        },
                    },
                },
                null,
                2,
            ),
            "utf8",
        );

        const args = [
            "-p",
            options.prompt,
            "--force",
            "--approve-mcps",
            "--output-format",
            "stream-json",
            ...(options.model ? ["--model", options.model] : []),
        ];

        try {
            const proc = await runSubprocess("cursor-agent", args, {
                cwd: options.workDir,
                env: cleanEnv(),
                timeoutMs: options.timeoutMs,
            });
            const { toolCalls, finalText } = parseClaudeStreamJson(proc.stdout);
            return {
                exitCode: proc.exitCode,
                durationMs: proc.durationMs,
                toolCalls,
                finalText,
                stderr: proc.stderr,
                ...(proc.timedOut
                    ? { error: `Timed out after ${options.timeoutMs} ms` }
                    : proc.exitCode !== 0
                      ? {
                            error: `cursor-agent exited with code ${proc.exitCode}`,
                        }
                      : {}),
            };
        } catch (err) {
            return {
                exitCode: null,
                durationMs: 0,
                toolCalls: [],
                finalText: "",
                stderr: "",
                error: err instanceof Error ? err.message : String(err),
            };
        }
    },
};

export const DRIVERS: Readonly<Record<string, AgentDriver>> = {
    claude: claudeDriver,
    cursor: cursorAgentDriver,
};

export function getDriver(id: string): AgentDriver {
    const driver = DRIVERS[id];
    if (!driver) {
        throw new Error(
            `Unknown driver "${id}". Available drivers: ${Object.keys(DRIVERS).join(", ")}`,
        );
    }
    return driver;
}
