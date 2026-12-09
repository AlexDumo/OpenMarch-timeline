import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { forgetPerformerDetails } from "../privacy";

const DEMO = path.join(__dirname, "../../public/demos/part1-demo.dots");

describe("forgetPerformerDetails", () => {
    let dir: string | null = null;
    afterEach(() => {
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
        dir = null;
    });

    it("blanks every performer's name, year and notes, and the undo history", () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "embed-privacy-"));
        const file = path.join(dir, "show.dots");
        fs.copyFileSync(DEMO, file);
        const db = new DatabaseSync(file);
        try {
            db.exec(
                "UPDATE marchers SET name = 'Jamie Doe', year = 'Senior', notes = 'Allergic to peanuts'",
            );
            const before = db
                .prepare(
                    "SELECT drill_prefix, drill_order FROM marchers ORDER BY id",
                )
                .all();
            forgetPerformerDetails((sql) => db.exec(sql));
            expect(
                db
                    .prepare(
                        "SELECT COUNT(*) AS n FROM marchers WHERE name IS NOT NULL OR year IS NOT NULL OR notes IS NOT NULL",
                    )
                    .get(),
            ).toEqual({ n: 0 });
            // Drill numbers stay
            expect(
                db
                    .prepare(
                        "SELECT drill_prefix, drill_order FROM marchers ORDER BY id",
                    )
                    .all(),
            ).toEqual(before);
            expect(
                db.prepare("SELECT COUNT(*) AS n FROM history_undo").get(),
            ).toEqual({ n: 0 });
        } finally {
            db.close();
        }
    });

    it("doesn't need the undo tables", () => {
        const ran: string[] = [];
        forgetPerformerDetails((sql) => {
            if (sql.includes("history")) throw new Error("no such table");
            ran.push(sql);
        });
        expect(ran).toHaveLength(1);
    });
});
