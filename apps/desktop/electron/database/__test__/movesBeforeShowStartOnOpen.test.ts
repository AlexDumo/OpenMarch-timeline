// @vitest-environment node
/**
 * The open-time cleanup of moves before the show starts (fork #1764), through the real open: a
 * file saved before 0032 runs 0032 first, which puts a recipe saved on a removed move at that
 * move's end, and the cleanup after it. Which recipes were the removed moves' own is read while
 * the file still says so (`timeline_id`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createNewTimelineShow, withDb } from "./convertOnOpenFixtures";
import {
    rollBackMigrationsFrom,
    SHAPE_AT_COUNT_MIGRATION,
} from "./migrationRollback";
import { migrateFile } from "../legacyFork/__test__/forkFileFixtures";
import { movesBeforeShowStartPending } from "../movesBeforeShowStart";
import { getOrm } from "../db";
import { readAllShapeRecipes } from "@/db-functions/shapeRecipes";
import type { DbConnection } from "@/db-functions/types";
import { boxesAt } from "@/shapes/placed/placedBox";
import { circleSpots, outlineCircle } from "@/shapes/circle/circleGeometry";

const TABLES = [
    "timelines",
    "timeline_transitions",
    "timeline_slot_destinations",
    "timeline_assignments",
    "timeline_held_marks",
    "timeline_shape_recipes",
    "timeline_shape_recipe_marchers",
    "timeline_page_moves",
];

const dump = (file: string) =>
    withDb(file, (db) =>
        Object.fromEntries(
            TABLES.map((t) => [
                t,
                db
                    .prepare(`SELECT * FROM ${t} ORDER BY rowid`)
                    .all()
                    .map((r) => ({ ...r })),
            ]),
        ),
    );

/** Each recipe left, as `id:kind@beat[members]` */
const recipes = (file: string) =>
    withDb(file, (db) =>
        db
            .prepare(
                `SELECT r.id, r.beat, r.kind,
                    (SELECT group_concat(marcher_id, ',') FROM timeline_shape_recipe_marchers WHERE recipe_id = r.id) AS members
                 FROM timeline_shape_recipes r ORDER BY r.id`,
            )
            .all()
            .map((r) => `${r.id}:${r.kind}@${r.beat}[${r.members}]`),
    );

const MARCHERS = `INSERT INTO marchers (id, section, drill_prefix, drill_order) VALUES
    (1, 'Brass', 'B', 1), (2, 'Brass', 'B', 2), (3, 'Brass', 'B', 3), (4, 'Brass', 'B', 4);`;

/** A move of timeline `id` over [s, e) taking `marcher` to (id * 10, 5) */
const move = (id: number, s: number, e: number, marcher: number) => `
    INSERT INTO timelines (id, start_beat, end_beat) VALUES (${id}, ${s}, ${e});
    INSERT INTO timeline_transitions (id, timeline_id, slot_count, start_beat, end_beat) VALUES (${id}, ${id}, 1, ${s}, ${e});
    INSERT INTO timeline_slot_destinations (transition_id, slot_index, x, y) VALUES (${id}, 0, ${id * 10}, 5);
    INSERT INTO timeline_assignments (id, marcher_id, transition_id, slot_index, start_beat, end_beat) VALUES (${id}, ${marcher}, ${id}, 0, ${s}, ${e});`;

const home = outlineCircle({ x: 400, y: 300 }, 24, 0);
const homeSpots = circleSpots(home, 2);
const other = outlineCircle({ x: 700, y: 300 }, 24, 0);
const otherSpots = circleSpots(other, 2);
const circleJson = (p: unknown) =>
    JSON.stringify({ ...(p as object), spots: 2 }).replaceAll("'", "''");

/** The shapes the app shows at `beat`, as `boxesAt` reads them; 1 and 2 stand on Home's circle */
async function shown(file: string, beat: number) {
    const raw = new DatabaseSync(file, { readOnly: true });
    try {
        const all = await readAllShapeRecipes(
            getOrm(raw) as unknown as DbConnection,
        );
        const at = new Map([
            [1, homeSpots[0]!],
            [2, homeSpots[1]!],
        ]);
        return boxesAt({
            recipes: all,
            beat,
            positionOf: (id) => at.get(id),
        }).map((b) => ({
            mark: `${b.recipe.id}@${b.recipe.beat}`,
            members: b.recipe.members.map((m) => m.marcherId),
            taken: b.open.some((o) => (o as { taken?: boolean }).taken),
        }));
    } finally {
        raw.close();
    }
}

