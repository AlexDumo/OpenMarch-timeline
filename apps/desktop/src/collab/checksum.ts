import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

/**
 * The show's checksum for collaborative sessions (ADR 0026 §8): SHA-256, hex, over the authored
 * tables, `sqlite_sequence`, `user_version`, and the top group and row count of the undo and redo
 * stacks. Two clients with the same checksum have the same show, as far as any command can read.
 *
 * It reads through `SqlReader`, a "run SQL, get rows" seam, so the same code hashes the app's
 * show (drizzle's sqlite-proxy, `readerFromDbConnection`) and a raw node:sqlite database (the
 * headless harness, `readerFromSqlite`). These lists are part of the session's pinned app version:
 * every client in a session runs the same ones.
 */

/**
 * Tables never hashed: history and its bookkeeping (each client's own), the change log (drained
 * in every write), caches derived from other tables or from the GPU, migration records, and the
 * workspace's view state, which is written outside history and never by a command
 * (docs/collaboration/research/determinism-audit.md §1). `sqlite_*` tables are left out by name;
 * `sqlite_sequence` is hashed on its own.
 */
export const CHECKSUM_EXCLUDED_TABLES: ReadonlySet<string> = new Set([
    "history_undo",
    "history_redo",
    "history_stats",
    "timeline_change_log",
    "__drizzle_migrations",
    "performer_figures",
    "workspace_settings",
    "view3d_cameras",
]);

/** Columns never hashed in any table: clocks, never read by a command (audit §2.1) */
export const CHECKSUM_EXCLUDED_COLUMNS: ReadonlySet<string> = new Set([
    "created_at",
    "updated_at",
]);

/** Columns never hashed in one table: per-person UI state and platform paths (audit §1, §9) */
export const CHECKSUM_EXCLUDED_TABLE_COLUMNS: Readonly<
    Record<string, ReadonlySet<string>>
> = {
    audio_files: new Set(["selected", "path"]),
};

/** Runs one read-only SQL statement and returns its rows, each as its values in select order */
export interface SqlReader {
    all(sql: string): Promise<readonly (readonly unknown[])[]>;
}

const rowValues = (row: unknown): readonly unknown[] =>
    Array.isArray(row)
        ? row
        : row && typeof row === "object"
          ? Object.values(row)
          : [row];

/**
 * A reader over a drizzle connection (the app's sqlite-proxy, or any drizzle SQLite database).
 * `sqlRaw` is drizzle's `sql.raw`, passed in so this file stays free of the app's db module.
 */
export function readerFromDrizzle(
    db: { all(query: unknown): Promise<unknown[]> | unknown[] },
    sqlRaw: (text: string) => unknown,
): SqlReader {
    return {
        all: async (text) => (await db.all(sqlRaw(text))).map(rowValues),
    };
}

