/* eslint-disable max-lines-per-function */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sql } from "drizzle-orm";
import {
    createInMemoryReferee,
    type InMemoryReferee,
    type SessionLogEvent,
} from "@openmarch/collab";
import {
    checksum,
    checksumLines,
    CHECKSUM_EXCLUDED_COLUMNS,
    CHECKSUM_EXCLUDED_TABLES,
    readerFromSqlite,
} from "../checksum";
import type { CollabNotice } from "../engine/contract";
import { CollabEngine } from "../engine/engine";
import type { HeadlessHost } from "../headless/headlessHost";
import {
    inProcessTransport,
    type Deliver,
    type RefereePort,
} from "../headless/inProcessTransport";
import { createIsolatedClient } from "../headless/isolatedClient";
import { createRemoteSession, webSocketRefereePort } from "./webSocketPort";
import { memoryRefereePort } from "../headless/memoryRefereePort";

/**
 * The convergence harness (ADR 0026 Verification): headless clients, each with its own copy of
 * the app's modules and its own node:sqlite show, against the in-memory referee in this process.
 *
 * - `HostPool` makes each headless client once (a few seconds each) and reuses it across
 *   sessions: joining a session loads the session's snapshot over whatever show the host had.
 * - `Harness` is one session: the referee (with a clock the test moves), its clients, and the
 *   checks that every client ended with the same show.
 * - Each client's two directions go through a `Valve`, so a test can hold the referee's messages
 *   to one client (its submits are applied locally before anything is ordered: a reorder), or hold
 *   its submits, and release them later in order.
 */

/** A line for the run's summary: written past vitest's console capture, so `--silent` keeps it */
export function report(line: string): void {
    process.stderr.write(`[collab] ${line}\n`);
}

export const REVERSE_UNORDERED = "PRAGMA reverse_unordered_selects = ON";

/** A message pipe that can be shut: held messages are delivered in order on release */
export class Valve {
    private queue: (() => void)[] = [];
    held = false;

    readonly deliver: Deliver = (fn) => {
        if (this.held) this.queue.push(fn);
        else setTimeout(fn, 0);
    };

    hold(): void {
        this.held = true;
    }

    release(): void {
        this.held = false;
        const queued = this.queue;
        this.queue = [];
        for (const fn of queued) setTimeout(fn, 0);
    }

    get waiting(): number {
        return this.queue.length;
    }
}

/** The headless clients of one test file, made once and reused by every session */
export class HostPool {
    private readonly hosts = new Map<string, Promise<HeadlessHost>>();
    readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), "openmarch-collab-"));

    /**
     * The host called `name`, made on first use with these pragmas over `show` (any show: joining
     * a session replaces it with the session's snapshot)
     */
    get(
        name: string,
        show: Uint8Array,
        pragmas: readonly string[] = [],
        { rowChanges = false }: { rowChanges?: boolean } = {},
    ): Promise<HeadlessHost> {
        let host = this.hosts.get(name);
        if (!host) {
            const file = path.join(this.dir, `${name}.dots`);
            fs.writeFileSync(file, show);
            host = createIsolatedClient(file, { pragmas, rowChanges });
            this.hosts.set(name, host);
        }
        return host;
    }

    async close(): Promise<void> {
        for (const host of this.hosts.values()) (await host).close();
        this.hosts.clear();
        fs.rmSync(this.dir, { recursive: true, force: true });
    }
}

/** The uploaded show (ADR 0026 §3): the fixture with its undo and redo history cleared */
export function uploadOf(fixture: string): Uint8Array {
    const work = `${fixture}.upload-${Math.random().toString(36).slice(2)}`;
    fs.copyFileSync(fixture, work);
    const db = new DatabaseSync(work);
    db.exec("DELETE FROM history_undo; DELETE FROM history_redo;");
    const out = `${work}.vacuum`;
    db.exec(`VACUUM INTO '${out}'`);
    db.close();
    const bytes = new Uint8Array(fs.readFileSync(out));
    fs.rmSync(out);
    fs.rmSync(work);
    return bytes;
}

