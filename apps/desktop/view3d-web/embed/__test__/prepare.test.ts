import { describe, expect, it } from "vitest";
import journal from "../../../electron/database/migrations/meta/_journal.json";
import { needsPreparing } from "../prepare";

const last = Math.max(...journal.entries.map((e) => e.when));

describe("needsPreparing", () => {
    it("leaves a current timeline file to the host", () => {
        expect(needsPreparing({ userVersion: 8, lastMigrationMs: last })).toBe(
            false,
        );
    });

    it.each([
        [
            "a page-era show (OpenMarch 0.1)",
            { userVersion: 7, lastMigrationMs: 1764733345489 },
        ],
        [
            "a parked floor-model file",
            { userVersion: 9, lastMigrationMs: last },
        ],
        ["a show too new to open", { userVersion: 99, lastMigrationMs: last }],
        [
            "a fork build's file",
            { userVersion: 8, lastMigrationMs: 1791826706300 },
        ],
        [
            "a file behind on migrations",
            { userVersion: 8, lastMigrationMs: last - 1 },
        ],
    ])("prepares %s", (_name, facts) => {
        expect(needsPreparing(facts)).toBe(true);
    });

    it("leaves a database without migrations to the host, which refuses it", () => {
        expect(needsPreparing({ userVersion: 0, lastMigrationMs: null })).toBe(
            false,
        );
    });
});
