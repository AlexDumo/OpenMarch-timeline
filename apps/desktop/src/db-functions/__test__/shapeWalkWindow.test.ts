import { expect } from "vitest";
import { and, asc, eq, notInArray } from "drizzle-orm";
import { TICKS_PER_BEAT, type XY } from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { TimelineEditRefusedError } from "@/timeline/timelineEditRefusals";
import { performUndo, transactionWithHistory } from "../history";
import { walksAreTrue } from "../shapeWalkUpkeep";
import { readHeldMarks } from "../timelineHeldArrival";
import { holdOverWindow } from "../timelineHoldOverWindow";
import { moveMarchersInTarget } from "../timelineMoves";
import { drawRoute } from "../timelineRoutes";
import {
    readShapeSlide,
    slideShapeRound,
    walkShapeRound,
} from "../timelineShapeWalk";
import { followTrailInTransaction } from "../timelineTrails";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import { readBasicRows } from "../basicRows";
import { lockedMarchersByPage } from "@/timeline/basicSimple";
import { exactPathFromSamples } from "@/pathways/recordedPath";
import { writeTake } from "@/pathways/recordTakeWrite";
import {
    slideHit,
    slidePositions,
    type FollowSlide,
} from "@/pathways/followSlide";
import { loopTrack } from "@/shapes/geometry/loopSlide";
import {
    CENTER,
    expectRoundTheCircle,
    links,
    N,
    near,
    placeCircle,
    resolverOf,
    spots,
    tables,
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

/** Who Basic's locks show locked on page box `box` (`lockedMarchersByPage`, as the canvas reads it) */
async function lockedOn(db: DbConnection, box: { start: number; end: number }) {
    const rows = await readBasicRows(db);
    const holds = (await readHeldMarks(db)).map((h) => ({
        marcherId: h.marcherId,
        start: h.start,
        end: h.end,
    }));
    return [...(lockedMarchersByPage(rows, [box], holds).get(0)?.keys() ?? [])];
}

/** A follow-the-leader line over [15, 19]: an outsider leads, member `m` second, another third */
async function lineOver15To19(
    db: DbConnection,
    members: readonly number[],
    m: number,
) {
    const everyone = (await resolverOf(db)).marcherIds();
    const [leader, third] = everyone.filter((id) => !members.includes(id));
    await moveMarchersInTarget({
        db,
        target: range(15, 19),
        moves: [
            { marcherId: leader!, x: CENTER.x + 40, y: CENTER.y },
            { marcherId: m, x: CENTER.x + 36, y: CENTER.y },
            { marcherId: third!, x: CENTER.x + 32, y: CENTER.y },
        ],
    });
    const lineMove = (await moveOver(db, 15, 19)).id;
    await transactionWithHistory(db, "followTrail", (tx) =>
        followTrailInTransaction({
            tx,
            timelineId: lineMove,
            marcherIds: [leader!, m, third!],
            points: [],
            line: [third!, m, leader!],
        }),
    );
}

/** The undo steps so far */
const undoSteps = async (db: DbConnection) =>
    (await db.select().from(schema.history_undo).all()).length;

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

    it("in Basic, walking again over an earlier walk inside the page replaces it, a walk cut in two there too", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const page = { start: 9, end: 17 };
        await walkShapeRound({ db, target: pageEnd(page), shapeKey, spots: 3 });
        await splitTimelineAtBeat({
            db,
            timelineId: (await moveOver(db, 9, 17)).id,
            beat: 13,
        });
        // Each part lies inside the page, so nobody is locked there
        expect(await lockedOn(db, page)).toEqual([]);
        const again = await walkShapeRound({
            db,
            target: pageEnd(page),
            shapeKey,
            spots: 5,
        });
        expect(again.straight).toEqual([]);
        expect(again.walking).toHaveLength(N);
        expectRoundTheCircle(await resolverOf(db), members, range(9, 17), 5);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("in Basic, an earlier Expert walk over two pages locks its walkers on the page, as the canvas shows: walking again there is refused, and the next page is left as it is", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const page = { start: 9, end: 17 };
        await walkShapeRound({ db, target: range(9, 25), shapeKey, spots: 3 });
        // And an Expert move on the next page, inside the walk
        await moveMarchersInTarget({
            db,
            target: range(19, 23),
            moves: [{ marcherId: members[1]!, x: CENTER.x, y: CENTER.y }],
        });
        const everyone = [...members].sort((x, y) => x - y);
        expect(await lockedOn(db, page)).toEqual(everyone);
        const before = await tables(db);
        const steps = await undoSteps(db);
        const error = await walkShapeRound({
            db,
            target: pageEnd(page),
            shapeKey,
            spots: 5,
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(TimelineEditRefusedError);
        expect((error as TimelineEditRefusedError).refusal).toBe("notSimple");
        expect((error as TimelineEditRefusedError).marcherIds).toEqual(
            everyone,
        );
        expect(await tables(db)).toEqual(before);
        expect(await undoSteps(db)).toBe(steps);
        // No walk ends on the page, so sliding back to 0 there has nothing to take away
        await slideShapeRound({
            db,
            target: pageEnd(page),
            shapeKey,
            spots: 0,
        });
        expect(await tables(db)).toEqual(before);
    });

    it("in Basic, an Expert move set inside an earlier walk still locks its walker, as the locks show: walking again and sliding back to 0 are refused", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const page = { start: 9, end: 17 };
        await walkShapeRound({ db, target: pageEnd(page), shapeKey, spots: 3 });
        const m = members[1]!;
        await moveMarchersInTarget({
            db,
            target: range(11, 15),
            moves: [{ marcherId: m, x: CENTER.x, y: CENTER.y }],
        });
        // The canvas shows it locked there
        expect(await lockedOn(db, page)).toEqual([m]);
        const before = await tables(db);
        const steps = await undoSteps(db);
        for (const write of [
            () =>
                walkShapeRound({
                    db,
                    target: pageEnd(page),
                    shapeKey,
                    spots: 5,
                }),
            () =>
                slideShapeRound({
                    db,
                    target: pageEnd(page),
                    shapeKey,
                    spots: 0,
                }),
        ]) {
            const error = await write().catch((e: unknown) => e);
            expect(error).toBeInstanceOf(TimelineEditRefusedError);
            expect((error as TimelineEditRefusedError).refusal).toBe(
                "notSimple",
            );
            expect((error as TimelineEditRefusedError).marcherIds).toEqual([m]);
            // Nothing written, its move inside the walk included, and no undo step
            expect(await tables(db)).toEqual(before);
            expect(await undoSteps(db)).toBe(steps);
        }
    });

    it("every later part of an earlier walk cut in two whose part before the window took walks straight: no stale arc, and Basic can edit its page", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walkShapeRound({ db, target: range(9, 25), shapeKey, spots: 3 });
        await splitTimelineAtBeat({
            db,
            timelineId: (await moveOver(db, 9, 25)).id,
            beat: 21,
        });
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        const end25 = await at(db, members, 25);
        const again = await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 5,
        });
        expect(again.walking).toHaveLength(N);
        const r = await resolverOf(db);
        expectRoundTheCircle(r, members, range(9, 17), 5);
        // [17, 21] and [21, 25] both walk straight, to the same end spots
        members.forEach((member, i) => {
            const to = { x: end25[i]![0], y: end25[i]![1] };
            expect(near(r.positionAt(member, 25), to)).toBe(true);
            const p21 = r.positionAt(member, 21);
            expect(
                near(
                    r.positionAt(member, 23),
                    mid({ x: p21[0], y: p21[1] }, to),
                ),
            ).toBe(true);
        });
        expect(await unlinkedExactRoutes(db)).toEqual([]);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        // No path left there, so Basic can edit the page after
        expect(await lockedOn(db, { start: 17, end: 25 })).toEqual([]);
    });

    it("a Record take over exactly the first part of a walk cut in two leaves the part after it walking straight: no stale arc", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walkShapeRound({ db, target: range(9, 25), shapeKey, spots: 3 });
        await splitTimelineAtBeat({
            db,
            timelineId: (await moveOver(db, 9, 25)).id,
            beat: 21,
        });
        const end25 = await at(db, members, 25);
        const r9 = await resolverOf(db);
        const ticks = 12 * TICKS_PER_BEAT;
        const takes = members.map((marcherId) => {
            const [x, y] = r9.positionAt(marcherId, 9);
            const to = { x: x + 30, y: y + 10 };
            const samples = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
                tick: t * ticks,
                x: x + 30 * t,
                y: y + 10 * t + 20 * Math.sin(t * Math.PI),
            }));
            return {
                marcherId,
                to,
                path: exactPathFromSamples(samples, ticks, 0.1125)!,
            };
        });
        const written = await writeTake({
            database: db,
            start: 9,
            end: 21,
            paths: takes.map(({ marcherId, path }) => ({ marcherId, path })),
            moves: takes.map(({ marcherId, to }) => ({ marcherId, ...to })),
        });
        expect(written.saved).toHaveLength(N);
        const r = await resolverOf(db);
        // [21, 25] walks straight from the take's end to the same end spot
        takes.forEach(({ marcherId, to }, i) => {
            const end = { x: end25[i]![0], y: end25[i]![1] };
            expect(near(r.positionAt(marcherId, 25), end)).toBe(true);
            expect(near(r.positionAt(marcherId, 23), mid(to, end))).toBe(true);
        });
        // The only paths no walk names are the takes, on [9, 21]
        const A = schema.timeline_assignments;
        const L = schema.timeline_lanes;
        const lanes = await db.select().from(L).all();
        const rows = await db.select().from(A).all();
        const spans = (await unlinkedExactRoutes(db)).map((route) => {
            const lane = lanes.find((l) => l.route_id === route.id)!;
            const row = rows.find(
                (a) =>
                    a.transition_id === lane.transition_id &&
                    a.slot_index === lane.slot_index,
            )!;
            return [row.start_beat, row.end_beat];
        });
        expect(spans).toEqual(members.map(() => [9, 21]));
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("walking again over exactly the first part of an earlier walk cut in three replaces it, and the parts after it walk straight: no stale arc", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walkShapeRound({ db, target: range(9, 17), shapeKey, spots: 3 });
        await splitTimelineAtBeat({
            db,
            timelineId: (await moveOver(db, 9, 17)).id,
            beat: 11,
        });
        await splitTimelineAtBeat({
            db,
            timelineId: (await moveOver(db, 11, 17)).id,
            beat: 13,
        });
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        const [end13, end17] = [
            await at(db, members, 13),
            await at(db, members, 17),
        ];
        const again = await walkShapeRound({
            db,
            target: range(9, 11),
            shapeKey,
            spots: 5,
        });
        expect(again.walking).toHaveLength(N);
        const r = await resolverOf(db);
        expectRoundTheCircle(r, members, range(9, 11), 5);
        // [11, 13] and [13, 17] walk straight, to the same ends
        members.forEach((member, i) => {
            const p11 = r.positionAt(member, 11);
            const to13 = { x: end13[i]![0], y: end13[i]![1] };
            expect(
                near(
                    r.positionAt(member, 12),
                    mid({ x: p11[0], y: p11[1] }, to13),
                ),
            ).toBe(true);
            expect(
                near(r.positionAt(member, 17), {
                    x: end17[i]![0],
                    y: end17[i]![1],
                }),
            ).toBe(true);
        });
        expect(await unlinkedExactRoutes(db)).toEqual([]);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("a walker whose follow-the-leader line with others runs on past the window's end isn't walked: it goes on with the line", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const m = members[2]!;
        await lineOver15To19(db, members, m);
        const A = schema.timeline_assignments;
        const rowsOf = async (id: number) =>
            await db.select().from(A).where(eq(A.marcher_id, id)).all();
        const rowsBefore = await rowsOf(m);
        const beats = [9, 11, 13, 15, 16, 17, 18, 19, 21];
        const playedBy = async () => {
            const r = await resolverOf(db);
            return beats.map((b) => r.positionAt(m, b));
        };
        const played = await playedBy();
        const walked = await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 3,
        });
        expect(walked.straight).toEqual([{ marcherId: m, reason: "inLine" }]);
        expect(walked.walking).toHaveLength(N - 1);
        // Nothing of its changed: it plays as before
        expect(await rowsOf(m)).toEqual(rowsBefore);
        for (const [k, p] of (await playedBy()).entries())
            expect(near(p, { x: played[k]![0], y: played[k]![1] })).toBe(true);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    it("the slide leaves out a walker whose follow-the-leader line with others runs on past the window's end, as the walk does: its preview doesn't move it and a press on it doesn't grab the slide", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const m = members[2]!;
        await lineOver15To19(db, members, m);
        const base = await readShapeSlide({
            db,
            target: range(9, 17),
            shapeKey,
        });
        expect(base.inLine).toEqual([m]);
        expect(base.members.map((x) => x.marcherId)).toEqual(
            members.filter((id) => id !== m),
        );
        const slide: FollowSlide = {
            shapeKey,
            name: "Circle",
            target: range(9, 17),
            base,
            track: loopTrack(base.loop)!,
            spots: 0,
            grab: null,
            openedFor: "",
        };
        // The preview shows everyone else; a press where it stands lands on the loop, not on it
        expect(slidePositions(slide)).toHaveLength(N - 1);
        const [x, y] = (await resolverOf(db)).positionAt(m, 9);
        expect(slideHit(slide, { x, y }, 1)?.marcherId).toBeNull();
    });

    it("undo after walking again over a window that took the walkers out of a shared move restores every table", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await heldTo13(db, members);
        await walkShapeRound({ db, target: range(13, 21), shapeKey, spots: 3 });
        const before = await tables(db);
        await walkShapeRound({ db, target: range(9, 17), shapeKey, spots: 5 });
        await performUndo(db);
        expect(await tables(db)).toEqual(before);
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

    it("a walker's plain move from the window's start running past its end is cut at the window's end, so the walk plays and the rest goes on to where it went", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walkShapeRound({ db, target: range(9, 25), shapeKey, spots: 12 });
        // One member dragged off its end spot at 25: its row over [9, 25] isn't a walk any more,
        // and it still shares the move with the others
        const m = members[4]!;
        const [x, y] = (await resolverOf(db)).positionAt(m, 25);
        await moveMarchersInTarget({
            db,
            target: range(9, 25),
            moves: [{ marcherId: m, x: x + 6, y }],
        });
        const done = await walkShapeRound({
            db,
            target: range(9, 17),
            shapeKey,
            spots: 7,
        });
        expect(done.straight).toEqual([]);
        expect(done.walking).toHaveLength(N);
        const r = await resolverOf(db);
        expectRoundTheCircle(r, members, range(9, 17), 7);
        // The rest of its move walks on from the walk's end to where it was dragged
        const p17 = r.positionAt(m, 17);
        const to = { x: x + 6, y };
        expect(near(r.positionAt(m, 25), to)).toBe(true);
        expect(
            near(r.positionAt(m, 21), mid({ x: p17[0], y: p17[1] }, to)),
        ).toBe(true);
        const A = schema.timeline_assignments;
        expect(
            (await db.select().from(A).where(eq(A.marcher_id, m)).all())
                .filter((row) => row.start_beat < 25 && row.end_beat > 9)
                .map((row) => [row.start_beat, row.end_beat])
                .sort((a, b) => a[0]! - b[0]!),
        ).toEqual([
            [9, 17],
            [17, 25],
        ]);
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