export async function bytesChecksum(
    bytes: Uint8Array,
    options: { history?: boolean } = {},
): Promise<string> {
    const file = path.join(
        os.tmpdir(),
        `openmarch-sum-${process.pid}-${Math.random().toString(36).slice(2)}.dots`,
    );
    fs.writeFileSync(file, bytes);
    const db = new DatabaseSync(file);
    try {
        return await checksum(readerFromSqlite(db), options);
    } finally {
        db.close();
        fs.rmSync(file);
    }
}

export interface Client {
    readonly name: string;
    readonly host: HeadlessHost;
    readonly engine: CollabEngine;
    readonly notices: CollabNotice[];
    /** Client → referee */
    readonly up: Valve;
    /** Referee → client (and the socket's close) */
    readonly down: Valve;
    /** Every message this client sent, in order, across reconnects */
    readonly sent: unknown[];
    /** The socket now open (a new one after each reconnect) */
    transport(): ReturnType<typeof inProcessTransport>;
    /** The log lines the engine wrote */
    readonly log: string[];
}

export type Params = Record<string, unknown>;

/** Runs a command as the person in Expert (the entry's context says so to every client) */
export const run = (
    client: Client,
    id: string,
    params: Params,
    basic = false,
) => client.engine.submitCommand({ id, params, context: { basic } });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One session on the in-memory referee, and its clients */
export class Harness {
    now = 1_000_000;
    readonly events: SessionLogEvent[] = [];
    readonly referee: InMemoryReferee;
    readonly clients: Client[] = [];
    sessionId = "";
    token = "";
    port!: RefereePort;

    private constructor() {
        this.referee = createInMemoryReferee({
            clock: () => this.now,
            onLog: (event) => this.events.push(event),
        });
    }

    static async create(
        upload: Uint8Array,
        /** `history: false` for a session of clients that send row changes */
        checksumOptions: { history?: boolean } = {},
    ): Promise<Harness> {
        const harness = new Harness();
        const { sessionId, token } = await harness.referee.createSession(
            upload,
            {
                appVersion: "test",
                fileVersion: "test",
                showName: "Show",
                checksum: await bytesChecksum(upload, checksumOptions),
            },
        );
        harness.sessionId = sessionId;
        harness.token = token;
        harness.port = memoryRefereePort(harness.referee, sessionId, token);
        return harness;
    }

    /**
     * A session on the referee at `origin` (`wrangler dev`, the Node server) instead of the
     * in-memory one. The harness can't see inside it: its head is the newest any client has heard
     * of, it has no log events, and `tick`, `entries` and snapshot checks aren't available.
     */
    static async remote(
        origin: string,
        upload: Uint8Array,
        checksumOptions: { history?: boolean } = {},
    ): Promise<Harness> {
        const harness = new Harness();
        const { sessionId, token } = await createRemoteSession(
            origin,
            upload,
            await bytesChecksum(upload, checksumOptions),
        );
        harness.sessionId = sessionId;
        harness.token = token;
        harness.port = webSocketRefereePort(origin, sessionId, token);
        harness.isRemote = true;
        return harness;
    }

    private isRemote = false;

    /** The referee's head */
    head(): number {
        if (this.isRemote)
            return Math.max(
                0,
                ...this.clients.map((c) => c.engine.status().head),
            );
        return this.referee.getStore(this.sessionId)!.getMeta()!.head;
    }