describe("Opening a file saved before 0032 with a move before the show starts (fork #1764)", () => {
    let dir: string;
    let file: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "om-show-start-"));
        file = path.join(dir, "show.dots");
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "debug").mockImplementation(() => {});
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    /**
     * A 0.2 beta file. Home: marchers 1 and 2 in a circle (recipe 1). A [0, 1) move (timeline 1)
     * moves marcher 4 only; `onEarly` is the recipe saved on it (recipe 2), with whom it lists.
     * Page 1 (timeline 2) moves marcher 3 only, with an ungroup mark saved on it (recipe 3), so 1
     * and 2 stand on Home's circle all show. Opened twice.
     */
    const openBeta = async (onEarly: {
        kind: string;
        params: string;
        lists: number[];
    }) => {
        await createNewTimelineShow(file);
        rollBackMigrationsFrom(file, SHAPE_AT_COUNT_MIGRATION.idx);
        withDb(file, (db) => {
            db.exec("PRAGMA foreign_keys = OFF");
            db.exec(`${MARCHERS}
                ${move(1, 0, 1, 4)}
                ${move(2, 1, 9, 3)}
                INSERT INTO timeline_shape_recipes (id, timeline_id, kind, kind_version, params, order_mode) VALUES
                  (1, NULL, 'circle', 2, '${circleJson(home)}', 'keep'),
                  (2, 1, '${onEarly.kind}', 2, '${onEarly.params}', 'keep'),
                  (3, 2, 'ungrouped', 2, '{"spots":1}', 'keep');
                INSERT INTO timeline_shape_recipe_marchers (recipe_id, marcher_id, slot, x, y) VALUES
                  (1, 1, 0, ${homeSpots[0]!.x}, ${homeSpots[0]!.y}), (1, 2, 1, ${homeSpots[1]!.x}, ${homeSpots[1]!.y}),
                  ${onEarly.lists.map((m, i) => `(2, ${m}, ${i}, ${otherSpots[i % 2]!.x}, ${otherSpots[i % 2]!.y})`).join(", ")},
                  (3, 3, 0, 20, 5);
                PRAGMA user_version = 8;`);
        });
        expect(withDb(file, (db) => movesBeforeShowStartPending(db))).toBe(
            true,
        );
        await migrateFile(file);
        const once = dump(file);
        const views = withDb(file, (raw) =>
            [
                "timeline_commit_violations",
                "timeline_held_violations",
                "timeline_route_violations",
            ].map((v) => raw.prepare(`SELECT * FROM ${v}`).all().length),
        );
        const fk = withDb(
            file,
            (raw) => raw.prepare("PRAGMA foreign_key_check").all().length,
        );
        const left = recipes(file);
        await migrateFile(file);
        return {
            left,
            timelines: once.timelines!.map((t) => [t.start_beat, t.end_beat]),
            views,
            fk,
            secondOpenSame: JSON.stringify(dump(file)) === JSON.stringify(once),
            pendingAfter: withDb(file, (db) => movesBeforeShowStartPending(db)),
            home: await shown(file, 0),
            page1End: await shown(file, 9),
        };
    };

    it.each([
        [
            "an ungroup mark listing a marcher the move doesn't move",
            { kind: "ungrouped", params: '{"spots":1}', lists: [2] },
        ],
        [
            "an ungroup mark listing that marcher and the one the move moves",
            { kind: "ungrouped", params: '{"spots":2}', lists: [2, 4] },
        ],
        [
            "a circle listing marchers the move doesn't move",
            { kind: "circle", params: circleJson(other), lists: [1, 2] },
        ],
        [
            "a circle listing those and the one the move moves",
            { kind: "circle", params: circleJson(other), lists: [1, 2, 4] },
        ],
    ])(
        "deletes the recipe saved on the removed [0, 1) move, whoever it lists: %s; Home's circle and Page 1's mark stay",
        async (_label, onEarly) => {
            const out = await openBeta(onEarly);
            expect(out.left).toEqual(["1:circle@0[1,2]", "3:ungrouped@9[3]"]);
            expect(out.timelines).toEqual([[1, 9]]);
            const homeCircle = [{ mark: "1@0", members: [1, 2], taken: false }];
            expect(out.home).toEqual(homeCircle);
            expect(out.page1End).toEqual(homeCircle);
            expect(out.views).toEqual([0, 0, 0]);
            expect(out.fk).toBe(0);
            expect(out.pendingAfter).toBe(false);
            expect(out.secondOpenSame).toBe(true);
        },
    );
});
