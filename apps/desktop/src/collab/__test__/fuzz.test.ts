/* eslint-disable max-lines-per-function */
import { afterAll, afterEach, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import { fuzzShow, FUZZ_COMMANDS, randomCommand, Rng } from "./fuzzCommands";
import {
    assertConverged,
    firstDivergingEntry,
    Harness,
    HostPool,
    replaceWrite,
    report,
    REVERSE_UNORDERED,
    showInfo,
    uploadOf,
    type Client,
} from "./harness";

/**
 * The convergence fuzz (ADR 0026 Verification): two, then three headless clients against the
 * in-memory referee, driven by a seeded generator through random orderings of registry
 * commands with valid parameters drawn from each client's show, undo and redo, held-back delivery
 * (reorders), dropped sockets and reconnects, referee ticks (snapshots), whole-show replaces and a
 * late joiner. Client B reads unordered rows backwards. After every run (and at quiet moments in
 * it) every client must have the same show: checksum, tables, history stacks and resolved
 * positions at every page boundary.
 *
 * COLLAB_FUZZ_SEED picks the first seed (each run adds one), COLLAB_FUZZ_RUNS how many runs per
 * client count (default 1) and COLLAB_FUZZ_STEPS how many steps a run takes (default 120). A
 * failure names its seed. The seed fixes every choice; the interleaving of the clients' async
 * work can still vary a little between runs of one seed.
 */

const SEED = Number(process.env.COLLAB_FUZZ_SEED ?? 20261221);
const RUNS = Number(process.env.COLLAB_FUZZ_RUNS ?? 1);
const STEPS = Number(process.env.COLLAB_FUZZ_STEPS ?? 120);

const pool = new HostPool();
let harness: Harness | null = null;

interface CommandStats {
    drawn: number;
    applied: number;
    noop: number;
    blocked: number;
    failed: number;
    ordered: number;
    reasons: Record<string, number>;
}
const coverage = new Map<string, CommandStats>();
const statsOf = (id: string) => {
    let s = coverage.get(id);
    if (!s) {
        s = {
            drawn: 0,
            applied: 0,
            noop: 0,
            blocked: 0,
            failed: 0,
            ordered: 0,
            reasons: {},
        };
        coverage.set(id, s);
    }
    return s;
};

afterEach(() => {
    harness?.leaveAll();
    harness = null;
});

afterAll(async () => {
    await pool.close();
    const lines = FUZZ_COMMANDS.map((id) => {
        const s = coverage.get(id);
        if (!s) return `  ${id}: never drawn`;
        const reasons = Object.entries(s.reasons)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([r, n]) => `${r}×${n}`)
            .join(", ");
        return `  ${id}: drawn ${s.drawn}, applied ${s.applied}, ordered ${s.ordered}, noop ${s.noop}${reasons ? ` (${reasons})` : ""}, blocked ${s.blocked}, failed ${s.failed}`;
    });
    report(`fuzz coverage:\n${lines.join("\n")}`);
});

/**
 * Snapshots the referee trusted: promoted when a checksum corroborated one already uploaded
 * (`snapshot_accepted`), or at upload when a checksum already had (`snapshot_uploaded`, accepted)
 */
const acceptedSnapshots = (h: Harness) =>
    h.eventsOf("snapshot_accepted").length +
    h
        .eventsOf("snapshot_uploaded")
        .filter((e) => e.detail?.outcome === "accepted").length;

/** Counts a drawn command and what came of it */
async function tallyOutcome(
    id: string,
    outcome: ReturnType<Harness["clients"][number]["engine"]["submitCommand"]>,
): Promise<void> {
    const stats = statsOf(id);
    stats.drawn++;
    const result = await outcome;
    stats[result.kind]++;
    const reason =
        result.kind === "noop" || result.kind === "blocked"
            ? result.reason
            : result.kind === "failed"
              ? String(result.error)
              : null;
    if (reason !== null)
        stats.reasons[reason] = (stats.reasons[reason] ?? 0) + 1;
}

const hostFor = (name: string, show: Uint8Array) =>
    pool.get(name, show, name === "B" ? [REVERSE_UNORDERED] : []);