    /**
     * A client joins with `host` (its show is replaced by the session's). Every write that isn't a
     * command is refused in its app, except the harness's own `harnessReplace` writes, which go to
     * the session as a replace (ADR 0026 §9).
     */
    async join(
        name: string,
        host: HeadlessHost,
        { role }: { role?: "edit" | "watch" } = {},
    ): Promise<Client> {
        const up = new Valve();
        const down = new Valve();
        const notices: CollabNotice[] = [];
        const sent: unknown[] = [];
        const log: string[] = [];
        let current: ReturnType<typeof inProcessTransport> | null = null;
        const engine = new CollabEngine({
            host,
            clientId: name,
            user: { name },
            ...(role ? { role } : {}),
            appVersion: "test",
            fileVersion: "test",
            reconnectDelaysMs: [5],
            connect: () => {
                const transport = inProcessTransport(this.port, {
                    clientId: name,
                    deliver: up.deliver,
                    deliverDown: down.deliver,
                });
                current = transport;
                return {
                    ...transport,
                    send(message: unknown) {
                        sent.push(message);
                        transport.send(message);
                    },
                };
            },
            log: (message, detail) =>
                log.push(
                    `${message}${detail === undefined ? "" : ` ${String(detail instanceof Error ? (detail.stack ?? detail.message) : JSON.stringify(detail))}`}`,
                ),
        });
        engine.onNotice((n) => notices.push(n));
        host.modules.setSessionWriteGate({
            // Without row changes only the harness's own replace may write; with them every
            // write travels (the app's policy keeps its "block" rows; the harness has none)
            policy: (funcName) =>
                host.captureStart || funcName === "harnessReplace"
                    ? "replace"
                    : "block",
            submitReplace: (write) => engine.submitReplace(write),
            // A host that sends row changes: every write travels as its changes
            ...(host.captureStart
                ? {
                      submitEdit: (
                          write: () => Promise<void>,
                          funcName: string,
                      ) => engine.submitEdit(write, funcName),
                  }
                : {}),
        });
        const client: Client = {
            name,
            host,
            engine,
            notices,
            up,
            down,
            sent,
            log,
            transport: () => current!,
        };
        this.clients.push(client);
        await engine.start();
        return client;
    }

    /** Ends every client's session; their hosts stay for the next one */
    leaveAll(): void {
        for (const client of this.clients) {
            client.up.release();
            client.down.release();
            client.engine.leave();
            client.host.modules.setSessionWriteGate(null);
        }
    }

    /** Moves the referee's clock on and runs its time-based tasks (snapshot requests, heads) */
    tick(ms: number): void {
        this.now += ms;
        this.referee.tick(this.sessionId);
    }

    /**
     * Every client (all, unless named) live, nothing pending, at the referee's head, twice in a
     * row. Releases nothing: hold no valve when calling it.
     */
    async settled(clients: Client[] = this.clients, timeoutMs = 60_000) {
        let calm = 0;
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const ended = clients.find(
                ({ engine }) => engine.status().phase === "ended",
            );
            if (ended)
                throw new Error(
                    `${ended.name}'s session ended (${ended.engine.status().endedBecause}):\n  ${ended.log.slice(-6).join("\n  ")}`,
                );
            const head = this.head();
            const ok = clients.every(({ engine }) => {
                const s = engine.status();
                return (
                    s.confirmed === head &&
                    s.pending === 0 &&
                    s.phase === "live" &&
                    engine.debugState().rerunQueue === 0
                );
            });
            if (ok) {
                if (++calm === 3) return;
            } else calm = 0;
            await wait(10);
        }
        throw new Error(
            `Clients didn't settle at head ${this.head()}: ${clients
                .map(
                    ({ name, engine, log }) =>
                        `${name} ${JSON.stringify(engine.status())} ${JSON.stringify(engine.debugState())}\n  ${log.slice(-5).join("\n  ")}`,
                )
                .join("\n")}`,
        );
    }

    /** Waits until `predicate` holds (polling) */
    async until(predicate: () => boolean, what: string, timeoutMs = 30_000) {
        const deadline = Date.now() + timeoutMs;
        while (!predicate()) {
            if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
            await wait(5);
        }
    }

    /** The referee's log as it keeps it now (from its older kept snapshot on) */
    entries() {
        return this.referee
            .getStore(this.sessionId)!
            .getEntriesFrom(1, Number.MAX_SAFE_INTEGER);
    }

    /** Whether the referee has (and trusts) a snapshot at `seq` */
    hasSnapshot(seq: number): Promise<boolean> {
        return this.referee.getSnapshot(this.sessionId, this.token, seq).then(
            () => true,
            () => false,
        );
    }

    /** The checkpoint seq the referee has asked a client to snapshot at, if any */
    pendingSnapshotSeq(): number | null {
        return (
            this.referee.getStore(this.sessionId)!.getMeta()
                ?.pendingSnapshotRequest?.seq ?? null
        );
    }

    /** The referee's log events of one kind */
    eventsOf(event: string): SessionLogEvent[] {
        return this.events.filter((e) => e.event === event);
    }

    /** What each kind of notice the clients got, counted */
    noticeCounts(): Record<string, number> {
        const counts: Record<string, number> = {};
        for (const client of this.clients)
            for (const n of client.notices) {
                const key =
                    n.kind === "reloaded"
                        ? `reloaded:${n.because}`
                        : n.kind === "rejected"
                          ? `rejected:${n.code}`
                          : n.kind === "refused"
                            ? `refused:${n.reason}`
                            : `ended:${n.code}`;
                counts[key] = (counts[key] ?? 0) + 1;
            }
        return counts;
    }
}

