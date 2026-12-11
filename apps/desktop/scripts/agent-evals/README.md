<!-- cspell:words Evals evals -->

# OpenMarch Real-Model Agent Evals

Local evaluation harness that drives a real LLM CLI (currently `claude -p`, with a pluggable driver interface for `cursor-agent` and future CLIs) against a real running OpenMarch desktop app over its MCP relay, and grades each task purely by inspecting the persisted `.dots` SQLite database and app settings — never the model's transcript.

Not run in CI.

## Prerequisites

1. Build workspace packages and the desktop app:
   ```bash
   pnpm turbo run build --filter="./packages/*"
   pnpm --dir apps/desktop run build
   ```
2. Ensure your model CLI is installed and authenticated (e.g., `claude` on `PATH`).
3. On headless Linux, ensure `xvfb-run` is available (the runner wraps Electron with `xvfb-run -a` automatically when `DISPLAY` is unset).

## Running

Run all tasks with `claude -p`:

```bash
pnpm --dir apps/desktop run eval:agents
```

Useful flags:

- `--list` — list available task IDs.
- `--task <id[,id...]>` — run a subset of tasks (e.g. `--task trumpet-circle-4-to-5,flags-down-page2-count5`).
- `--driver claude|cursor` — select the CLI driver (`claude` by default; `cursor` plugs into `cursor-agent`).
- `--model <name>` — forward a model override to the driver (e.g. `--model sonnet`).
- `--out <dir>` — directory where `report.md` and `report.json` are written (defaults to a timestamped folder under `/tmp`).
- `--socket <path> --show <path>` — connect to an already-running OpenMarch instance instead of launching a fresh isolated app per task.

## How isolation works

By default, each task launches a fresh Electron instance with its own seeded `.dots` file and short temp `--user-data-dir` (with `agentsEnabled: true` pre-seeded in `config.json`), connects the model through OpenMarch's bundled Node relay (`dist-electron/worker/relayNode.js`), runs the model in an empty temp working directory with built-in file/shell tools disabled (`--tools ""` and `--strict-mcp-config`), closes OpenMarch cleanly to flush SQLite, and runs the task's deterministic state checker.

## Adding tasks or model drivers

- **Tasks:** Add an entry to `EVAL_TASKS` in `tasks.ts` with a plain-words `prompt`, starting `seedSql`, and a `check({ databasePath, userDataDir })` function reading `readShowState(...)`.
- **Drivers:** Implement `AgentDriver` in `drivers.ts` and register it in `DRIVERS`.
