// cspell:words evals
/* eslint-disable no-console */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildRelayMcpConfig, launchEvalApp } from "./appHarness";
import { DRIVERS, getDriver } from "./drivers";
import { EVAL_TASKS } from "./tasks";
import type { EvalReport, EvalTask, TaskReport } from "./types";

interface CliOptions {
    driver: string;
    model?: string;
    taskIds: string[];
    timeoutMs: number;
    outDir: string;
    socketPath?: string;
    showPath?: string;
    userDataDir?: string;
    listTasks: boolean;
}

function parseArgs(argv: readonly string[]): CliOptions {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const opts: CliOptions = {
        driver: "claude",
        taskIds: [],
        timeoutMs: 120_000,
        outDir: path.join(os.tmpdir(), `openmarch-agent-evals-${timestamp}`),
        listTasks: false,
    };

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i]!;
        const next = () => {
            const val = argv[i + 1];
            if (!val) throw new Error(`Missing value for ${arg}`);
            i += 1;
            return val;
        };
        switch (arg) {
            case "--driver":
                opts.driver = next();
                break;
            case "--model":
                opts.model = next();
                break;
            case "--task":
                opts.taskIds.push(
                    ...next()
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                );
                break;
            case "--timeout-ms":
                opts.timeoutMs = Number(next());
                break;
            case "--out":
                opts.outDir = path.resolve(next());
                break;
            case "--socket":
                opts.socketPath = path.resolve(next());
                break;
            case "--show":
                opts.showPath = path.resolve(next());
                break;
            case "--user-data-dir":
                opts.userDataDir = path.resolve(next());
                break;
            case "--list":
                opts.listTasks = true;
                break;
            case "--help":
            case "-h":
                printUsage();
                process.exit(0);
                break;
            default:
                throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return opts;
}

function printUsage(): void {
    console.log(`Usage: pnpm --dir apps/desktop run eval:agents [options]

Options:
  --driver <id>          Model CLI driver (${Object.keys(DRIVERS).join(" | ")}; default: claude)
  --model <name>         Optional model override forwarded to the driver
  --task <id[,id...]>    Run only the named task(s) (repeatable)
  --timeout-ms <ms>      Per-task timeout in ms (default: 120000)
  --out <dir>            Output directory for report.md and report.json
  --socket <path>        Use an already-running app's agents/mcp.sock (requires --show)
  --show <path>          Show .dots file open in the already-running app (with --socket)
  --user-data-dir <dir>  Optional user-data dir for the already-running app (with --socket)
  --list                 List available tasks and exit
  -h, --help             Show this help`);
}

function formatMarkdownReport(report: EvalReport): string {
    const lines: string[] = [
        "# OpenMarch Agent Eval Report",
        "",
        `- **Date:** ${report.startedAt}`,
        `- **Driver:** \`${report.driver}\`${report.model ? ` (model: \`${report.model}\`)` : ""}`,
        `- **Score:** **${report.passed} / ${report.total}** passed`,
        "",
        "| Task | Result | Time | Tool calls | Notes |",
        "| --- | --- | ---: | ---: | --- |",
    ];

    for (const task of report.tasks) {
        const status = task.pass ? "PASS" : "FAIL";
        const seconds = `${(task.durationMs / 1000).toFixed(1)}s`;
        const errors = task.toolCalls.filter((c) => c.isError).length;
        const callSummary = `${task.toolCalls.length}${errors > 0 ? ` (${errors} err)` : ""}`;
        const note = task.driverError
            ? task.driverError
            : (task.checkDetails[0] ?? "");
        lines.push(
            `| \`${task.id}\` | **${status}** | ${seconds} | ${callSummary} | ${note.replace(/\|/g, "\\|")} |`,
        );
    }

    lines.push("", "## Per-task details", "");
    for (const task of report.tasks) {
        lines.push(
            `### ${task.pass ? "PASS" : "FAIL"} — \`${task.id}\` (${task.title})`,
        );
        lines.push("");
        lines.push(`> ${task.prompt}`);
        lines.push("");
        if (task.driverError) {
            lines.push(`- **Driver error:** ${task.driverError}`);
        }
        lines.push("- **Checker:**");
        for (const d of task.checkDetails) {
            lines.push(`  - ${d}`);
        }
        lines.push(`- **Tool calls (${task.toolCalls.length}):**`);
        for (const call of task.toolCalls) {
            const flag = call.isError ? " [ERROR]" : "";
            lines.push(
                `  - \`${call.tool}\`${flag}: \`${JSON.stringify(call.input)}\``,
            );
        }
        if (task.finalText.trim()) {
            lines.push(
                `- **Model reply:** ${task.finalText.trim().replace(/\s+/g, " ").slice(0, 400)}`,
            );
        }
        lines.push("");
    }
    return lines.join("\n");
}

