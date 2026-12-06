// @vitest-environment node
/**
 * The embed's prepare step runs the app's open steps on the web editor's
 * SQLite stand-in: an OpenMarch 0.1.7 show (page era) and a fork build's
 * show (the web preview's demo) come out as current timeline files the host
 * opens without migrating.
 */
import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { DatabaseSync } from "node:sqlite";
import journal from "../../../electron/database/migrations/meta/_journal.json";
import { migrationsFolder } from "@om-electron/database/__test__/convertOnOpenFixtures";
import { prepareFile } from "../prepareFile";

const desktop = path.resolve(__dirname, "../../..");
const LAST_MIGRATION_MS = Math.max(...journal.entries.map((e) => e.when));

/** Opens the prepared bytes with node:sqlite, as a file. */
function inspect(bytes: Uint8Array) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "om-embed-prepare-"));
    const file = path.join(dir, "show.dots");
    fs.writeFileSync(file, bytes);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        const one = (sql: string) =>
            Object.values(db.prepare(sql).get() as object)[0] as number;
        return {
            userVersion: one("PRAGMA user_version"),
            lastMigrationMs: one(
                "SELECT MAX(created_at) FROM __drizzle_migrations",
            ),
            pages: one("SELECT COUNT(*) FROM pages"),
            marchers: one("SELECT COUNT(*) FROM marchers"),
            transitions: one("SELECT COUNT(*) FROM timeline_transitions"),
        };
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const read = (file: string) =>
    new Uint8Array(fs.readFileSync(path.join(desktop, file)));

describe("prepareFile", () => {
    it.each([
        [
            "an OpenMarch 0.1.7 show",
            "electron/database/__test__/v017-files/realistic.dots",
        ],
        ["a fork build's show", "view3d-web/public/demos/part1-demo.dots"],
    ])(
        "brings %s up to date",
        async (_name, file) => {
            const reply = await prepareFile(read(file), migrationsFolder);
            if (!reply.ok) throw new Error(`${reply.reason}: ${reply.detail}`);
            const facts = inspect(reply.bytes);
            expect(facts.userVersion).toBeGreaterThanOrEqual(8);
            expect(facts.lastMigrationMs).toBe(LAST_MIGRATION_MS);
            expect(facts.pages).toBeGreaterThan(1);
            expect(facts.marchers).toBeGreaterThan(0);
            expect(facts.transitions).toBeGreaterThan(0);
        },
        120_000,
    );

    it("refuses bytes that aren't a database", async () => {
        const reply = await prepareFile(
            new TextEncoder().encode("hello"),
            migrationsFolder,
        );
        expect(reply).toMatchObject({ ok: false, reason: "not-a-show" });
    });
});
