import { expect } from "vitest";
import { and, asc, eq, notInArray } from "drizzle-orm";
import type { XY } from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { TimelineEditRefusedError } from "@/timeline/timelineEditRefusals";
import { performUndo, transactionWithHistory } from "../history";
import { walksAreTrue } from "../shapeWalkUpkeep";
import { readHeldMarks } from "../timelineHeldArrival";
import { holdOverWindow } from "../timelineHoldOverWindow";
import { moveMarchersInTarget } from "../timelineMoves";
import { drawRoute } from "../timelineRoutes";
import { walkShapeRound } from "../timelineShapeWalk";
import { followTrailInTransaction } from "../timelineTrails";
import {
    CENTER,
    expectRoundTheCircle,
    links,
    N,
    near,
    placeCircle,
    resolverOf,
    spots,
} from "./shapeWalkShow";

/**
 * Walking again over a window (P5 fix-forward, #1208): what the window clear may and may not
 * take away before the walk is written. Twelve marchers in a circle at count 9 (the end of the
 * first move), pages over [9, 17] and [17, 25].
 */

const range = (start: number, end: number) =>
    ({ kind: "range", start, end }) as const;
const pageEnd = (box: { start: number; end: number }) =>
    ({ kind: "point", beat: box.end, box }) as const;

/** Where `members` are at `beat` */
async function at(db: DbConnection, members: readonly number[], beat: number) {
    const r = await resolverOf(db);
    return members.map((m) => r.positionAt(m, beat));
}

const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
});
const spot = (i: number) => spots[((i % N) + N) % N]!;

/**
 * The rows of everyone but `members`, as they stand, without their slots: taking the walkers into
 * a move of their own closes up the slots they leave behind (the same moves, renumbered)
 */
async function othersRows(db: DbConnection, members: readonly number[]) {
    const A = schema.timeline_assignments;
    return (
        await db
            .select()
            .from(A)
            .where(notInArray(A.marcher_id, [...members]))
            .orderBy(asc(A.id))
            .all()
    ).map(({ slot_index: _, ...row }) => row);
}

/** Every route with an exact path that no walk link names (a stale arc left behind) */
async function unlinkedExactRoutes(db: DbConnection) {
    const R = schema.timeline_routes;
    const linked = new Set((await links(db)).map((l) => l.route_id));
    return (await db.select().from(R).all()).filter(
        (r) => r.exact_path !== null && !linked.has(r.id),
    );
}

/**
 * `members` held on their spots from the circle's count to 13, so a walk can start there (one
 * starting where nobody stands on a spot is refused)
 */
async function heldTo13(db: DbConnection, members: readonly number[]) {
    const held = await holdOverWindow({
        db,
        window: { start: 9, end: 13 },
        marcherIds: members,
    });
    expect(held.held).toHaveLength(N);
}

/** The move over exactly `[start, end]` */
async function moveOver(db: DbConnection, start: number, end: number) {
    const T = schema.timelines;
    return (await db
        .select()
        .from(T)
        .where(and(eq(T.start_beat, start), eq(T.end_beat, end)))
        .get())!;
}

