import { expect } from "vitest";
import { sql } from "drizzle-orm";
import { createResolver, type Resolver } from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { keepFixturesInPageMode } from "@/test/timelineMode";
import { convertPagesToTimeline } from "@/test/convertPages";
import { readTimelineTables } from "@/timeline/timelineRows";
import { moveMarchersInTarget } from "../timelineMoves";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import { resizeTimeline } from "../timelineResize";
import { createBeats, deleteBeats, type NewBeatArgs } from "../beat";
import { performUndo } from "../history";

keepFixturesInPageMode(
    "its tests build their own timeline state: a show made in timeline mode",
);

/**
 * **A cut never changes who plays** (ADR 0012 §8.2, the stacking council of 2026-12-13): both
 * parts of a cut move rank from the original move's start (and over its end), so in any stack a
 * cut at any count leaves playback as it was. Property test over seeded random stacks of moves
 * drawn by hand and pages' own moves, on the `marchersAndPages` show (pages 1 to 6 of 8 counts,
 * page N's box `[8N - 7, 8N + 1)`).
 */

/** A small seeded generator (mulberry32), so a failure names a stack that can be replayed. */
const random = (seed: number) => {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

const madeInTimelineMode = async (db: DbConnection) => {
    await convertPagesToTimeline(db);
    for (const table of [
        "timeline_slot_destinations",
        "timeline_assignments",
        "timeline_transitions",
        "timelines",
    ])
        await db.run(sql.raw(`DELETE FROM ${table}`));
};

const resolverOf = async (db: DbConnection): Promise<Resolver> =>
    createResolver((await readTimelineTables(db)).snapshot);

/** Marcher `id`'s position at every quarter count up to 52. */
const playback = (r: Resolver, id: number) =>
    Array.from({ length: 4 * 52 + 1 }, (_, i) => r.positionAt(id, i / 4));

const expectSamePlayback = (
    a: ReturnType<typeof playback>,
    b: ReturnType<typeof playback>,
    what: string,
) =>
    a.forEach((p, i) => {
        const q = b[i]!;
        expect(
            Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]),
            `${what}, at count ${i / 4}`,
        ).toBeLessThan(1e-6);
    });

/** Marcher `id`'s moves (timelines with a row of its) and its rows' counts. */
const rowsOf = async (db: DbConnection, id: number) =>
    (
        await db
            .select({
                timelineId: schema.timeline_transitions.timeline_id,
                start: schema.timeline_assignments.start_beat,
                end: schema.timeline_assignments.end_beat,
            })
            .from(schema.timeline_assignments)
            .innerJoin(
                schema.timeline_transitions,
                sql`${schema.timeline_transitions.id} = ${schema.timeline_assignments.transition_id}`,
            )
            .where(sql`${schema.timeline_assignments.marcher_id} = ${id}`)
            .all()
    ).sort((x, y) => x.start - y.start || x.end - y.end);

/**
 * Draws a random stack for the first marcher: page moves on some pages, and moves drawn by hand
 * over random counts, each to a random spot. A draw the app refuses (two moves over the same
 * counts, L-4) is skipped, as a designer couldn't make it either.
 */
const drawStack = async (db: DbConnection, next: () => number) => {
    await madeInTimelineMode(db);
    const id = (
        await db.select({ id: schema.marchers.id }).from(schema.marchers).all()
    ).sort((a, b) => a.id - b.id)[0]!.id;
    const spot = () => ({
        marcherId: id,
        x: Math.round(50 + next() * 500),
        y: Math.round(50 + next() * 300),
    });
    const ranges: { start: number; end: number }[] = [];
    for (let page = 1; page <= 6; page++)
        if (next() < 0.5)
            ranges.push({ start: 8 * page - 7, end: 8 * page + 1 });
    const drawn = 3 + Math.floor(next() * 4);
    for (let i = 0; i < drawn; i++) {
        const start = 1 + Math.floor(next() * 40);
        ranges.push({ start, end: start + 2 + Math.floor(next() * 14) });
    }
    for (const range of ranges)
        try {
            await moveMarchersInTarget({
                db,
                target: { kind: "range", ...range },
                moves: [spot()],
            });
        } catch {
            // refused: skipped
        }
    return id;
};

