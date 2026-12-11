import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { McpServerConfig } from "./types";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, "../..");
const MAIN_FILE = path.join(DESKTOP_DIR, "dist-electron/main/index.js");
const RELAY_NODE_FILE = path.join(
    DESKTOP_DIR,
    "dist-electron/worker/relayNode.js",
);
const BLANK_DB = path.join(
    DESKTOP_DIR,
    "electron/database/migrations/_blank.dots",
);

const requireFromDesktop = createRequire(
    path.join(DESKTOP_DIR, "package.json"),
);

function getElectronExecutable(): string {
    return requireFromDesktop("electron") as string;
}

function cleanEnv(
    extra?: Readonly<Record<string, string>>,
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
        if (k === "ELECTRON_RUN_AS_NODE") continue;
        if (typeof v === "string") out[k] = v;
    }
    if (extra) Object.assign(out, extra);
    return out;
}

export interface RunningAppHandle {
    readonly databasePath: string;
    readonly userDataDir: string;
    readonly socketPath: string;
    readonly mcpServer: McpServerConfig;
    close(): Promise<void>;
}

/**
 * Builds the `McpServerConfig` that talks to `socketPath` through OpenMarch's
 * bundled Node relay (`dist-electron/worker/relayNode.js`), or through
 * `electron --mcp-stdio` when given a `userDataDir`.
 *
 * Using `relayNode.js` for the model driver avoids spinning up a second Chromium
 * binary on every MCP tool session and requires no display or sandbox flags,
 * while still talking over the exact same Unix socket and `relay.ts` implementation.
 */
export function buildRelayMcpConfig(socketPath: string): McpServerConfig {
    if (!fs.existsSync(RELAY_NODE_FILE)) {
        throw new Error(
            `Missing ${RELAY_NODE_FILE}. Run "pnpm --dir apps/desktop run build" first.`,
        );
    }
    return {
        name: "openmarch",
        command: process.execPath,
        args: [RELAY_NODE_FILE, "--socket", socketPath],
    };
}

function seedDatabase(databasePath: string, seedSql: readonly string[]): void {
    fs.copyFileSync(BLANK_DB, databasePath);
    if (seedSql.length === 0) return;
    const db = new DatabaseSync(databasePath);
    try {
        db.exec("PRAGMA foreign_keys = ON");
        for (const statement of seedSql) {
            db.exec(statement);
        }
    } finally {
        db.close();
    }
}

async function waitForShowReady(
    mcpServer: McpServerConfig,
    timeoutMs: number,
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastError = "timed out waiting for OpenMarch MCP server";
    while (Date.now() < deadline) {
        const transport = new StdioClientTransport({
            command: mcpServer.command,
            args: [...mcpServer.args],
            env: cleanEnv(mcpServer.env),
            stderr: "pipe",
        });
        const client = new Client(
            { name: "Eval Readiness Probe", version: "1.0.0" },
            { capabilities: {} },
        );
        try {
            await client.connect(transport);
            const res = await client.callTool({
                name: "get_show_summary",
                arguments: {},
            });
            const ok =
                !res.isError &&
                "structuredContent" in res &&
                res.structuredContent &&
                typeof res.structuredContent === "object" &&
                (res.structuredContent as { ok?: unknown }).ok === true;
            if (ok) {
                await client.close().catch(() => undefined);
                return;
            }
            lastError = `get_show_summary not ready: ${JSON.stringify(res.structuredContent ?? res.content)}`;
        } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
        } finally {
            await client.close().catch(() => undefined);
        }
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(
        `OpenMarch did not become ready for MCP calls: ${lastError}`,
    );
}

async function waitForSocketFile(
    socketPath: string,
    child: ChildProcess,
    logs: readonly string[],
    deadline: number,
): Promise<void> {
    while (!fs.existsSync(socketPath)) {
        if (child.exitCode !== null) {
            throw new Error(
                `Electron exited early (code ${child.exitCode}) before creating ${socketPath}.\n${logs.slice(-20).join("")}`,
            );
        }
        if (Date.now() >= deadline) {
            throw new Error(
                `Timed out waiting for agents socket at ${socketPath}.\n${logs.slice(-20).join("")}`,
            );
        }
        await new Promise((r) => setTimeout(r, 200));
    }
}

