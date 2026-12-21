import { sql } from "drizzle-orm";
import { COMMANDS } from "@/commands/registry";
import { runSessionCommand, type CommandLookup } from "@/commands/runCommand";
import type { CommandDefinition } from "@/commands/types";
import { readHistoryTops, runHistoryIfTop } from "@/db-functions/history";
import type { DbConnection } from "@/db-functions/types";
import { checksum, readerFromDrizzle } from "../checksum";
import type { CollabHost, RunOutcome } from "./contract";
import {
    TIMING_CHANGED,
    timingFingerprint,
    timingOfContext,
} from "../claims/timing";

/**
 * The parts of a `CollabHost` that only need a db connection: running a command or an undo/redo
 * entry, the checksum and the history tops. The app's host and the headless host both use these;
 * each adds its own `loadShow` and `copyShow`.
 */

/** Registry commands by id */
export function registryLookup(): CommandLookup {
    const byId = new Map(COMMANDS.map((command) => [command.id, command]));
    return (id) => byId.get(id) as CommandDefinition<never> | undefined;
}

export function sessionShowOps(
    db: DbConnection,
    lookup: CommandLookup = registryLookup(),
    /** False on a host that sends row changes: each client's history is its own there */
    { historyInChecksum = true }: { historyInChecksum?: boolean } = {},
): Pick<CollabHost, "runCommand" | "runHistory" | "checksum" | "historyTops"> {
    const historyTops = () => readHistoryTops(db);
    return {
        async runCommand(command): Promise<RunOutcome> {
            // Made against counts that have changed since: turned back here and everywhere
            const madeAgainst = timingOfContext(command.context);
            if (
                madeAgainst !== undefined &&
                madeAgainst !== (await timingFingerprint(db))
            )
                return { kind: "noop", reason: TIMING_CHANGED };
            const ran = await runSessionCommand(command, {
                db,
                lookup,
                undoTop: async () => (await historyTops()).undo,
            });
            switch (ran.kind) {
                case "applied":
                    return {
                        kind: "applied",
                        group: ran.group,
                        commandOutcome: ran.outcome,
                    };
                case "noop":
                    return {
                        kind: "noop",
                        reason: ran.reason,
                        commandOutcome: ran.outcome,
                    };
                case "failed":
                    return {
                        kind: "failed",
                        error: ran.error,
                        ...(ran.outcome ? { commandOutcome: ran.outcome } : {}),
                    };
            }
        },
        async runHistory(action, expectGroup): Promise<RunOutcome> {
            const ran = await runHistoryIfTop(db, action, expectGroup);
            if (ran.kind === "applied")
                return { kind: "applied", group: ran.group };
            return ran;
        },
        checksum: () =>
            checksum(
                readerFromDrizzle(
                    db as unknown as {
                        all(query: unknown): Promise<unknown[]>;
                    },
                    (text) => sql.raw(text),
                ),
                { history: historyInChecksum },
            ),
        historyTops,
    };
}
