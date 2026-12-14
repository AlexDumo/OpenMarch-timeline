import { beforeAll, expect } from "vitest";
import tolgee from "@/global/singletons/Tolgee";
import { sql } from "drizzle-orm";
import { createResolver } from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { keepFixturesInPageMode } from "@/test/timelineMode";
import { convertPagesToTimeline } from "@/test/convertPages";
import { readTimelineTables } from "@/timeline/timelineRows";
import { TimelineWriteError } from "../timelineErrors";
import { moveMarchersInTarget } from "../timelineMoves";

beforeAll(async () => {
    await tolgee.run();
});

keepFixturesInPageMode(
    "its tests build their own timeline state: a show made in timeline mode",
);

/**
 * Fork #1764: beat 1 is show time 0, the same moment as the zero-length beat 0, so a move ending
 * there has no counts. Home edits the starting spots; no edit may store a move over `[0, 1)`,
 * which would play instead of them. (Files that already hold one are cleaned when they open:
 * `electron/database/movesBeforeShowStart.ts`.)
 */

const madeInTimelineMode = async (db: DbConnection) => {
    await convertPagesToTimeline(db);
    for (const table of [
        "timeline_slot_destinations",
        "timeline_assignments",
        "timeline_transitions",
        "timeline_shapes",
        "timelines",
    ])
        await db.run(sql.raw(`DELETE FROM ${table}`));
};

const marcherIds = async (db: DbConnection) =>
    (await db.select({ id: schema.marchers.id }).from(schema.marchers).all())
        .map((m) => m.id)
        .sort((a, b) => a - b);

describeDbTests("moves before the show starts (fork #1764)", (it) => {
    it("refuses a move over [0, 1) and writes nothing; Home still plays from the starting spots", async ({
        db,
        marchersAndPages: _,
    }) => {
        await madeInTimelineMode(db);
        const [a] = await marcherIds(db);
        const home = createResolver(
            (await readTimelineTables(db)).snapshot,
        ).positionAt(a!, 0);

        const error = await moveMarchersInTarget({
            db,
            target: { kind: "range", start: 0, end: 1 },
            moves: [{ marcherId: a!, x: 300, y: 226 }],
        }).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(TimelineWriteError);
        expect(await db.select().from(schema.timelines).all()).toEqual([]);
        expect(
            await db.select().from(schema.timeline_transitions).all(),
        ).toEqual([]);
        // Page 1 (its flag at beat 9) holds where Home put them
        const resolver = createResolver(
            (await readTimelineTables(db)).snapshot,
        );
        expect(resolver.positionAt(a!, 1)).toEqual(home);
        expect(resolver.positionAt(a!, 9)).toEqual(home);
    });

    it("still writes a window from Home that has counts", async ({
        db,
        marchersAndPages: _,
    }) => {
        await madeInTimelineMode(db);
        const [a] = await marcherIds(db);
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: 0, end: 9 },
            moves: [{ marcherId: a!, x: 300, y: 226 }],
        });
        const resolver = createResolver(
            (await readTimelineTables(db)).snapshot,
        );
        expect(resolver.positionAt(a!, 9)).toEqual([300, 226]);
    });
});