function signalChildTree(child: ChildProcess, signal: NodeJS.Signals): void {
    if (process.platform !== "win32" && child.pid) {
        try {
            process.kill(-child.pid, signal);
            return;
        } catch {
            // Fall through to direct child kill if the process group already exited.
        }
    }
    child.kill(signal);
}

async function terminateProcess(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null || child.killed) {
        return;
    }
    await new Promise<void>((resolve) => {
        const done = () => {
            clearTimeout(force);
            resolve();
        };
        const force = setTimeout(() => {
            signalChildTree(child, "SIGKILL");
            resolve();
        }, 5_000);
        child.once("exit", done);
        signalChildTree(child, "SIGTERM");
    });
}

/**
 * Launches a real, isolated OpenMarch desktop instance for one eval task:
 * - seeds a fresh `.dots` file from `_blank.dots` + `seedSql`;
 * - pre-enables `agentsEnabled: true` in its short temp `userDataDir/config.json`;
 * - runs under `xvfb-run -a` automatically on Linux when `DISPLAY` is unset;
 * - waits until the Unix socket is listening and `get_show_summary` succeeds.
 */
export async function launchEvalApp(options: {
    readonly seedSql: readonly string[];
    readonly initialSettings?: Readonly<Record<string, unknown>>;
    readonly readyTimeoutMs?: number;
}): Promise<RunningAppHandle> {
    if (!fs.existsSync(MAIN_FILE)) {
        throw new Error(
            `Missing ${MAIN_FILE}. Run "pnpm --dir apps/desktop run build" first.`,
        );
    }

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "om-eval-"));
    const databasePath = path.join(userDataDir, "show.dots");
    seedDatabase(databasePath, options.seedSql);

    // Pre-seed electron-store settings so AI agents are enabled from startup
    // and the task's starting mode / privacy flags are deterministic.
    const initialConfig: Record<string, unknown> = {
        agentsEnabled: true,
        editorMode: "basic",
        optOutAnalytics: true,
        ...(options.initialSettings ?? {}),
    };
    fs.writeFileSync(
        path.join(userDataDir, "config.json"),
        JSON.stringify(initialConfig, null, 2),
        "utf8",
    );

    const electronBin = getElectronExecutable();
    const electronArgs = [
        ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        MAIN_FILE,
        databasePath,
        "--no-audio",
        "--disable-audio-output",
        "--disable-audio-input",
        `--user-data-dir=${userDataDir}`,
    ];

    const useXvfb = process.platform === "linux" && !process.env.DISPLAY;
    const command = useXvfb ? "xvfb-run" : electronBin;
    const args = useXvfb
        ? [
              "-a",
              "--server-args=-screen 0 1600x1000x24",
              electronBin,
              ...electronArgs,
          ]
        : electronArgs;

    const child: ChildProcess = spawn(command, args, {
        cwd: DESKTOP_DIR,
        env: cleanEnv({
            NODE_ENV: "development",
            OPENMARCH_WORKING_COPY: "0",
        }),
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
    });

    const logs: string[] = [];
    child.stdout?.on("data", (d: Buffer) => logs.push(d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => logs.push(d.toString("utf8")));

    const socketPath = path.join(userDataDir, "agents", "mcp.sock");
    const deadline = Date.now() + (options.readyTimeoutMs ?? 30_000);
    const close = () => terminateProcess(child);

    try {
        await waitForSocketFile(socketPath, child, logs, deadline);
        const mcpServer = buildRelayMcpConfig(socketPath);
        await waitForShowReady(
            mcpServer,
            Math.max(5_000, deadline - Date.now()),
        );
        return { databasePath, userDataDir, socketPath, mcpServer, close };
    } catch (error) {
        await close();
        fs.rmSync(userDataDir, { recursive: true, force: true });
        throw error;
    }
}