async function fuzzRun(upload: Uint8Array, seed: number, clientCount: 2 | 3) {
    const rng = new Rng(seed);
    const h = await Harness.create(upload);
    harness = h;
    const names = clientCount === 2 ? ["A", "B"] : ["A", "B", "C"];
    const lateName = clientCount === 2 ? "C" : "D";
    for (const name of names) await h.join(name, await hostFor(name, upload));
    const lateAt = rng.int(Math.floor(STEPS / 3), Math.floor((2 * STEPS) / 3));
    const releaseAt = new Map<Client, number>();
    const tally: Record<string, number> = {};
    const count = (key: string) => (tally[key] = (tally[key] ?? 0) + 1);
    let serial = 0;
    let checks = 0;

    const releaseAll = () => {
        for (const client of h.clients) {
            client.up.release();
            client.down.release();
        }
        releaseAt.clear();
    };
    const live = () =>
        h.clients.filter((c) => c.engine.status().phase !== "ended");

    for (let step = 0; step < STEPS; step++) {
        for (const [client, at] of [...releaseAt])
            if (at <= step) {
                client.up.release();
                client.down.release();
                releaseAt.delete(client);
            }
        if (step === lateAt) {
            await h.join(lateName, await hostFor(lateName, upload));
            count("late join");
        }
        // A client uploads a snapshot only when it confirms the asked checkpoint with none of its
        // own edits applied (§7). Under constant contention that almost never happens, so a few
        // entries short of an asked checkpoint the session goes quiet: one person at a time.
        const asked = h.pendingSnapshotSeq();
        if (asked !== null && asked - h.head() <= 4 && asked > h.head()) {
            releaseAll();
            await h.settled();
            for (let tries = 0; h.head() < asked && tries < 16; tries++) {
                const client = rng.pick(live());
                const show = fuzzShow(await showInfo(client.host), client.host);
                const command = randomCommand(rng, show, ++serial);
                if (!command) continue;
                await tallyOutcome(
                    command.id,
                    client.engine.submitCommand({
                        id: command.id,
                        params: command.params,
                        context: { basic: false },
                    }),
                );
                await h.settled();
            }
            count("quiet to checkpoint");
        }
        const r = rng.next();
        if (r < 0.55) {
            // One to all clients edit at once, each from its own show as it is now
            const actors = rng.some(live(), rng.int(1, live().length));
            const runs: Promise<void>[] = [];
            for (const client of actors) {
                const show = fuzzShow(await showInfo(client.host), client.host);
                const command = randomCommand(rng, show, ++serial);
                if (!command) continue;
                runs.push(
                    tallyOutcome(
                        command.id,
                        client.engine.submitCommand({
                            id: command.id,
                            params: command.params,
                            context: { basic: rng.chance(0.15) },
                        }),
                    ),
                );
            }
            await Promise.all(runs);
            count("commands");
        } else if (r < 0.63) {
            const client = rng.pick(live());
            if (rng.chance(0.65)) await client.engine.undo();
            else await client.engine.redo();
            count("undo/redo");
        } else if (r < 0.72) {
            // Hold a client's incoming messages (and maybe its outgoing ones) for a few steps
            const client = rng.pick(live());
            client.down.hold();
            if (rng.chance(0.4)) client.up.hold();
            releaseAt.set(client, step + rng.int(1, 4));
            count("hold");
        } else if (r < 0.76) {
            const client = rng.pick(live());
            if (client.engine.status().phase === "live") {
                client.transport().drop();
                client.up.release();
                client.down.release();
                releaseAt.delete(client);
                count("drop");
            }
        } else if (r < 0.82) {
            h.tick(31_000);
            count("tick");
        } else if (r < 0.86) {
            const client = rng.pick(live());
            const show = await showInfo(client.host);
            const id = rng.pick(show.marchers);
            const statements = [
                `UPDATE marchers SET notes = 'replaced ${++serial}' WHERE id = ${id}`,
            ];
            if (rng.chance(0.5))
                statements.push(
                    `UPDATE timeline_slot_destinations SET x = x + ${rng.int(1, 8)} WHERE id = (SELECT id FROM timeline_slot_destinations ORDER BY id LIMIT 1 OFFSET ${rng.int(0, 40)})`,
                );
            try {
                await replaceWrite(client, statements);
                count("replace sent");
            } catch {
                count("replace blocked");
            }
        } else {
            releaseAll();
            await h.settled();
            if (rng.chance(0.5)) {
                await assertConverged(
                    h,
                    h.clients,
                    `seed ${seed}, step ${step}`,
                );
                checks++;
            }
            count("settle");
        }
        // Snapshot requests come at checkpoints: let time pass now and then
        if (rng.chance(0.05)) h.tick(11_000);
    }
    releaseAll();
    const state = await assertConverged(h, h.clients, `seed ${seed}, end`);
    checks++;

    // Which entries were ordered, by command
    for (const entry of h.entries())
        if (entry.entry.kind === "command")
            statsOf(entry.entry.command.id).ordered++;
        else count(`ordered ${entry.entry.kind}`);
    // The row-id question: the same new rows got the same ids everywhere (the dumps hold every
    // id; here a sample, per client)
    const maxIds = h.clients.map((c) =>
        [
            "marchers",
            "pages",
            "timeline_transitions",
            "timeline_shape_recipes",
            "cues",
            "tags",
        ]
            .map((table) => {
                const row = c.host.file.raw
                    .prepare(
                        `SELECT MAX(id) AS id, COUNT(*) AS n FROM ${table}`,
                    )
                    .get() as { id: number | null; n: number };
                return `${table} ${row.id}/${row.n}`;
            })
            .join(", "),
    );
    expect(new Set(maxIds).size).toBe(1);
    report(
        `fuzz seed ${seed}, ${clientCount} clients (+ late ${lateName} at step ${lateAt}): head ${h.head()}, ${checks} convergence checks, steps ${JSON.stringify(tally)}, notices ${JSON.stringify(h.noticeCounts())}, snapshots requested ${h.eventsOf("snapshot_requested").length} accepted ${acceptedSnapshots(h)}, max id/count ${maxIds[0]}, positions ${state.positions.length}`,
    );
}

([2, 3] as const).forEach((clientCount) =>
    betterSqliteTestWithProxy(
        `fuzz: ${clientCount} clients (+ a late joiner), ${RUNS} run(s) from seed ${SEED}`,
        async ({ task, marchersAndPages: _ }) => {
            const upload = uploadOf(getTempDotsPath(task));
            for (let i = 0; i < RUNS; i++) {
                const seed = SEED + i;
                try {
                    await fuzzRun(upload, seed, clientCount);
                } catch (error) {
                    report(
                        `fuzz FAILED: rerun with COLLAB_FUZZ_SEED=${seed} -t "${clientCount} clients"`,
                    );
                    // Which entry two clients disagree after, replayed one at a time
                    if (harness && String(error).includes("Diverged"))
                        report(
                            `first diverging entry: ${await firstDivergingEntry(
                                harness,
                                upload,
                                await pool.get("X", upload),
                                await pool.get("Y", upload, [
                                    REVERSE_UNORDERED,
                                ]),
                            )}`,
                        );
                    throw error;
                } finally {
                    harness?.leaveAll();
                    harness = null;
                }
            }
        },
        // Each run takes some tens of seconds
        600_000,
    ),
);