/** A reader over a raw SQLite connection with prepared statements (node:sqlite's DatabaseSync) */
export function readerFromSqlite(db: {
    prepare(sql: string): { all(): unknown[] };
}): SqlReader {
    return {
        all: (text) => Promise.resolve(db.prepare(text).all().map(rowValues)),
    };
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const quoteText = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * One value as text with its SQLite type: integers as SQLite writes them, reals as the shortest
 * decimal that round-trips (`-0` as `0`), blobs as hex, text as it is
 */
function typedValue(type: unknown, value: unknown): [string, string | null] {
    const kind = String(type);
    if (kind === "null" || value === null || value === undefined)
        return ["null", null];
    if (kind === "real") {
        const n = typeof value === "number" ? value : Number(value);
        return ["real", Object.is(n, -0) ? "0" : String(n)];
    }
    return [kind, String(value)];
}

interface TableShape {
    readonly name: string;
    readonly columns: readonly string[];
    readonly orderBy: string;
}

async function tableShape(
    reader: SqlReader,
    name: string,
): Promise<TableShape> {
    const info = await reader.all(
        `SELECT name, pk FROM pragma_table_info(${quoteText(name)}) ORDER BY cid`,
    );
    const excludedHere = CHECKSUM_EXCLUDED_TABLE_COLUMNS[name];
    const columns = info
        .map((row) => String(row[0]))
        .filter(
            (column) =>
                !CHECKSUM_EXCLUDED_COLUMNS.has(column) &&
                !excludedHere?.has(column),
        );
    const keys = info
        .filter((row) => Number(row[1]) > 0)
        .sort((a, b) => Number(a[1]) - Number(b[1]))
        .map((row) => quoteIdent(String(row[0])));
    // No declared key: rowid order (every table here has one; WITHOUT ROWID tables have a key)
    return {
        name,
        columns,
        orderBy: keys.length > 0 ? keys.join(", ") : "rowid",
    };
}

/** The tables the checksum covers, in name order */
export async function checksumTables(reader: SqlReader): Promise<string[]> {
    const rows = await reader.all(
        "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
    );
    return rows
        .map((row) => String(row[0]))
        .filter(
            (name) =>
                !name.startsWith("sqlite_") &&
                !CHECKSUM_EXCLUDED_TABLES.has(name),
        )
        .sort();
}

async function tableExists(reader: SqlReader, name: string) {
    return (
        (
            await reader.all(
                `SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ${quoteText(name)}`,
            )
        ).length > 0
    );
}

export interface ChecksumOptions {
    /**
     * Whether the undo and redo stacks are hashed (default: yes). A session that sends row
     * changes leaves them out: each client's history is its own there (`contract.ts`,
     * `captureStart`), so only the show's own tables, id counters and version are compared.
     */
    readonly history?: boolean;
}

/**
 * Every hashed line of the show, in order: for each authored table a header and its rows, then
 * `sqlite_sequence`, `user_version` and the history stacks. `checksum` hashes exactly these; a
 * test compares them to say which table two clients disagree on.
 */
export async function* checksumLines(
    reader: SqlReader,
    { history = true }: ChecksumOptions = {},
): AsyncGenerator<string> {
    for (const name of await checksumTables(reader)) {
        const shape = await tableShape(reader, name);
        yield `table ${JSON.stringify(name)} ${JSON.stringify(shape.columns)}\n`;
        if (shape.columns.length === 0) continue;
        const select = shape.columns
            .map((column, i) => {
                const c = quoteIdent(column);
                return `typeof(${c}) AS t${i}, CASE typeof(${c}) WHEN 'blob' THEN hex(${c}) WHEN 'integer' THEN CAST(${c} AS TEXT) ELSE ${c} END AS v${i}`;
            })
            .join(", ");
        const rows = await reader.all(
            `SELECT ${select} FROM ${quoteIdent(name)} ORDER BY ${shape.orderBy}`,
        );
        for (const row of rows) {
            const values: [string, string | null][] = [];
            for (let i = 0; i < shape.columns.length; i++)
                values.push(typedValue(row[2 * i], row[2 * i + 1]));
            yield `${JSON.stringify(values)}\n`;
        }
    }
    if (await tableExists(reader, "sqlite_sequence")) {
        yield "sqlite_sequence\n";
        for (const row of await reader.all(
            "SELECT name, CAST(seq AS TEXT) FROM sqlite_sequence ORDER BY name",
        ))
            yield `${JSON.stringify([String(row[0]), String(row[1])])}\n`;
    }
    const version = await reader.all("PRAGMA user_version");
    yield `user_version ${String(version[0]?.[0] ?? 0)}\n`;
    if (!history) return;
    for (const stack of ["history_undo", "history_redo"]) {
        if (!(await tableExists(reader, stack))) {
            yield `${stack} none\n`;
            continue;
        }
        const [row] = await reader.all(
            `SELECT MAX(history_group), COUNT(*) FROM ${stack}`,
        );
        yield `${stack} ${JSON.stringify([row?.[0] ?? null, Number(row?.[1] ?? 0)])}\n`;
    }
}

/** ADR 0026 §8: the show's state checksum, hex SHA-256 */
export async function checksum(
    reader: SqlReader,
    options: ChecksumOptions = {},
): Promise<string> {
    const hash = sha256.create();
    const encoder = new TextEncoder();
    for await (const line of checksumLines(reader, options))
        hash.update(encoder.encode(line));
    return bytesToHex(hash.digest());
}

/** A file's byte hash for transport (ADR 0026 §1): hex SHA-256 of its bytes */
export function byteHash(bytes: Uint8Array): string {
    return bytesToHex(sha256(bytes));
}