/* ---------------------------------------------------------------------------------------------
 * What a client's show is, read four ways
 * ------------------------------------------------------------------------------------------- */

/** The show's hashed lines (ADR 0026 §8), read raw */
export async function linesOf(host: HeadlessHost): Promise<string[]> {
    const lines: string[] = [];
    // A host that sends row changes hashes no history (its own, not the session's)
    for await (const line of checksumLines(readerFromSqlite(host.file.raw), {
        history: !host.captureStart,
    }))
        lines.push(line);
    return lines;
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Every row of every table the checksum covers, read another way than the checksum does: in rowid
 * order (not key order), every column but the clocks (`audio_files`' per-person columns
 * included), reals with 17 significant digits (exact for a double), blobs as hex.
 */
export function fullDump(raw: DatabaseSync): string[] {
    const tables = (
        raw
            .prepare(
                "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .all() as { name: string }[]
    )
        .map((row) => row.name)
        .filter((name) => !CHECKSUM_EXCLUDED_TABLES.has(name));
    const out: string[] = [];
    for (const table of tables) {
        const columns = (
            raw
                .prepare(`SELECT name FROM pragma_table_info(?) ORDER BY cid`)
                .all(table) as { name: string }[]
        )
            .map((row) => row.name)
            .filter((c) => !CHECKSUM_EXCLUDED_COLUMNS.has(c));
        out.push(`## ${table} ${columns.join(",")}`);
        if (columns.length === 0) continue;
        const select = columns
            .map((c) => {
                const q = quoteIdent(c);
                return `CASE typeof(${q}) WHEN 'real' THEN 'r:' || printf('%.17g', ${q}) WHEN 'blob' THEN 'x:' || hex(${q}) ELSE quote(${q}) END`;
            })
            .join(" || '|' || ");
        const rows = raw
            .prepare(
                `SELECT rowid AS r, ${select} AS v FROM ${quoteIdent(table)} ORDER BY rowid`,
            )
            .all() as { r: number; v: string }[];
        for (const row of rows) out.push(`${row.r}: ${row.v}`);
    }
    return out;
}

const CLOCK_TEXT = /'\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?Z?'/g;

/**
 * The undo and redo stacks, group by group (their SQL with clock values blanked). Not part of the
 * checksum (only each stack's top group and size are), but undo replays them on every client.
 * Within a group the rows are sorted: one statement over several rows records them in the order
 * SQLite visited the rows, which `reverse_unordered_selects` turns around, and replaying a
 * group's statements (one per row) doesn't depend on their order across rows.
 */
export function historyDump(raw: DatabaseSync): string[] {
    const out: string[] = [];
    for (const stack of ["history_undo", "history_redo"]) {
        out.push(`## ${stack}`);
        const groups = new Map<number, string[]>();
        for (const row of raw
            .prepare(
                `SELECT history_group, sql FROM ${stack} ORDER BY sequence`,
            )
            .all() as { history_group: number; sql: string }[]) {
            const group = groups.get(row.history_group) ?? [];
            group.push(row.sql.replace(CLOCK_TEXT, "'<clock>'"));
            groups.set(row.history_group, group);
        }
        for (const [group, rows] of [...groups].sort((a, b) => a[0] - b[0]))
            for (const row of rows.sort()) out.push(`${group} ${row}`);
    }
    return out;
}

/** A double's exact bits, as hex */
function bits(n: number): string {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, n);
    return view.getBigUint64(0).toString(16).padStart(16, "0");
}

/**
 * Where this client's own resolver puts every performer at every page boundary (each page's first
 * beat and flag), exactly: one line per performer and beat, with the coordinates' bits.
 */
export async function positionsOf(host: HeadlessHost): Promise<string[]> {
    const { modules, db } = host;
    await modules.timelineResolverSettled();
    const resolver = modules.useTimelineResolverStore.getState().resolver;
    if (!resolver) throw new Error("No resolver");
    const { pages } = await modules.readShowTiming(db);
    const beats = new Set<number>([0]);
    for (const flag of modules.pageFlags(pages)) {
        beats.add(flag.flag);
        if (flag.range) beats.add(flag.range.start);
    }
    const sortedBeats = [...beats].sort((a, b) => a - b);
    const ids = [...resolver.marcherIds()].sort((a, b) => a - b);
    const out = [`beats ${sortedBeats.join(",")}`];
    for (const id of ids)
        for (const beat of sortedBeats) {
            const [x, y] = resolver.positionAt(id, beat);
            out.push(`${id}@${beat} ${bits(x)} ${bits(y)} (${x}, ${y})`);
        }
    return out;
}

export interface ClientState {
    readonly name: string;
    readonly checksum: string;
    readonly lines: string[];
    readonly dump: string[];
    readonly history: string[];
    readonly positions: string[];
}

/** One client's show read four ways, under its session lock */
export async function stateOf(client: Client): Promise<ClientState> {
    return client.engine.withLock(async () => ({
        name: client.name,
        checksum: await client.host.checksum(),
        lines: await linesOf(client.host),
        dump: fullDump(client.host.file.raw),
        history: historyDump(client.host.file.raw),
        positions: await positionsOf(client.host),
    }));
}

/** The first lines where two lists differ, with a little context */
export function firstDifference(
    a: readonly string[],
    b: readonly string[],
    context = 3,
): string | null {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++)
        if (a[i] !== b[i]) {
            const from = Math.max(0, i - context);
            const header = [...a.slice(0, i)]
                .reverse()
                .find(
                    (line) =>
                        line.startsWith("## ") || line.startsWith("table "),
                );
            return [
                `at line ${i} (of ${a.length} vs ${b.length})${header ? ` in ${header.trim()}` : ""}`,
                ...a.slice(from, i + context).map((l) => `  a| ${l.trimEnd()}`),
                ...b.slice(from, i + context).map((l) => `  b| ${l.trimEnd()}`),
            ].join("\n");
        }
    return null;
}

