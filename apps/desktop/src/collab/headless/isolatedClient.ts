import { vi } from "vitest";
import type { DbConnection } from "@/db-functions/types";
import {
    createHeadlessHost,
    SqliteFile,
    type HeadlessHost,
} from "./headlessHost";
import type * as ClientModules from "./clientModules";

/**
 * Several headless clients in one vitest process (the convergence harness, ADR 0026
 * Verification).
 *
 * The app's command path keeps state in module singletons: the history lock and its step record
 * (`db-functions/history.ts`, `historySteps.ts`), the timeline resolver and its change listeners
 * (`timeline/timelineStore.ts`, `timelineChanges.ts`), the query client, the show revision, the
 * session gate and router. Two clients sharing them would feed one resolver both shows' changes.
 *
 * So each client gets its own module graph: `vi.resetModules()` empties vitest's module registry,
 * `vi.doMock` points this graph's `@/global/database/db` at the client's own node:sqlite file,
 * and a dynamic `import()` of `clientModules.ts` evaluates the app's modules afresh. Modules from
 * node_modules that vitest doesn't inline (drizzle, zustand, zod, react-query) stay shared; they
 * hold no show state. The engine and the transport don't need isolating: they import nothing of
 * the app's state, so the test's own copies serve every client.
 *
 * Costs: each client imports the command graph once (a few seconds), and a module the test file
 * imported statically is a different copy from every client's: reach a client's stores through
 * `client.modules`, never through the test's own imports.
 */
export async function createIsolatedClient(
    dbFile: string,
    {
        pragmas = [],
        rowChanges = false,
    }: { pragmas?: readonly string[]; rowChanges?: boolean } = {},
): Promise<HeadlessHost> {
    const file = new SqliteFile(dbFile, pragmas);
    let db: DbConnection | undefined;
    vi.resetModules();
    vi.doMock("@/global/database/db", async () => {
        // This graph's own schema module, so drizzle's relational queries use its tables
        const { schema } = await import("@/../electron/database/db");
        db = file.orm(schema as unknown as Record<string, unknown>);
        return { db, schema };
    });
    const modules = (await import("./clientModules")) as typeof ClientModules;
    // The mock stays registered: the next client's `vi.doMock` replaces it, and a module imported
    // later outside any client must not load the real db module (it opens a file at import)
    if (!db) throw new Error("The client's db module wasn't loaded");
    await modules.tolgee.run();
    return createHeadlessHost({ file, db, modules, rowChanges });
}