describeDbTests("a cut never changes who plays", (it) => {
    it.for(Array.from({ length: 16 }, (_, i) => i + 1))(
        "random stack %i: a Split at any count inside any move keeps playback",
        async (seed, { db, marchersAndPages: _ }) => {
            const next = random(seed);
            const id = await drawStack(db, next);
            // Up to three cuts in a row, so parts of parts are cut too
            for (let cut = 0; cut < 3; cut++) {
                const rows = (await rowsOf(db, id)).filter(
                    (r) => r.end - r.start >= 2,
                );
                if (rows.length === 0) return;
                const row = rows[Math.floor(next() * rows.length)]!;
                const beat =
                    row.start +
                    1 +
                    Math.floor(next() * (row.end - row.start - 1));
                const before = playback(await resolverOf(db), id);
                await splitTimelineAtBeat({
                    db,
                    timelineId: row.timelineId,
                    beat,
                });
                expectSamePlayback(
                    before,
                    playback(await resolverOf(db), id),
                    `seed ${seed}, cut ${cut + 1} of the move over ${row.start}-${row.end} at ${beat}`,
                );
            }
        },
    );

    it("a part whose start the designer moves ranks from its own start again", async ({
        db,
        marchersAndPages: _,
    }) => {
        await madeInTimelineMode(db);
        const id = (
            await db
                .select({ id: schema.marchers.id })
                .from(schema.marchers)
                .all()
        ).sort((a, b) => a.id - b.id)[0]!.id;
        // R over 3-19 under D over 5-13: D starts later, so it plays over 5-13
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: 3, end: 19 },
            moves: [{ marcherId: id, x: 400, y: 100 }],
        });
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: 5, end: 13 },
            moves: [{ marcherId: id, x: 100, y: 300 }],
        });
        const r = (await rowsOf(db, id)).find((x) => x.start === 3)!;
        // Cut R at 9: its part from 9 still ranks from 3, so D still plays over 9-13
        await splitTimelineAtBeat({ db, timelineId: r.timelineId, beat: 9 });
        const later = await db
            .select()
            .from(schema.timeline_assignments)
            .where(sql`${schema.timeline_assignments.start_beat} = 9`)
            .get();
        expect(later!.rank_start_beat).toBe(3);
        const earlier = await db
            .select()
            .from(schema.timeline_assignments)
            .where(
                sql`${schema.timeline_assignments.start_beat} = 3 AND ${schema.timeline_assignments.end_beat} = 9`,
            )
            .get();
        expect(earlier!.rank_end_beat).toBe(19);
        const dLayer = async () =>
            (await db
                .select()
                .from(schema.timeline_assignments)
                .where(sql`${schema.timeline_assignments.start_beat} = 5`)
                .get())!.layer;
        expect(dLayer).toBeDefined();
        const laterLayer = async () =>
            (await db
                .select()
                .from(schema.timeline_assignments)
                .where(sql`${schema.timeline_assignments.id} = ${later!.id}`)
                .get())!.layer;
        expect(await laterLayer()).toBeLessThan(await dLayer());
        // The designer drags the part's start to 10: it starts after D now, and plays
        const laterMove = (await rowsOf(db, id)).find((x) => x.start === 9)!;
        await resizeTimeline({
            db,
            timelineId: laterMove.timelineId,
            start: 10,
            end: 19,
        });
        const moved = await db
            .select()
            .from(schema.timeline_assignments)
            .where(sql`${schema.timeline_assignments.id} = ${later!.id}`)
            .get();
        expect(moved!.start_beat).toBe(10);
        expect(moved!.rank_start_beat).toBeNull();
        expect(await laterLayer()).toBeGreaterThan(await dLayer());
    });

    /**
     * R over 3-19 cut at 9 under D over 5-13: the part after ranks from 3, the part before over
     * to 19. Returns the parts' ids.
     */
    const cutUnderD = async (db: DbConnection) => {
        await madeInTimelineMode(db);
        const id = (
            await db
                .select({ id: schema.marchers.id })
                .from(schema.marchers)
                .all()
        ).sort((a, b) => a.id - b.id)[0]!.id;
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: 3, end: 19 },
            moves: [{ marcherId: id, x: 400, y: 100 }],
        });
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: 5, end: 13 },
            moves: [{ marcherId: id, x: 100, y: 300 }],
        });
        const r = (await rowsOf(db, id)).find((x) => x.start === 3)!;
        await splitTimelineAtBeat({ db, timelineId: r.timelineId, beat: 9 });
        return id;
    };

    /** Marcher `id`'s rows as `[start, end, rank start, rank end]`, in order. */
    const ranksOf = async (db: DbConnection, id: number) =>
        (await db.select().from(schema.timeline_assignments).all())
            .filter((r) => r.marcher_id === id)
            .map((r) => [
                r.start_beat,
                r.end_beat,
                r.rank_start_beat,
                r.rank_end_beat,
            ])
            .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);

    const BEAT: NewBeatArgs = { duration: 0.5, include_in_measure: true };

    // ADR 0012 §8.1: a stored count moves with the counts it stands on, in every edit that moves
    // them (the ripple, `planTimelineRipple`), and undo puts it back
    it("a count added before the parts moves their rank counts with them, and playback with them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const id = await cutUnderD(db);
        expect(await ranksOf(db, id)).toEqual([
            [3, 9, null, 19],
            [5, 13, null, null],
            [9, 19, 3, null],
        ]);
        const before = playback(await resolverOf(db), id);

        await createBeats({ db, newBeats: [BEAT], startingPosition: 0 });

        expect(await ranksOf(db, id)).toEqual([
            [4, 10, null, 20],
            [6, 14, null, null],
            [10, 20, 4, null],
        ]);
        // Everything plays one count later, in the same order
        const after = playback(await resolverOf(db), id);
        expectSamePlayback(
            before.slice(0, 4 * 51),
            after.slice(4, 4 * 52),
            "a count added at the start",
        );
        await performUndo(db);
        expect(await ranksOf(db, id)).toEqual([
            [3, 9, null, 19],
            [5, 13, null, null],
            [9, 19, 3, null],
        ]);
    });

    it("counts deleted under a part's rank start move it to the next count left", async ({
        db,
        marchersAndPages: _,
    }) => {
        const id = await cutUnderD(db);
        const beats = (await db.select().from(schema.beats).all()).sort(
            (a, b) => a.position - b.position,
        );
        // Counts 2 and 3 (the beats at ordinals 2 and 3) go: R's start, and the part after's rank
        // start, move to the next count left (2)
        await deleteBeats({
            db,
            beatIds: new Set([beats[2]!.id, beats[3]!.id]),
        });
        expect(await ranksOf(db, id)).toEqual([
            [2, 7, null, 17],
            [3, 11, null, null],
            [7, 17, 2, null],
        ]);
    });
});
