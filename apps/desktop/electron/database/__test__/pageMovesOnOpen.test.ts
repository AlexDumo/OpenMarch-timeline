// @vitest-environment node
/**
 * Labelling an old file's page moves once on open (ADR 0012 §8.2, fork #1458): the two old guesses,
 * the layers worked out from the rule, and the marchers the open's notice names.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { getOrm } from "../db";
import { DrizzleMigrationService } from "../services/DrizzleMigrationService";
import { convertFileOnOpen } from "../convertOnOpen";
import { guessPageMoves, labelPageMovesOnOpen } from "../pageMovesOnOpen";
import { createResolver } from "@openmarch/core";
import { readPageGrid } from "@/db-functions/timelinePageGrid";
import { readTimelineTables } from "@/timeline/timelineRows";
import type { DbConnection } from "@/db-functions/types";
import { migrationsFolder } from "./convertOnOpenFixtures";
import {
    PAGE_MOVES_MIGRATION,
    rollBackMigrationsFrom,
} from "./migrationRollback";

describe("guessPageMoves", () => {
    const grid = {
        pages: [
            { id: 1, start: 0, end: 0 },
            { id: 2, start: 0, end: 8 },
            { id: 3, start: 8, end: 16 },
        ],
    } as Parameters<typeof guessPageMoves>[0];
    const span = (id: number, start: number, end: number) => ({
        id,
        start,
        end,
    });

    it("picks the oldest timeline over exactly a page's box", () => {
        const labels = guessPageMoves(grid, {
            timelines: [span(5, 0, 8), span(3, 0, 8)],
            transitions: [],
            assignments: [],
        });
        expect([...labels]).toEqual([[3, 2]]);
    });

    it("after a count-in, picks page 1's move over [1, its flag) too, as its box was drawn before #1757", () => {
        // Page 1 starts on beat 5: beats 1 to 4 are a count-in
        const countIn = {
            pages: [
                { id: 1, start: 0, end: 1 },
                { id: 2, start: 5, end: 9 },
                { id: 3, start: 9, end: 17 },
            ],
        } as Parameters<typeof guessPageMoves>[0];
        const labels = guessPageMoves(countIn, {
            timelines: [span(7, 1, 9), span(4, 1, 9), span(5, 1, 17)],
            transitions: [
                { ...span(17, 1, 9), timelineId: 7 },
                { ...span(14, 1, 9), timelineId: 4 },
                { ...span(15, 1, 17), timelineId: 5 },
            ],
            assignments: [
                { ...span(27, 1, 9), transitionId: 17, layer: 1 },
                { ...span(24, 1, 9), transitionId: 14, layer: 0 },
                { ...span(25, 1, 17), transitionId: 15, layer: 0 },
            ],
        });
        expect([...labels]).toEqual([[4, 2]]);
        // Without a count-in, [1, 9) is page 1's box anyway
        expect([
            ...guessPageMoves(
                {
                    pages: [
                        { id: 1, start: 0, end: 1 },
                        { id: 2, start: 1, end: 9 },
                    ],
                } as Parameters<typeof guessPageMoves>[0],
                {
                    timelines: [span(4, 1, 9)],
                    transitions: [],
                    assignments: [],
                },
            ),
        ]).toEqual([[4, 2]]);
    });

    it("picks a move inside one box whose rows are all at layer 0 over their whole transition", () => {
        const labels = guessPageMoves(grid, {
            timelines: [span(1, 8, 12), span(2, 10, 16)],
            transitions: [
                { ...span(11, 8, 12), timelineId: 1 },
                { ...span(12, 10, 16), timelineId: 2 },
            ],
            assignments: [
                { ...span(21, 8, 12), transitionId: 11, layer: 0 },
                { ...span(22, 10, 16), transitionId: 12, layer: 0 },
            ],
        });
        expect([...labels].sort()).toEqual([
            [1, 3],
            [2, 3],
        ]);
    });

    it("picks either guess: the box's oldest move and a later layer-0 move over it", () => {
        const labels = guessPageMoves(grid, {
            timelines: [span(1, 0, 8), span(2, 0, 8)],
            transitions: [
                { ...span(11, 0, 8), timelineId: 1 },
                { ...span(12, 0, 8), timelineId: 2 },
            ],
            assignments: [
                { ...span(21, 0, 8), transitionId: 11, layer: 0 },
                { ...span(22, 0, 8), transitionId: 12, layer: 0 },
            ],
        });
        expect([...labels].sort()).toEqual([
            [1, 2],
            [2, 2],
        ]);
    });

    it("leaves a move with a row above layer 0, a row over part of its transition, one across two boxes, and one with no transition", () => {
        const labels = guessPageMoves(grid, {
            timelines: [
                span(1, 2, 6),
                span(2, 2, 6),
                span(3, 4, 12),
                span(4, 2, 4),
            ],
            transitions: [
                { ...span(11, 2, 6), timelineId: 1 },
                { ...span(12, 2, 6), timelineId: 2 },
                { ...span(13, 4, 12), timelineId: 3 },
            ],
            assignments: [
                { ...span(21, 2, 6), transitionId: 11, layer: 1 },
                { ...span(22, 3, 6), transitionId: 12, layer: 0 },
                { ...span(23, 4, 12), transitionId: 13, layer: 0 },
            ],
        });
        expect([...labels]).toEqual([]);
    });
});

describe("labelPageMovesOnOpen", () => {
    let dir: string;
    let file: string;

    /** small.dots opened as the app opens it: converted, then every migration. */
    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-moves-"));
        file = path.join(dir, "small.dots");
        fs.copyFileSync(path.resolve(__dirname, "v017-files/small.dots"), file);
        let db = new DatabaseSync(file);
        const result = await convertFileOnOpen(
            file,
            db,
            migrationsFolder,
            { backupPath: "" },
            {
                backup: () => ({ ok: true, backupPath: "", userVersion: 7 }),
            },
        );
        expect(result.status).toBe("converted");
        db.close();
        db = new DatabaseSync(file);
        await new DrizzleMigrationService(
            getOrm(db),
            db,
        ).applyPendingMigrations(migrationsFolder);
        db.close();
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const count = (db: DatabaseSync, sql: string) =>
        Number((db.prepare(sql).get() as { n: number }).n);

    it("finds nothing to change in a converted file, and names no one", async () => {
        const db = new DatabaseSync(file);
        try {
            expect(
                count(db, "SELECT count(*) AS n FROM timeline_page_moves"),
            ).toBeGreaterThan(0);
            const report = await labelPageMovesOnOpen(getOrm(db), db);
            expect(report.labelled.size).toBeGreaterThan(0);
            expect(report.rowsRestacked).toBe(0);
            expect(report.changedMarchers).toEqual([]);
            expect(
                count(db, "SELECT count(*) AS n FROM timeline_stacking_notice"),
            ).toBe(0);
        } finally {
            db.close();
        }
    });

    it("re-stacks moves the rule ranks differently and names exactly the marchers whose playback changed", async () => {
        const db = new DatabaseSync(file);
        try {
            const grid = await readPageGrid(
                getOrm(db) as unknown as DbConnection,
            );
            const [p1, p2] = grid.pages
                .slice(1)
                .filter((p) => p.end - p.start >= 4);
            const run = (sql: string, ...args: (number | null)[]) =>
                Number(db.prepare(sql).run(...args).lastInsertRowid);
            const marcher = () =>
                run(
                    "INSERT INTO marchers (section, drill_prefix, drill_order) VALUES ('Brass', 'Z', ?)",
                    nextOrder++,
                );
            let nextOrder = 1;
            const move = (
                m: number,
                start: number,
                end: number,
                to: [number, number],
                layer: number,
                bulge: number | null = null,
            ) => {
                const timeline = run(
                    "INSERT INTO timelines (name, start_beat, end_beat) VALUES (NULL, ?, ?)",
                    start,
                    end,
                );
                const transition =
                    bulge === null
                        ? run(
                              "INSERT INTO timeline_transitions (timeline_id, path_style, order_mode, slot_count, start_beat, end_beat) VALUES (?, 'direct', 'inherit', 1, ?, ?)",
                              timeline,
                              start,
                              end,
                          )
                        : run(
                              `INSERT INTO timeline_transitions (timeline_id, path_style, path_params, order_mode, slot_count, start_beat, end_beat) VALUES (?, 'arc', '{"bulge":${bulge}}', 'inherit', 1, ?, ?)`,
                              timeline,
                              start,
                              end,
                          );
                run(
                    "INSERT INTO timeline_slot_destinations (transition_id, slot_index, x, y) VALUES (?, 0, ?, ?)",
                    transition,
                    to[0],
                    to[1],
                );
                run(
                    "INSERT INTO timeline_assignments (marcher_id, transition_id, slot_index, start_beat, end_beat, layer) VALUES (?, ?, 0, ?, ?, ?)",
                    m,
                    transition,
                    start,
                    end,
                    layer,
                );
            };
            // Two drawn moves with the earlier start on top: the rule plays the later start
            const flipped = marcher();
            move(flipped, p1!.start, p2!.end, [80, 10], 2);
            move(flipped, p1!.start + 2, p1!.end, [10, 60], 1);
            // Two drawn moves already in the rule's order: nothing changes
            const kept = marcher();
            move(kept, p1!.start, p2!.end, [90, 20], 1);
            move(kept, p1!.start + 2, p1!.end, [20, 70], 2);
            // An arc over two counts on top of a direct move over its second count to the same
            // spot: they meet on every count, but halfway through the second the arc is off the
            // line, so playback changes between counts
            const curved = marcher();
            const s = p1!.start;
            move(curved, s, s + 2, [40, 40], 2, 0.5);
            move(curved, s + 1, s + 2, [40, 40], 1);
            const curvedBefore = createResolver(
                (
                    await readTimelineTables(
                        getOrm(db) as unknown as DbConnection,
                    )
                ).snapshot,
            );

            const report = await labelPageMovesOnOpen(getOrm(db), db);
            expect(report.rowsRestacked).toBeGreaterThan(0);
            const curvedAfter = createResolver(
                (
                    await readTimelineTables(
                        getOrm(db) as unknown as DbConnection,
                    )
                ).snapshot,
            );
            for (const beat of [s, s + 1, s + 2])
                expect(curvedAfter.positionAt(curved, beat)).toEqual(
                    curvedBefore.positionAt(curved, beat),
                );
            expect(curvedAfter.positionAt(curved, s + 1.5)).not.toEqual(
                curvedBefore.positionAt(curved, s + 1.5),
            );
            expect(report.changedMarchers).toEqual([flipped, curved]);
            expect(
                (
                    db
                        .prepare(
                            "SELECT marcher_id FROM timeline_stacking_notice",
                        )
                        .all() as { marcher_id: number }[]
                ).map((r) => Number(r.marcher_id)),
            ).toEqual([flipped, curved]);
            // The later start is on top now
            const layers = db
                .prepare(
                    "SELECT start_beat AS s, layer FROM timeline_assignments WHERE marcher_id = ? ORDER BY start_beat",
                )
                .all(flipped) as { s: number; layer: number }[];
            expect(layers.map((r) => Number(r.layer))).toEqual([0, 1]);
        } finally {
            db.close();
        }
    });
});

