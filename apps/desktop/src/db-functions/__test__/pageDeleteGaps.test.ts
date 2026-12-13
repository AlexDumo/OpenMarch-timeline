import { describe, expect } from "vitest";
import { getTableName, sql } from "drizzle-orm";
import { createResolver, type Resolver } from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { getTestWithHistory } from "@/test/history";
import { keepFixturesInPageMode } from "@/test/timelineMode";
import { convertPagesToTimeline } from "@/test/convertPages";
import { readTimelineTables } from "@/timeline/timelineRows";
import { performHistoryAction, performRedo, performUndo } from "../history";
import { deletePageFlags } from "../pageFlags";
import { deletePagesWithMoves } from "../pageDelete";
import { moveMarchersInTarget } from "../timelineMoves";
import { readPageGrid } from "../timelineRipple";

keepFixturesInPageMode(
    "its tests build their own timeline state: a show made in timeline mode",
);

/**
 * Coverage gaps 5 and 8 of the defined-coordinates change catalog
 * (docs/timeline/research/defined-coordinates/CHANGES.md section 7): a window move that ends at a
 * deleted page's flag (B-07), and the delete toast's **Undo** after a later edit (B-10).
 *
 * The show is `marchersAndPages`: page 0 plus pages 1 to 6 (ids 1 to 6), 8 counts each, so page N's
 * box is `[8N - 7, 8N + 1)` and its flag is at beat `8N + 1`.
 */

const TABLES = [
    schema.beats,
    schema.pages,
    schema.utility,
    schema.marchers,
    schema.tag_appearances,
    schema.timelines,
    schema.timeline_transitions,
    schema.timeline_assignments,
    schema.timeline_slot_destinations,
];

const snapshot = async (db: DbConnection) => {
    const out: Record<string, unknown[]> = {};
    for (const table of TABLES)
        out[getTableName(table)] = await db.select().from(table).all();
    return out;
};

const clearHistory = async (db: DbConnection) => {
    await db.run(sql`DELETE FROM history_undo`);
    await db.run(sql`DELETE FROM history_redo`);
};

/** A show made in timeline mode: no stored moves, so everyone holds at home on every page. */
const madeInTimelineMode = async (db: DbConnection) => {
    await convertPagesToTimeline(db);
    for (const table of [
        "timeline_slot_destinations",
        "timeline_assignments",
        "timeline_transitions",
        "timelines",
    ])
        await db.run(sql.raw(`DELETE FROM ${table}`));
    await clearHistory(db);
};

const marcherIds = async (db: DbConnection) =>
    (await db.select({ id: schema.marchers.id }).from(schema.marchers).all())
        .map((m) => m.id)
        .sort((a, b) => a - b);

const resolverOf = async (db: DbConnection): Promise<Resolver> =>
    createResolver((await readTimelineTables(db)).snapshot);

const pageIds = async (db: DbConnection) =>
    (await db.transaction((tx) => readPageGrid(tx))).pages.map((p) => p.id);

/** Marcher `id`'s rows as `[start, end, layer]`, in order. */
const rowsOf = async (db: DbConnection, id: number) =>
    (await db.select().from(schema.timeline_assignments).all())
        .filter((r) => r.marcher_id === id)
        .map((r) => [r.start_beat, r.end_beat, r.layer])
        .sort((a, b) => a[0]! - b[0]! || a[2]! - b[2]!);

const timelineRanges = async (db: DbConnection) =>
    (await db.select().from(schema.timelines).all())
        .map((t) => [t.start_beat, t.end_beat])
        .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);