/**
 * Every client has the same show: the same checksum, the same hashed lines, the same rows read
 * another way, the same undo and redo stacks, and the same resolved positions at every page
 * boundary, bit for bit. Throws naming the first difference. Returns the first client's state.
 */
export async function assertConverged(
    harness: Harness,
    clients: Client[] = harness.clients,
    label = "",
    /** False for clients that send row changes: each one's undo history is its own */
    { history = true }: { history?: boolean } = {},
): Promise<ClientState> {
    await harness.settled(clients);
    const states: ClientState[] = [];
    for (const client of clients) states.push(await stateOf(client));
    const [first, ...rest] = states;
    const problems: string[] = [];
    for (const other of rest) {
        for (const key of ["lines", "dump", "history", "positions"] as const) {
            if (key === "history" && !history) continue;
            const diff = firstDifference(first![key], other[key]);
            if (diff)
                problems.push(
                    `${first!.name} vs ${other.name}: ${key} differ ${diff}`,
                );
        }
        if (other.checksum !== first!.checksum)
            problems.push(
                `${first!.name} vs ${other.name}: checksums ${first!.checksum} ≠ ${other.checksum}`,
            );
    }
    const mismatches = harness.eventsOf("checksum_mismatch");
    if (mismatches.length > 0)
        problems.push(
            `the referee saw checksum mismatches: ${JSON.stringify(mismatches)}`,
        );
    if (problems.length > 0)
        throw new Error(
            `Diverged${label ? ` (${label})` : ""}:\n${problems.join("\n")}`,
        );
    return first!;
}