/**
 * 0033 and the labelling after it run in one transaction (review of #1739): an open stopped part
 * way leaves the file as it was, and the next open runs it all again, labels included. Whether
 * the labels were written is the migration's journal row, never a table's presence.
 */
describe("0033 is crash-safe", () => {
    let dir: string;
    let file: string;
    let flipped: number;

    const count = (db: DatabaseSync, sql: string, ...args: number[]) =>
        Number((db.prepare(sql).get(...args) as { n: number }).n);
    const hasTable = (db: DatabaseSync, name: string) =>
        count(
            db,
            `SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = '${name}'`,
        ) > 0;
    const migrate = async (db: DatabaseSync) =>
        await new DrizzleMigrationService(
            getOrm(db),
            db,
        ).applyPendingMigrations(migrationsFolder);

    /** small.dots opened as the app opens it, then put back before 0033 with two drawn moves the
     * old layers stack against the rule. */
    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-moves-crash-"));
        file = path.join(dir, "small.dots");
        fs.copyFileSync(path.resolve(__dirname, "v017-files/small.dots"), file);
        let db = new DatabaseSync(file);
        const result = await convertFileOnOpen(
            file,
            db,
            migrationsFolder,
            { backupPath: "" },
            {
                backup: () => ({ ok: true, backupPath: "", userVersion: 7 }),
            },
        );
        expect(result.status).toBe("converted");
        db.close();
        db = new DatabaseSync(file);
        await migrate(db);
        db.close();
        rollBackMigrationsFrom(file, PAGE_MOVES_MIGRATION.idx);
        db = new DatabaseSync(file);
        try {
            const grid = await readPageGrid(
                getOrm(db) as unknown as DbConnection,
            );
            const box = grid.pages.slice(1).find((p) => p.end - p.start >= 4)!;
            const run = (sql: string, ...args: number[]) =>
                Number(db.prepare(sql).run(...args).lastInsertRowid);
            flipped = run(
                "INSERT INTO marchers (section, drill_prefix, drill_order) VALUES ('Brass', 'Z', 1)",
            );
            // The earlier start on top: the rule plays the later start
            for (const [start, end, x, layer] of [
                [box.start, box.end + 8, 80, 2],
                [box.start + 2, box.end, 10, 1],
            ] as const) {
                const timeline = run(
                    "INSERT INTO timelines (name, start_beat, end_beat) VALUES (NULL, ?, ?)",
                    start,
                    end,
                );
                const transition = run(
                    "INSERT INTO timeline_transitions (timeline_id, path_style, order_mode, slot_count, start_beat, end_beat) VALUES (?, 'direct', 'inherit', 1, ?, ?)",
                    timeline,
                    start,
                    end,
                );
                run(
                    "INSERT INTO timeline_slot_destinations (transition_id, slot_index, x, y) VALUES (?, 0, ?, 40)",
                    transition,
                    x,
                );
                run(
                    "INSERT INTO timeline_assignments (marcher_id, transition_id, slot_index, start_beat, end_beat, layer) VALUES (?, ?, 0, ?, ?, ?)",
                    flipped,
                    transition,
                    start,
                    end,
                    layer,
                );
            }
        } finally {
            db.close();
        }
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    /** The next open's outcome: labelled, the marcher named, the later start on top. */
    const expectOpenedRight = async () => {
        const db = new DatabaseSync(file);
        try {
            await migrate(db);
            expect(hasTable(db, "__new_timeline_transitions")).toBe(false);
            expect(
                count(db, "SELECT count(*) AS n FROM timeline_page_moves"),
            ).toBeGreaterThan(0);
            expect(
                (
                    db
                        .prepare(
                            "SELECT marcher_id FROM timeline_stacking_notice",
                        )
                        .all() as { marcher_id: number }[]
                ).map((r) => Number(r.marcher_id)),
            ).toEqual([flipped]);
            const layers = db
                .prepare(
                    "SELECT layer FROM timeline_assignments WHERE marcher_id = ? ORDER BY start_beat",
                )
                .all(flipped) as { layer: number }[];
            expect(layers.map((r) => Number(r.layer))).toEqual([0, 1]);
        } finally {
            db.close();
        }
    };

    it.each([
        [
            "between the rebuild's copy and its rename",
            "RENAME TO `timeline_transitions`",
        ],
        [
            "after the new tables are made, before the labels",
            "INSERT INTO `__drizzle_migrations`",
        ],
    ])(
        "an open stopped %s leaves the file before 0033, and the next open labels it",
        async (_, stopAt) => {
            const db = new DatabaseSync(file);
            try {
                const exec = db.exec.bind(db);
                let stopped = false;
                db.exec = (sql: string) => {
                    if (!stopped && sql.includes(stopAt)) {
                        stopped = true;
                        throw new Error("the app quit here");
                    }
                    exec(sql);
                };
                await expect(migrate(db)).rejects.toThrow("the app quit here");
                expect(stopped).toBe(true);
                db.exec = exec;
                // Nothing of 0033 stayed: no work table, no labels table, no journal row
                expect(hasTable(db, "__new_timeline_transitions")).toBe(false);
                expect(hasTable(db, "timeline_page_moves")).toBe(false);
                expect(
                    count(
                        db,
                        "SELECT count(*) AS n FROM __drizzle_migrations WHERE created_at = ?",
                        PAGE_MOVES_MIGRATION.when,
                    ),
                ).toBe(0);
            } finally {
                db.close();
            }
            await expectOpenedRight();
        },
    );

    it("a rebuild table an older build left behind doesn't stop the open", async () => {
        const db = new DatabaseSync(file);
        try {
            db.exec("CREATE TABLE `__new_timeline_transitions` (id integer)");
        } finally {
            db.close();
        }
        await expectOpenedRight();
    });
});