describeDbTests(
    "gap 5: a cross-page window move ending at a deleted page's flag (B-07)",
    (it) => {
        /**
         * Marcher `a` moved in a window over pages 1 and 2 (`[1, 17)`), drawn over held pages, so
         * it is the marcher's only row there and sits at layer 0: the shape of a page move.
         */
        const windowOverPages1And2 = async (db: DbConnection) => {
            await madeInTimelineMode(db);
            const [a, b] = await marcherIds(db);
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 1, end: 17 },
                moves: [{ marcherId: a!, x: 300, y: 200 }],
            });
            await clearHistory(db);
            expect(await rowsOf(db, a!)).toEqual([[1, 17, 0]]);
            return { a: a!, b: b! };
        };

        it("Delete page and its moves on page 2 cuts the window move over pages 1-2 at page 2's start", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { a } = await windowOverPages1And2(db);
            const cutSpot = (await resolverOf(db)).positionAt(a, 9);

            const result = await deletePagesWithMoves({
                db,
                pageIds: new Set([2]),
            });

            // ADR 0012 §8.2: the window crosses page 2's start, so it is cut at 9 and its part inside
            // page 2 goes. Page 1 takes page 2's box, but the part left keeps its counts: it ends
            // on the cut count, and the marcher stands there
            expect(await rowsOf(db, a)).toEqual([[1, 9, 0]]);
            expect(await timelineRanges(db)).toEqual([[1, 9]]);
            const after = await resolverOf(db);
            for (const beat of [9, 17, 25, 49])
                expect(after.positionAt(a, beat)).toEqual(cutSpot);
            // Page 1 still shows the spot it showed at its flag (9 then); the window's end spot is
            // gone, so every later page shows something else
            expect(result.changedPages.map((p) => p.id)).toEqual([3, 4, 5, 6]);
        });

        it("a window over pages 1-3 is cut when page 3 is deleted with its moves", async ({
            db,
            marchersAndPages: _,
        }) => {
            await madeInTimelineMode(db);
            const [a] = await marcherIds(db);
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 1, end: 25 },
                moves: [{ marcherId: a!, x: 300, y: 200 }],
            });
            expect(await rowsOf(db, a!)).toEqual([[1, 25, 0]]);
            const cutSpot = (await resolverOf(db)).positionAt(a!, 17);

            await deletePagesWithMoves({ db, pageIds: new Set([3]) });

            // Cut at page 3's start (17), its part inside page 3 goes; page 2 takes page 3's box,
            // and the part left keeps its counts, ending on the cut count
            expect(await rowsOf(db, a!)).toEqual([[1, 17, 0]]);
            const after = await resolverOf(db);
            for (const beat of [17, 25, 49])
                expect(after.positionAt(a!, beat)).toEqual(cutSpot);
        });

        it("a move inside the deleted page's box still goes with it, next to a kept window", async ({
            db,
            marchersAndPages: _,
        }) => {
            await madeInTimelineMode(db);
            const [a, b] = await marcherIds(db);
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 1, end: 17 },
                moves: [{ marcherId: a!, x: 300, y: 200 }],
            });
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 9, end: 17 },
                moves: [{ marcherId: b!, x: 50, y: 50 }],
            });
            const homeB = (await resolverOf(db)).positionAt(b!, 0);

            await deletePagesWithMoves({ db, pageIds: new Set([2]) });

            expect(await rowsOf(db, a!)).toEqual([[1, 9, 0]]);
            expect(await rowsOf(db, b!)).toEqual([]);
            expect((await resolverOf(db)).positionAt(b!, 25)).toEqual(homeB);
        });

        it("deleting a page inside the window (not at its end) cuts the move at both its edges", async ({
            db,
            marchersAndPages: _,
        }) => {
            await madeInTimelineMode(db);
            const [a] = await marcherIds(db);
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 1, end: 25 },
                moves: [{ marcherId: a!, x: 300, y: 200 }],
            });

            const cutSpot = (await resolverOf(db)).positionAt(a!, 9);

            await deletePagesWithMoves({ db, pageIds: new Set([2]) });

            // Cut at 9 and 17, the part inside page 2 goes. Page 1 takes page 2's beats, but the
            // first part keeps its counts and ends at 9, where the marcher stands until the last
            // part, which keeps the window's end at 25
            expect(await rowsOf(db, a!)).toEqual([
                [1, 9, 0],
                [17, 25, 0],
            ]);
            const after = await resolverOf(db);
            expect(after.positionAt(a!, 9)).toEqual(cutSpot);
            expect(after.positionAt(a!, 17)).toEqual(cutSpot);
            expect(after.positionAt(a!, 25)).toEqual([300, 200]);
        });

        it("Delete page (the flag delete) keeps the window move and every later page's look", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { a } = await windowOverPages1And2(db);
            await deletePageFlags({ db, pageIds: new Set([2]) });
            expect(await rowsOf(db, a)).toEqual([[1, 17, 0]]);
            expect((await resolverOf(db)).positionAt(a, 25)).toEqual([
                300, 200,
            ]);
        });

        it("drawn over stored page moves, the window sits at layer 1 and is cut with them", async ({
            db,
            marchersAndPages: _,
        }) => {
            await madeInTimelineMode(db);
            const [a] = await marcherIds(db);
            // Page moves on pages 1 and 2 first
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 1, end: 9 },
                moves: [{ marcherId: a!, x: 100, y: 100 }],
            });
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 9, end: 17 },
                moves: [{ marcherId: a!, x: 150, y: 150 }],
            });
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 1, end: 17 },
                moves: [{ marcherId: a!, x: 300, y: 200 }],
            });
            expect(await rowsOf(db, a!)).toEqual([
                [1, 9, 0],
                [1, 17, 1],
                [9, 17, 0],
            ]);

            const cutSpot = (await resolverOf(db)).positionAt(a!, 9);

            await deletePagesWithMoves({ db, pageIds: new Set([2]) });

            // Page 2's own move goes, and so does the window's part inside page 2 (cut at 9). Page 1
            // takes page 2's box, so its own move runs to 17; the window's first part keeps its
            // counts and ends at 9 (ADR 0012 §8.2), and page 1's move takes the marcher on to its
            // spot at 17
            expect(await rowsOf(db, a!)).toEqual([
                [1, 17, 0],
                [1, 9, 1],
            ]);
            const after = await resolverOf(db);
            expect(after.positionAt(a!, 9)).toEqual(cutSpot);
            expect(after.positionAt(a!, 17)).toEqual([100, 100]);
        });

        it("Undo brings the window move back", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { a } = await windowOverPages1And2(db);
            const before = await snapshot(db);
            await deletePagesWithMoves({ db, pageIds: new Set([2]) });
            expect((await performUndo(db)).success).toBe(true);
            expect(await snapshot(db)).toEqual(before);
            expect(await rowsOf(db, a)).toEqual([[1, 17, 0]]);
        });
    },
);

