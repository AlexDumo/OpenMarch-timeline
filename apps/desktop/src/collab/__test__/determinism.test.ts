import { afterAll, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import {
    firstDifference,
    HostPool,
    linesOf,
    REVERSE_UNORDERED,
    uploadOf,
    type Params,
} from "./harness";

/**
 * Determinism bugs the convergence fuzz found, each as a focused check: the same command on the
 * same show gives the same tables on a client that reads unordered rows forwards and one that
 * reads them backwards (`PRAGMA reverse_unordered_selects`, ADR 0026 §13).
 */

const pool = new HostPool();
afterAll(() => pool.close());

async function sameOnBoth(
    task: { id: string },
    commands: { id: string; params: Params }[],
) {
    const upload = uploadOf(getTempDotsPath(task));
    const hosts = [
        await pool.get("forwards", upload),
        await pool.get("backwards", upload, [REVERSE_UNORDERED]),
    ];
    for (const host of hosts) {
        await host.loadShow(upload);
        for (const command of commands) {
            const outcome = await host.runCommand({
                ...command,
                context: { basic: false },
            });
            expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
        }
    }
    const [forwards, backwards] = await Promise.all(hosts.map(linesOf));
    expect(firstDifference(forwards!, backwards!)).toBeNull();
}

betterSqliteTestWithProxy(
    "place_shape by section seats the same members on the same spots whatever order rows are read in",
    async ({ task, marchersAndPages: _ }) => {
        // Seed 20261221, 3 clients: the section's members came in table-scan order
        // (`getMarcherRowsIncludingItems` had no ORDER BY), so the recipe's rows differed
        await sameOnBoth(task, [
            {
                id: "placeShape",
                params: {
                    performers: { section: "Mellophone" },
                    when: { page: 2 },
                    shape: {
                        kind: "circle",
                        center: { x_steps: -20, y_steps: 40 },
                        radius_steps: 6,
                        rotation_degrees: -6,
                    },
                },
            },
        ]);
    },
);
