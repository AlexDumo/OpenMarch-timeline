// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import initSqlJs from "sql.js";
import journal from "../../electron/database/migrations/meta/_journal.json";
import { migrate } from "../migrate";

const demosDir = path.join(__dirname, "../public/demos");
const demos = fs.readdirSync(demosDir).filter((f) => f.endsWith(".dots"));

describe("web preview migration of the bundled demos", () => {
    it("ships at least one demo", () => {
        expect(demos.length).toBeGreaterThan(0);
    });

    it.each(demos)(
        "%s opens and reaches the newest migration",
        async (name) => {
            const SQL = await initSqlJs();
            const db = new SQL.Database(
                new Uint8Array(fs.readFileSync(path.join(demosDir, name))),
            );
            const rowCounts = () =>
                [
                    "timeline_transitions",
                    "timeline_assignments",
                    "timeline_slot_destinations",
                ].map(
                    (table) =>
                        db.exec(`SELECT count(*) FROM ${table}`)[0]!
                            .values[0]![0],
                );
            try {
                const before = rowCounts();
                // A demo saved by a build before the collapsed migration would
                // replay it and fail with "table ... already exists"; one saved
                // before 0033 would fail to rename its rebuilt
                // `timeline_transitions` while the triggers named the old one
                expect(() => migrate(db)).not.toThrow();
                expect(rowCounts()).toEqual(before);
                const newest = db.exec(
                    "SELECT MAX(created_at) FROM __drizzle_migrations",
                )[0]!.values[0]![0];
                expect(newest).toBe(
                    Math.max(...journal.entries.map((e) => e.when)),
                );
            } finally {
                db.close();
            }
        },
    );
});