describeDbTests(
    "gap 8: the delete toast's Undo after a later edit (B-10)",
    (it) => {
        /** The owner's S4: marchers A and B move on page 2; pages 3 and 4 hold there. */
        const S4 = async (db: DbConnection) => {
            await madeInTimelineMode(db);
            const [a, b] = await marcherIds(db);
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 9, end: 17 },
                moves: [
                    { marcherId: a!, x: 300, y: 200 },
                    { marcherId: b!, x: 320, y: 220 },
                ],
            });
            await clearHistory(db);
            return { a: a!, b: b! };
        };

        // The toast's Undo is `usePerformHistoryAction("undo")`, i.e. `performHistoryAction("undo")`:
        // the app's normal undo, which takes back the latest edit, whatever it is
        const toastUndo = (db: DbConnection) =>
            performHistoryAction("undo", db);

        // Why the toast closes on the next history change (usePageFlags `toastDeleteWithMoves`)
        it("after another edit, the app's undo takes back that edit, not the delete", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { a, b } = await S4(db);
            const beforeDelete = await snapshot(db);
            await deletePagesWithMoves({ db, pageIds: new Set([2]) });
            const afterDelete = await snapshot(db);
            expect(await pageIds(db)).toEqual([0, 1, 3, 4, 5, 6]);

            // A later edit: B moves on the page now covering beats 25-33
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 25, end: 33 },
                moves: [{ marcherId: b, x: 10, y: 10 }],
            });

            expect((await toastUndo(db)).failure).toBeUndefined();
            // The later edit is gone; page 2 is still deleted
            expect(await snapshot(db)).toEqual(afterDelete);
            expect(await pageIds(db)).toEqual([0, 1, 3, 4, 5, 6]);

            // A second Undo is the one that brings page 2 back
            expect((await toastUndo(db)).failure).toBeUndefined();
            expect(await snapshot(db)).toEqual(beforeDelete);
            expect((await resolverOf(db)).positionAt(a, 25)).toEqual([
                300, 200,
            ]);
        });

        it("with no edit in between, Undo takes back exactly the delete; redo deletes again", async ({
            db,
            marchersAndPages: _,
        }) => {
            await S4(db);
            const beforeDelete = await snapshot(db);
            await deletePagesWithMoves({ db, pageIds: new Set([2]) });
            const afterDelete = await snapshot(db);
            expect((await toastUndo(db)).failure).toBeUndefined();
            expect(await snapshot(db)).toEqual(beforeDelete);
            expect((await performRedo(db)).success).toBe(true);
            expect(await snapshot(db)).toEqual(afterDelete);
        });
    },
);

describe("history", () => {
    describeDbTests("gap 5 and 8 edits", (it) => {
        const testWithHistory = getTestWithHistory(it, TABLES);
        testWithHistory(
            "a window move, Delete page and its moves on its end page, and a later edit undo one at a time",
            async ({ db, marchersAndPages: _, expectNumberOfChanges }) => {
                await convertPagesToTimeline(db);
                const [a, b] = await marcherIds(db);
                const state = await expectNumberOfChanges.getDatabaseState(db);
                await moveMarchersInTarget({
                    db,
                    target: { kind: "range", start: 1, end: 17 },
                    moves: [{ marcherId: a!, x: 300, y: 200 }],
                });
                await deletePagesWithMoves({ db, pageIds: new Set([2]) });
                await moveMarchersInTarget({
                    db,
                    target: { kind: "range", start: 25, end: 33 },
                    moves: [{ marcherId: b!, x: 10, y: 10 }],
                });
                await expectNumberOfChanges.test(db, 3, state);
            },
        );
    });
});