/* ---------------------------------------------------------------------------------------------
 * Reading the show to pick parameters
 * ------------------------------------------------------------------------------------------- */

export interface PageInfo {
    readonly id: number;
    readonly counts: number;
    /** null for home */
    readonly range: { readonly start: number; readonly end: number } | null;
    readonly flag: number;
}

export interface ShowInfo {
    readonly marchers: number[];
    readonly props: number[];
    readonly pages: PageInfo[];
    readonly measures: number;
    readonly cues: number[];
    readonly tags: number[];
    readonly shapes: number[];
}

/** What a client's show has now, for picking parameters (read through its own modules) */
export async function showInfo(host: HeadlessHost): Promise<ShowInfo> {
    const raw = host.file.raw;
    const ids = (query: string) =>
        (raw.prepare(query).all() as { id: number }[]).map((r) => Number(r.id));
    const { pages } = await host.modules.readShowTiming(host.db);
    return {
        marchers: ids(
            "SELECT id FROM marchers WHERE id NOT IN (SELECT marcher_id FROM items) ORDER BY id",
        ),
        props: ids("SELECT marcher_id AS id FROM items ORDER BY marcher_id"),
        pages: host.modules.pageFlags(pages).map((flag) => ({
            id: flag.page.id,
            counts: flag.page.counts,
            range: flag.range,
            flag: flag.flag,
        })),
        measures: Number(
            (
                raw.prepare("SELECT COUNT(*) AS n FROM measures").get() as {
                    n: number;
                }
            ).n,
        ),
        cues: ids("SELECT id FROM cues ORDER BY id"),
        tags: ids("SELECT id FROM tags ORDER BY id"),
        shapes: ids("SELECT id FROM timeline_shape_recipes ORDER BY id"),
    };
}

/** A non-command write that goes to the session as a whole-show replace (ADR 0026 §9) */
export function replaceWrite(
    client: Client,
    statements: string[],
): Promise<unknown> {
    const { modules, db } = client.host;
    return modules.transactionWithHistory(db, "harnessReplace", async (tx) => {
        for (const statement of statements)
            await (tx as unknown as { run(q: unknown): Promise<unknown> }).run(
                sql.raw(statement),
            );
    });
}

/**
 * Finds the first entry of the session's log after which a plain client and one reading unordered
 * rows backwards differ: both load the uploaded show and run the log's entries one at a time, as
 * a catch-up would, comparing their hashed lines after each. For a divergence the fuzz found,
 * this names the command (and its parameters) to look at. Null when they never differ.
 */
export async function firstDivergingEntry(
    harness: Harness,
    upload: Uint8Array,
    plain: HeadlessHost,
    reversed: HeadlessHost,
): Promise<string | null> {
    const hosts = [plain, reversed];
    for (const host of hosts) {
        host.modules.setSessionWriteGate(null);
        await host.loadShow(upload);
    }
    for (const entry of harness.entries()) {
        const outcomes: string[] = [];
        for (const host of hosts) {
            const payload = entry.entry;
            let outcome: unknown;
            if (payload.kind === "command")
                outcome = await host.runCommand(payload.command);
            else if (payload.kind === "replace")
                outcome = await host.loadShow(
                    await harness.referee.getSnapshot(
                        harness.sessionId,
                        harness.token,
                        entry.seq,
                    ),
                );
            else
                outcome = await host.runHistory(
                    payload.kind,
                    payload.expectGroup,
                );
            outcomes.push(
                JSON.stringify(
                    outcome && typeof outcome === "object" && "kind" in outcome
                        ? (outcome as { kind: string }).kind
                        : outcome,
                ),
            );
        }
        const [a, b] = await Promise.all(hosts.map((h) => linesOf(h)));
        const diff = firstDifference(a!, b!);
        if (diff)
            return `entry ${entry.seq} (${outcomes.join(" / ")}): ${JSON.stringify(entry.entry)}\n${diff}`;
    }
    return null;
}