describeDbTests("Walking again over a window", (it) => {
    it("in Basic, a walker with an Expert move inside the page is refused, as any Basic edit is, and its move and path stay", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const m = members[1]!;
        await moveMarchersInTarget({
            db,
            target: range(11, 15),
            moves: [{ marcherId: m, x: CENTER.x, y: CENTER.y }],
        });
        await drawRoute({
            db,
            timelineId: (await moveOver(db, 11, 15)).id,
            marcherId: m,
            points: [{ at: [CENTER.x + 10, CENTER.y + 10] }],
        });
        const R = schema.timeline_routes;
        const L = schema.timeline_lanes;
        const before = {
            rows: await db.select().from(schema.timeline_assignments).all(),
            routes: await db.select().from(R).all(),
            lanes: await db.select().from(L).all(),
        };
        const error = await walkShapeRound({
            db,
            target: pageEnd({ start: 9, end: 17 }),
            shapeKey,
            spots: 3,
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(TimelineEditRefusedError);
        expect((error as TimelineEditRefusedError).refusal).toBe("notSimple");
        expect((error as TimelineEditRefusedError).marcherIds).toEqual([m]);
        expect({
            rows: await db.select().from(schema.timeline_assignments).all(),
            routes: await db.select().from(R).all(),
            lanes: await db.select().from(L).all(),
        }).toEqual(before);
    });

    it("in Basic, the earlier walk's own rows don't lock it: walking again replaces them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        // An Expert walk over two pages crosses the page's flag, which Basic would lock
        await walkShapeRound({
            db,
            target: range(9, 25),
            shapeKey,
            spots: 3,
        });
        const again = await walkShapeRound({
            db,
            target: pageEnd({ start: 9, end: 17 }),
            shapeKey,
            spots: 5,
        });
        expect(again.straight).toEqual([]);
        expect(again.walking).toHaveLength(N);
        expectRoundTheCircle(await resolverOf(db), members, range(9, 17), 5);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("a walker in a follow-the-leader line with others keeps its place in it and walks straight to its spot; the leader plays as before", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const m = members[1]!;
        const everyone = (await resolverOf(db)).marcherIds();
        const [leader, third] = everyone.filter((id) => !members.includes(id));
        await moveMarchersInTarget({
            db,
            target: range(11, 15),
            moves: [
                { marcherId: leader!, x: CENTER.x + 40, y: CENTER.y },
                { marcherId: m, x: CENTER.x + 36, y: CENTER.y },
                { marcherId: third!, x: CENTER.x + 32, y: CENTER.y },
            ],
        });
        const lineMove = (await moveOver(db, 11, 15)).id;
        await transactionWithHistory(db, "followTrail", (tx) =>
            followTrailInTransaction({
                tx,
                timelineId: lineMove,
                marcherIds: [leader!, m, third!],
                points: [],
                line: [third!, m, leader!],
            }),
        );
        const T = schema.timeline_transitions;
        const A = schema.timeline_assignments;
        const lineRows = async () =>
            (
                await db
                    .select({ row: A })
                    .from(A)
                    .innerJoin(T, eq(T.id, A.transition_id))
                    .where(eq(T.path_style, "follow_the_leader"))
                    .orderBy(asc(A.id))
                    .all()
            ).map((r) => r.row);
        const rowsBefore = await lineRows();
        expect(rowsBefore).toHaveLength(3);
        const beats = [11, 12, 13, 14, 15];
        const led: XY[] = [];
        for (const beat of beats) led.push((await at(db, [leader!], beat))[0]!);

        const walked = await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 3,
        });
        expect(walked.straight).toEqual([
            { marcherId: m, reason: "notWholeMove" },
        ]);
        expect(walked.walking).toHaveLength(N - 1);
        // The line's rows are as they were: nobody left it and nothing was cut
        expect(await lineRows()).toEqual(rowsBefore);
        // The leader's motion doesn't change. (The ones behind it follow its trail from where
        // they start: the walker starts it from where it now is at 11.)
        for (const [k, beat] of beats.entries()) {
            const p = (await at(db, [leader!], beat))[0]!;
            expect(near(p, { x: led[k]![0], y: led[k]![1] })).toBe(true);
        }
        // The walker gets its spot
        expect(near((await at(db, [m], 17))[0]!, spot(1 + 3), 1e-6)).toBe(true);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("an Expert walk over part of an earlier, longer walk replaces that part: the new walk plays, the rest walks straight", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walkShapeRound({
            db,
            target: range(9, 25),
            shapeKey,
            spots: 3,
        });
        const again = await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 5,
        });
        expect(again.straight).toEqual([]);
        expect(again.walking).toHaveLength(N);
        expect(await links(db)).toHaveLength(N);
        const r = await resolverOf(db);
        expectRoundTheCircle(r, members, range(9, 17), 5);
        members.forEach((member, i) => {
            expect(near(r.positionAt(member, 25), spot(i + 3), 1e-6)).toBe(
                true,
            );
            expect(
                near(
                    r.positionAt(member, 21),
                    mid(spot(i + 5), spot(i + 3)),
                    1e-6,
                ),
            ).toBe(true);
        });
        expect(await unlinkedExactRoutes(db)).toEqual([]);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("an Expert walk over the first part of an earlier walk: the earlier walk's rest walks straight, never bent", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 3,
        });
        await walkShapeRound({
            db,
            target: range(9, 13),
            shapeKey,
            spots: 5,
        });
        expect(await links(db)).toHaveLength(N);
        const r = await resolverOf(db);
        expectRoundTheCircle(r, members, range(9, 13), 5);
        members.forEach((member, i) => {
            expect(near(r.positionAt(member, 17), spot(i + 3), 1e-6)).toBe(
                true,
            );
            expect(
                near(
                    r.positionAt(member, 15),
                    mid(spot(i + 5), spot(i + 3)),
                    1e-6,
                ),
            ).toBe(true);
        });
        expect(await unlinkedExactRoutes(db)).toEqual([]);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("the rest of an earlier walk past the window's end walks straight, keeping no stale arc", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await heldTo13(db, members);
        const first = await walkShapeRound({
            db,
            target: range(13, 21),
            shapeKey,
            spots: 3,
        });
        expect(first.walking).toHaveLength(N);
        const end21 = await at(db, members, 21);
        await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 5,
        });
        const r = await resolverOf(db);
        expectRoundTheCircle(r, members, range(9, 17), 5);
        members.forEach((member, i) => {
            const to = { x: end21[i]![0], y: end21[i]![1] };
            expect(near(r.positionAt(member, 21), to, 1e-6)).toBe(true);
            expect(
                near(r.positionAt(member, 19), mid(spot(i + 5), to), 1e-6),
            ).toBe(true);
        });
        expect(await unlinkedExactRoutes(db)).toEqual([]);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("in Basic as in Expert, a hold from the page's start that ends inside it goes, so its members walk", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const held = await holdOverWindow({
            db,
            window: { start: 9, end: 12 },
            marcherIds: members,
        });
        expect(held.held).toHaveLength(N);
        const walked = await walkShapeRound({
            db,
            target: pageEnd({ start: 9, end: 17 }),
            shapeKey,
            spots: 3,
        });
        expect(walked.straight).toEqual([]);
        expect(walked.walking).toHaveLength(N);
        expectRoundTheCircle(await resolverOf(db), members, range(9, 17), 3);
        expect(
            (await readHeldMarks(db, members)).filter(
                (h) => h.start < 17 && h.end > 9,
            ),
        ).toEqual([]);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("an Expert walk over a window across a page flag leaves everyone else's rows as they were", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await heldTo13(db, members);
        const others = (await resolverOf(db))
            .marcherIds()
            .filter((id) => !members.includes(id));
        const beats = [13, 17, 19, 21, 23, 25];
        const where = async () => {
            const r = await resolverOf(db);
            return beats.map((b) => others.map((m) => r.positionAt(m, b)));
        };
        const before = await othersRows(db, members);
        const played = await where();
        const walked = await walkShapeRound({
            db,
            target: range(13, 21),
            shapeKey,
            spots: 3,
        });
        expect(walked.walking).toHaveLength(N);
        expect(await othersRows(db, members)).toEqual(before);
        expect(await where()).toEqual(played);
        // and again, over the earlier walk
        await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 5,
        });
        expect(await othersRows(db, members)).toEqual(before);
        expect(await where()).toEqual(played);
    });

    it("walksAreTrue's playing check finds a walk another row plays over", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 3,
        });
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        // An Expert move inside the walk, on top of it: the walk's row isn't the one playing
        const m = members[4]!;
        await moveMarchersInTarget({
            db,
            target: range(11, 15),
            moves: [{ marcherId: m, x: CENTER.x, y: CENTER.y }],
        });
        const untrue = await walksAreTrue(db, { playing: true });
        expect(untrue.map((u) => [u.marcherId, u.problem])).toEqual([
            [m, "notPlaying"],
        ]);
        // Only on request: the upkeep doesn't end a link another row plays over
        expect(
            (await walksAreTrue(db)).filter((u) => u.marcherId === m),
        ).toEqual([]);
    });
});
