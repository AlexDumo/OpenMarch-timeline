#!/usr/bin/env node
import { startCollabServer } from "./node-server";

function parseArgs(argv: string[]): { host: string; port: number } {
    let host = "127.0.0.1";
    let port = Number(process.env.PORT ?? 8787);

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === "--port" || arg === "-p") {
            const next = argv[i + 1];
            if (!next || !Number.isInteger(Number(next)) || Number(next) < 0) {
                throw new Error(`Invalid --port value: ${next ?? "(missing)"}`);
            }
            port = Number(next);
            i++;
        } else if (arg.startsWith("--port=")) {
            const val = Number(arg.slice("--port=".length));
            if (!Number.isInteger(val) || val < 0) {
                throw new Error(`Invalid --port value: ${arg}`);
            }
            port = val;
        } else if (arg === "--host") {
            const next = argv[i + 1];
            if (!next) throw new Error("Missing value for --host");
            host = next;
            i++;
        } else if (arg.startsWith("--host=")) {
            host = arg.slice("--host=".length);
        }
    }

    return { host, port };
}

async function main(): Promise<void> {
    const { host, port } = parseArgs(process.argv.slice(2));
    const running = await startCollabServer({ host, port });

    const shutdown = async () => {
        await running.close();
        process.exit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
}

void main().catch((err) => {
    process.stderr.write(
        `Failed to start OpenMarch collab server: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
});