async function runSingleTask(
    task: EvalTask,
    opts: CliOptions,
): Promise<TaskReport> {
    const driver = getDriver(opts.driver);
    const workDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `om-eval-work-${task.id}-`),
    );

    let runningApp: Awaited<ReturnType<typeof launchEvalApp>> | null = null;
    try {
        let databasePath: string;
        let userDataDir: string | undefined;
        let mcpServer;

        if (opts.socketPath) {
            if (!opts.showPath) {
                throw new Error(
                    "--socket requires --show <path-to-open-dots-file>",
                );
            }
            databasePath = opts.showPath;
            userDataDir = opts.userDataDir;
            mcpServer = buildRelayMcpConfig(opts.socketPath);
        } else {
            runningApp = await launchEvalApp({
                seedSql: task.seedSql,
                initialSettings: task.initialSettings,
            });
            databasePath = runningApp.databasePath;
            userDataDir = runningApp.userDataDir;
            mcpServer = runningApp.mcpServer;
        }

        const driverRes = await driver.run({
            prompt: task.prompt,
            mcpServer,
            workDir,
            timeoutMs: opts.timeoutMs,
            model: opts.model,
        });

        // Close Electron before reading SQLite so WAL/writes are cleanly flushed.
        if (runningApp) {
            await runningApp.close();
        }

        const check = task.check({ databasePath, userDataDir });
        return {
            id: task.id,
            title: task.title,
            prompt: task.prompt,
            pass: check.pass && !driverRes.error,
            checkDetails: check.details,
            durationMs: driverRes.durationMs,
            exitCode: driverRes.exitCode,
            toolCalls: driverRes.toolCalls,
            finalText: driverRes.finalText,
            ...(driverRes.error ? { driverError: driverRes.error } : {}),
        };
    } finally {
        if (runningApp) {
            await runningApp.close();
            fs.rmSync(runningApp.userDataDir, { recursive: true, force: true });
        }
        fs.rmSync(workDir, { recursive: true, force: true });
    }
}

async function main(): Promise<void> {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.listTasks) {
        for (const task of EVAL_TASKS) {
            console.log(`${task.id}\t${task.title}`);
        }
        return;
    }

    const selected =
        opts.taskIds.length > 0
            ? EVAL_TASKS.filter((t) => opts.taskIds.includes(t.id))
            : [...EVAL_TASKS];

    if (selected.length === 0) {
        throw new Error(
            `No tasks matched: ${opts.taskIds.join(", ")}. Run with --list to see task IDs.`,
        );
    }

    fs.mkdirSync(opts.outDir, { recursive: true });
    const startedAt = new Date().toISOString();
    const results: TaskReport[] = [];

    console.log(
        `Running ${selected.length} OpenMarch agent eval task(s) with driver=${opts.driver}${opts.model ? ` model=${opts.model}` : ""}...`,
    );

    for (const task of selected) {
        process.stdout.write(`  [RUN ] ${task.id} — ${task.title}... `);
        const report = await runSingleTask(task, opts);
        results.push(report);
        const tag = report.pass ? "PASS" : "FAIL";
        console.log(
            `${tag} (${(report.durationMs / 1000).toFixed(1)}s, ${report.toolCalls.length} tool calls)`,
        );
        if (!report.pass) {
            if (report.driverError) {
                console.log(`         driverError: ${report.driverError}`);
            }
            for (const line of report.checkDetails) {
                console.log(`         check: ${line}`);
            }
        }
    }

    const passed = results.filter((r) => r.pass).length;
    const evalReport: EvalReport = {
        startedAt,
        driver: opts.driver,
        ...(opts.model ? { model: opts.model } : {}),
        passed,
        total: results.length,
        tasks: results,
    };

    const jsonPath = path.join(opts.outDir, "report.json");
    const mdPath = path.join(opts.outDir, "report.md");
    fs.writeFileSync(jsonPath, JSON.stringify(evalReport, null, 2), "utf8");
    fs.writeFileSync(mdPath, formatMarkdownReport(evalReport), "utf8");

    console.log(`\nScore: ${passed}/${results.length} passed`);
    console.log(`Report written to:\n  ${mdPath}\n  ${jsonPath}`);
    if (passed < results.length) {
        process.exitCode = 1;
    }
}

void main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
});
