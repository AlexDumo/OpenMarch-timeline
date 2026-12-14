import { expect } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import {
    exactEnd,
    exactPieces,
    followExactEnds,
    type ExactPath,
    type XY,
} from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { outlineCircle, radiusOf } from "@/shapes/circle/circleGeometry";
import {
    performRedo,
    performUndo,
    resetTimelineChangeLog,
    transactionWithHistory,
} from "../history";
import { deleteShapeRecipeInTransaction } from "../shapeRecipes";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import type { TimelineWriteError } from "../timelineErrors";
import { MAX_WALK_LAPS } from "@/shapes/geometry/loopWalk";
import { drawRoute } from "../timelineRoutes";
import { holdOverWindow } from "../timelineHoldOverWindow";
import { resizeTimeline } from "../timelineResize";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import { walksAreTrue, SHAPE_WALK_ROLE } from "../shapeWalkUpkeep";
import {
    walkShapeRound,
    writeShapeWalksInTransaction,
} from "../timelineShapeWalk";
import { createTimelineAssignmentsInTransaction } from "../timelineAssignments";
import { createTimelineTransitionsInTransaction } from "../timelineTransitions";
import { updateTimelineSlotDestinationInTransaction } from "../timelineTransitionsInTransaction";
import {
    CENTER,
    circle,
    links,
    moves,
    firstMove,
    N,
    pathOf,
    placeCircle,
    placeCircleAtHome,
    playback,
    resolverOf,
    routeOf,
    spots,
    tables,
    walk,
    editCircle,
} from "./shapeWalkShow";

/**
 * Walking round a shape, the data (bean council D3, P5; #1208): twelve marchers placed in a
 * circle at the end of one move walk round it over the next (`walkShapeRound`), each landing the
 * same number of spots on, along the circle's own arcs (an exact path), linked to the shape. The
 * links come back with undo and redo; an edit of the shape's mark, or of a member's rows, works the
 * walks out again in the same edit (`keepLinkedWalksTrueInTransaction`); `walksAreTrue` finds a
 * stale path; a path drawn over a walk, a cut and the shape's mark going end the link and keep
 * the route.
 */

const near = (a: XY, b: { x: number; y: number }, tol = 1e-9) =>
    Math.hypot(a[0] - b.x, a[1] - b.y) <= tol;

describeDbTests("Walk round a shape: the data", (it) => {
    it("each member lands 3 spots on, along the circle's own arcs, with a link to the shape", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        expect(done.straight).toEqual([]);
        expect(done.walking.map((w) => w.marcherId).sort()).toEqual(
            [...members].sort(),
        );
        const { b } = await moves(db);
        const r = await resolverOf(db);
        const radius = radiusOf(circle, N);
        members.forEach((m, i) => {
            expect(near(r.positionAt(m, b.start_beat), spots[i]!)).toBe(true);
            expect(
                near(r.positionAt(m, b.end_beat), spots[(i + 3) % N]!, 1e-6),
            ).toBe(true);
            // Round the circle all the way, never across it
            for (let k = 1; k < 32; k++) {
                const p = r.positionAt(
                    m,
                    b.start_beat + ((b.end_beat - b.start_beat) * k) / 32,
                );
                expect(
                    Math.abs(
                        Math.hypot(p[0] - CENTER.x, p[1] - CENTER.y) - radius,
                    ),
                ).toBeLessThan(1e-6);
            }
        });
        for (const { routeId } of done.walking) {
            const path = (await pathOf(db, routeId))!;
            // One arc, the circle's own through the spots it passes, at an even pace (two keys)
            expect(path.shapes.map((s) => s.kind)).toEqual(["arc"]);
            expect(path.keys).toHaveLength(2);
        }
        const rows = await links(db);
        expect(rows).toHaveLength(N);
        for (const row of rows) {
            expect(row.kind).toBe("recipe");
            expect(JSON.parse(row.data!)).toEqual({
                v: 1,
                shapeKey,
                role: SHAPE_WALK_ROLE,
                spots: 3,
                // Counted on a loop of N spots, so a re-deal keeps the fraction (P6)
                n: N,
            });
        }
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("a lap lands everyone where they stood, having gone all the way round; a negative count goes the other way", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const lap = await walk(db, shapeKey, N);
        const { b } = await moves(db);
        let r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(near(r.positionAt(m, b.end_beat), spots[i]!, 1e-6)).toBe(
                true,
            ),
        );
        // Halfway, each is across the circle from where it started
        members.forEach((m, i) =>
            expect(
                near(
                    r.positionAt(m, (b.start_beat + b.end_beat) / 2),
                    spots[(i + N / 2) % N]!,
                    1e-6,
                ),
            ).toBe(true),
        );
        // A lap is two half turns, however many spots it passes
        const path = (await pathOf(db, lap.walking[0]!.routeId))!;
        expect(exactPieces(path)).toHaveLength(2);

        await performUndo(db);
        await walk(db, shapeKey, -2);
        r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(
                near(
                    r.positionAt(m, b.end_beat),
                    spots[(i - 2 + N) % N]!,
                    1e-6,
                ),
            ).toBe(true),
        );
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("link rows survive undo and redo, with the same ids", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        const before = await tables(db);
        await walk(db, shapeKey, 5);
        const after = await tables(db);
        expect(after.links).toHaveLength(N);

        await performUndo(db);
        expect(await tables(db)).toEqual(before);
        await performRedo(db);
        expect(await tables(db)).toEqual(after);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("editing the start mark works the walks out again in the same edit", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const walked = await tables(db);
        // The circle on the walk's first count twice as wide, its members moved onto it
        const bigger = outlineCircle(CENTER, 48, 0);
        await editCircle(db, shapeKey, members, bigger);
        expect(await walksAreTrue(db)).toEqual([]);
        const path = (await pathOf(db, done.walking[0]!.routeId))!;
        // Its arc runs round the bigger circle now
        const arc = exactPieces(path)![0]!;
        expect(arc.circle!.radius).toBeCloseTo(radiusOf(bigger, N), 9);
        // One undo step takes the mark and the walks back together
        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("a member's row changed works its walk out again; the others are left alone", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const [one, two] = done.walking;
        // Both paths stale (straight across), written around the upkeep
        const ticks = await moveTicks(db);
        const straight = (from: XY, to: XY): ExactPath => ({
            v: 1,
            from,
            shapes: [{ kind: "points", points: [to] }],
            keys: [
                { tick: 0, u: 0 },
                { tick: ticks, u: 1 },
            ],
        });
        for (const w of [one!, two!]) {
            const path = (await pathOf(db, w.routeId))!;
            const last = path.shapes.at(-1)!;
            const end = last.kind === "points" ? last.points.at(-1)! : last.to;
            await db
                .update(schema.timeline_routes)
                .set({
                    exact_path: JSON.stringify(straight(path.from, end)),
                })
                .where(eq(schema.timeline_routes.id, w.routeId))
                .run();
        }
        // Writes around the wrapper are forgotten, as when a file opens
        await resetTimelineChangeLog(db);
        expect(
            (await walksAreTrue(db)).map((u) => [u.marcherId, u.problem]),
        ).toEqual([
            [one!.marcherId, "stale"],
            [two!.marcherId, "stale"],
        ]);
        // An edit touching only the first's row
        const row = (await db
            .select()
            .from(schema.timeline_assignments)
            .where(eq(schema.timeline_assignments.marcher_id, one!.marcherId))
            .orderBy(asc(schema.timeline_assignments.end_beat))
            .all())!.at(-1)!;
        await transactionWithHistory(db, "touchRow", (tx) =>
            tx
                .update(schema.timeline_assignments)
                .set({ layer: sql`${schema.timeline_assignments.layer}` })
                .where(eq(schema.timeline_assignments.id, row.id))
                .run(),
        );
        expect(
            (await walksAreTrue(db)).map((u) => [u.marcherId, u.problem]),
        ).toEqual([[two!.marcherId, "stale"]]);
        expect(members).toContain(one!.marcherId);
    });

    it("a walk from page 1 stays true when two members swap starting spots there", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircleAtHome(db);
        const first = await firstMove(db);
        const done = await walkShapeRound({
            db,
            target: {
                kind: "range",
                start: first.start_beat,
                end: first.end_beat,
            },
            shapeKey,
            spots: 3,
        });
        expect(done.walking).toHaveLength(N);
        expect(await walksAreTrue(db)).toEqual([]);
        // A plain page-1 edit: the first two members trade starting spots
        await moveMarchersInTarget({
            db,
            target: { kind: "home" },
            moves: [
                { marcherId: members[0]!, x: spots[1]!.x, y: spots[1]!.y },
                { marcherId: members[1]!, x: spots[0]!.x, y: spots[0]!.y },
            ],
        });
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("Basic doesn't lock walkers: walking again replaces the walk, and a walker dragged at its end leaves it, walking straight", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b } = await moves(db);
        const page = { start: b.start_beat, end: b.end_beat };
        const atEnd = {
            kind: "point",
            beat: page.end,
            box: page,
        } as const;

        // Walking again on the page in Basic: the new walk replaces the old
        const again = await walkShapeRound({
            db,
            target: atEnd,
            shapeKey,
            spots: 5,
        });
        expect(again.straight).toEqual([]);
        expect(again.walking).toHaveLength(N);
        const rows = await links(db);
        expect(rows).toHaveLength(N);
        for (const row of rows) expect(JSON.parse(row.data!).spots).toBe(5);
        let r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(
                near(r.positionAt(m, page.end), spots[(i + 5) % N]!, 1e-6),
            ).toBe(true),
        );
        expect(await walksAreTrue(db)).toEqual([]);

        // A walker dragged at the walk's end in Basic: it walks straight there, the others go on
        const dragged = members[2]!;
        const from = r.positionAt(dragged, page.start);
        const to = { x: CENTER.x + 3, y: CENTER.y + 1 };
        await moveMarchersInTarget({
            db,
            target: atEnd,
            moves: [{ marcherId: dragged, ...to }],
        });
        expect(await links(db)).toHaveLength(N - 1);
        r = await resolverOf(db);
        const mid = r.positionAt(dragged, (page.start + page.end) / 2);
        expect(
            near(mid, {
                x: (from[0] + to.x) / 2,
                y: (from[1] + to.y) / 2,
            }),
        ).toBe(true);
        expect(near(r.positionAt(dragged, page.end), to)).toBe(true);
        expect(near(r.positionAt(members[3]!, page.end), spots[8]!, 1e-6)).toBe(
            true,
        );
        expect(await walksAreTrue(db)).toEqual([]);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("walking again over a walk cut in two replaces both halves: one fresh walk round the circle, dealt from the move's start", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b } = await moves(db);
        const span = { start: b.start_beat, end: b.end_beat };
        await walk(db, shapeKey, N);
        await splitTimelineAtBeat({
            db,
            timelineId: b.id,
            beat: span.start + 4,
        });
        expect(await links(db)).toHaveLength(2 * N);

        const again = await walkShapeRound({
            db,
            target: { kind: "range", ...span },
            shapeKey,
            spots: N,
        });
        expect(again.straight).toEqual([]);
        expect(again.walking).toHaveLength(N);
        // One link each, a whole walk: the halves went with their rows
        const rows = await links(db);
        expect(rows).toHaveLength(N);
        for (const row of rows)
            expect(JSON.parse(row.data!).part).toBe(undefined);
        expectRoundTheCircle(await resolverOf(db), members, span, 0);
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);
        await performUndo(db);
        expect(await links(db)).toHaveLength(2 * N);
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);
    });

    it("in Basic, walking again at the page's end over a walk to a count inside it lands on the spots dealt from the page's start", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b } = await moves(db);
        const page = { start: b.start_beat, end: b.end_beat };
        // Walk 3 with the playhead four counts into the page
        const first = await walkShapeRound({
            db,
            target: { kind: "point", beat: page.start + 4, box: page },
            shapeKey,
            spots: 3,
        });
        expect(first.walking).toHaveLength(N);
        expectRoundTheCircle(
            await resolverOf(db),
            members,
            { start: page.start, end: page.start + 4 },
            3,
        );

        // Walk 5 at the page's end: 5 on from where each stood at the page's start
        const again = await walkShapeRound({
            db,
            target: { kind: "point", beat: page.end, box: page },
            shapeKey,
            spots: 5,
        });
        expect(again.straight).toEqual([]);
        expect(again.walking).toHaveLength(N);
        expect(await links(db)).toHaveLength(N);
        expectRoundTheCircle(await resolverOf(db), members, page, 5);
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);
    });

    it("in Basic, walking again to a later count inside the page replaces the walk to an earlier one, and the page's end stays", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b } = await moves(db);
        const page = { start: b.start_beat, end: b.end_beat };
        await walkShapeRound({
            db,
            target: { kind: "point", beat: page.start + 2, box: page },
            shapeKey,
            spots: 3,
        });
        let r = await resolverOf(db);
        const pageEnd = members.map((m) => r.positionAt(m, page.end));

        const again = await walkShapeRound({
            db,
            target: { kind: "point", beat: page.start + 4, box: page },
            shapeKey,
            spots: 5,
        });
        expect(again.straight).toEqual([]);
        expect(again.walking).toHaveLength(N);
        expect(await links(db)).toHaveLength(N);
        r = await resolverOf(db);
        expectRoundTheCircle(
            r,
            members,
            { start: page.start, end: page.start + 4 },
            5,
        );
        members.forEach((m, i) =>
            expect(
                near(r.positionAt(m, page.end), {
                    x: pageEnd[i]![0],
                    y: pageEnd[i]![1],
                }),
            ).toBe(true),
        );
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);
    });

    it("in Basic, a drag inside a hold that grows out of a walk takes the dragged walker out of it", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b } = await moves(db);
        const page = { start: b.start_beat, end: b.end_beat };
        const count = page.start + 4;
        // Walk 3 to a count inside the page, then hold over the rest of it
        await walkShapeRound({
            db,
            target: { kind: "point", beat: count, box: page },
            shapeKey,
            spots: 3,
        });
        const held = await holdOverWindow({
            db,
            window: { start: count, end: page.end },
            marcherIds: members,
        });
        expect(held.held).toHaveLength(N);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);

        // A Basic drag at the page's end moves the hold's arrival, the walk's end: that walker
        // walks straight there instead, and holds; the others go on round
        const dragged = members[2]!;
        let r = await resolverOf(db);
        const from = r.positionAt(dragged, page.start);
        const to = { x: CENTER.x + 3, y: CENTER.y + 1 };
        await moveMarchersInTarget({
            db,
            target: { kind: "point", beat: page.end, box: page },
            moves: [{ marcherId: dragged, ...to }],
        });
        expect(await links(db)).toHaveLength(N - 1);
        r = await resolverOf(db);
        expect(near(r.positionAt(dragged, count), to)).toBe(true);
        expect(near(r.positionAt(dragged, page.end), to)).toBe(true);
        expect(
            near(r.positionAt(dragged, (page.start + count) / 2), {
                x: (from[0] + to.x) / 2,
                y: (from[1] + to.y) / 2,
            }),
        ).toBe(true);
        expect(near(r.positionAt(members[3]!, count), spots[6]!, 1e-6)).toBe(
            true,
        );
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);
    });

    it("walksAreTrue finds a walk whose walker no longer stands where its path starts, with or without the playback check", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        expect(await walksAreTrue(db, { playback: true })).toEqual([]);
        // The member's start spot moved under the walk with the upkeep left out: the stored path
        // is still the walk its link says, but it no longer starts where the member stands
        const { a } = await moves(db);
        const T = schema.timeline_transitions;
        const D = schema.timeline_slot_destinations;
        const A = schema.timeline_assignments;
        const row = (await db
            .select({ transitionId: A.transition_id, slot: A.slot_index })
            .from(A)
            .innerJoin(T, eq(T.id, A.transition_id))
            .where(and(eq(A.marcher_id, members[0]!), eq(T.timeline_id, a.id)))
            .get())!;
        await db
            .update(D)
            .set({ x: spots[0]!.x + 2 })
            .where(
                and(
                    eq(D.transition_id, row.transitionId),
                    eq(D.slot_index, row.slot),
                ),
            );
        // A member walks from the spot it stands on (P6): off it, its walk can't be worked out,
        // which the playback check (on by default) reports as the link's own check does
        for (const playback of [true, false]) {
            const untrue = await walksAreTrue(db, { playback });
            expect(untrue.map((u) => [u.marcherId, u.problem])).toEqual([
                [members[0], "offSpot"],
            ]);
        }
    });

    it("walksAreTrue finds a walk whose path doesn't end on its end spot, once, with or without the playback check", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        expect(await walksAreTrue(db)).toEqual([]);
        // The walk's stored path ending off its end spot, with the upkeep left out
        const route = (await links(db))[0]!.route_id;
        const path = JSON.parse(
            (await routeOf(db, route)).exact_path!,
        ) as ExactPath;
        const R = schema.timeline_routes;
        await db
            .update(R)
            .set({
                exact_path: JSON.stringify(
                    followExactEnds(path, {
                        to: [exactEnd(path)[0] + 2, exactEnd(path)[1]],
                    }),
                ),
            })
            .where(eq(R.id, route));
        expect(
            (await walksAreTrue(db, { playback: false })).map((u) => u.problem),
        ).toEqual(["stale"]);
        expect((await walksAreTrue(db)).map((u) => u.problem)).toEqual([
            "stale",
        ]);
    });

    it("a walk that can't be made is refused with words for the screen", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        const { a, b } = await moves(db);
        const refusal = async (
            target: TimelineEditTarget,
            count = 3,
        ): Promise<unknown> => {
            try {
                await walkShapeRound({ db, target, shapeKey, spots: count });
            } catch (e) {
                return (e as TimelineWriteError).text;
            }
            return undefined;
        };
        const window = (move: typeof b): TimelineEditTarget => ({
            kind: "range",
            start: move.start_beat,
            end: move.end_beat,
        });
        expect(await refusal({ kind: "home" })).toEqual({
            key: "timeline.refusals.walk.noMove",
        });
        // Placed at the end of a: not there where a starts
        expect(await refusal(window(a))).toEqual({
            key: "timeline.refusals.walk.notPlaced",
        });
        expect(await refusal(window(b), 0)).toEqual({
            key: "timeline.refusals.walk.spots",
            params: { most: N * MAX_WALK_LAPS },
        });
        expect(await links(db)).toEqual([]);
    });

    it("a member with two rows in the move gets its path on the row the walk picked, or none", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b } = await moves(db);
        // A second row of the first member's in the walk's move, from its start, ending a count
        // early and older than the row ending where the walk lands (that one written again): its
        // first row in the move isn't the one the walk picks, and plays on top of it (L-3)
        const m = members[0]!;
        const A = schema.timeline_assignments;
        const walked = (await db
            .select()
            .from(A)
            .innerJoin(
                schema.timeline_transitions,
                eq(schema.timeline_transitions.id, A.transition_id),
            )
            .where(
                and(
                    eq(A.marcher_id, m),
                    eq(schema.timeline_transitions.timeline_id, b.id),
                ),
            )
            .get())!.timeline_assignments;
        const other = await transactionWithHistory(db, "addRow", async (tx) => {
            await tx.delete(A).where(eq(A.id, walked.id));
            const [transition] = await createTimelineTransitionsInTransaction({
                tx,
                newTransitions: [
                    {
                        timelineId: b.id,
                        startBeat: b.start_beat,
                        endBeat: b.end_beat,
                        slotCount: 1,
                        destination: {
                            kind: "individual",
                            points: [[spots[3]!.x, spots[3]!.y]],
                        },
                    },
                ],
            });
            await createTimelineAssignmentsInTransaction({
                tx,
                newAssignments: [
                    {
                        marcherId: m,
                        transitionId: transition!.id,
                        slotIndex: 0,
                        startBeat: b.start_beat,
                        endBeat: b.end_beat - 1,
                        layer: 0,
                    },
                    {
                        marcherId: m,
                        transitionId: walked.transition_id,
                        slotIndex: walked.slot_index,
                        startBeat: walked.start_beat,
                        endBeat: walked.end_beat,
                        layer: 1,
                    },
                ],
            });
            return transition!.id;
        });
        const done = await transactionWithHistory(db, "walk", async (tx) => {
            const written = await writeShapeWalksInTransaction({
                tx,
                shapeKey,
                startBeat: b.start_beat,
                endBeat: b.end_beat,
                spots: 3,
                marcherIds: members,
            });
            // Each walker's end spot where its walk lands, as Walk round shape writes them (P6:
            // an end spot off where the walk ends makes its member leave)
            for (const lane of await tx
                .select()
                .from(schema.timeline_lanes)
                .all()) {
                const route = (await tx
                    .select()
                    .from(schema.timeline_routes)
                    .where(eq(schema.timeline_routes.id, lane.route_id))
                    .get())!;
                await updateTimelineSlotDestinationInTransaction({
                    tx,
                    transitionId: lane.transition_id,
                    slotIndex: lane.slot_index,
                    point: exactEnd(JSON.parse(route.exact_path!) as ExactPath),
                });
            }
            return written;
        });
        // The row the walk picked is played over by the member's own row on a higher layer
        // (`ownMove`, a move of its own inside the walk): that member walks straight, and its
        // path isn't written on the other row, unlinked
        expect(done.straight).toEqual([{ marcherId: m, reason: "ownMove" }]);
        expect(done.walking).toHaveLength(N - 1);
        const L = schema.timeline_lanes;
        const lanes = await db.select().from(L).all();
        expect(lanes).toHaveLength(N - 1);
        expect(lanes.some((l) => l.transition_id === other)).toBe(false);
        const linked = new Set((await links(db)).map((l) => l.route_id));
        expect(lanes.filter((l) => !linked.has(l.route_id))).toEqual([]);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("walksAreTrue finds a deliberately stale path", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const routeId = done.walking[4]!.routeId;
        const path = (await pathOf(db, routeId))!;
        const bent: ExactPath = {
            ...path,
            shapes: path.shapes.map((s) =>
                s.kind === "arc" ? { ...s, bend: s.bend * 0.9 } : s,
            ),
        };
        await db
            .update(schema.timeline_routes)
            .set({ exact_path: JSON.stringify(bent) })
            .where(eq(schema.timeline_routes.id, routeId))
            .run();
        expect(await walksAreTrue(db)).toEqual([
            {
                routeId,
                marcherId: done.walking[4]!.marcherId,
                problem: "stale",
            },
        ]);
    });

    it("a second walk starts from where the first left each member, on a count the shape only carries", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { c } = await moves(db);
        const second = await walkShapeRound({
            db,
            target: { kind: "range", start: c.start_beat, end: c.end_beat },
            shapeKey,
            spots: 2,
        });
        expect(second.straight).toEqual([]);
        const r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(
                near(r.positionAt(m, c.end_beat), spots[(i + 5) % N]!, 1e-6),
            ).toBe(true),
        );
        expect(await links(db)).toHaveLength(2 * N);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("a path drawn over a walk and the shape's mark going end the links and keep the routes as they play", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const { b } = await moves(db);

        // A path drawn over one member's walk: its link goes, the drawn path stays
        await drawRoute({
            db,
            timelineId: b.id,
            marcherId: done.walking[0]!.marcherId,
            points: [{ at: [CENTER.x, CENTER.y] }],
        });
        expect(await links(db)).toHaveLength(N - 1);
        expect(await pathOf(db, done.walking[0]!.routeId)).toBeNull();
        expect(await walksAreTrue(db)).toEqual([]);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);

        // The shape's mark deleted: every link ends, playback stays the same
        const played = await playback(db, members);
        await transactionWithHistory(db, "deleteShape", (tx) =>
            deleteShapeRecipeInTransaction(tx, shapeKey),
        );
        expect(await links(db)).toEqual([]);
        expect(await playback(db, members)).toEqual(played);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("a cut keeps the walk: both halves stay linked, each playing its stretch, and follow the shape", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b } = await moves(db);
        const before = await tables(db);
        await walk(db, shapeKey, 3);
        const span = { start: b.start_beat, end: b.end_beat };
        const whole = (span.end - span.start) * 480;
        const played = await playedOver(db, members, span);

        // Split two counts in: each member's walk is in two parts, linked, playing as before
        await splitTimelineAtBeat({
            db,
            timelineId: b.id,
            beat: span.start + 2,
        });
        const at = 2 * 480;
        let parts = (await links(db)).map((l) => JSON.parse(l.data!).part);
        expect(parts).toHaveLength(2 * N);
        expect(
            parts.filter((p) => p.from === 0 && p.to === at && p.of === whole),
        ).toHaveLength(N);
        expect(
            parts.filter(
                (p) => p.from === at && p.to === whole && p.of === whole,
            ),
        ).toHaveLength(N);
        expectSamePlay(await playedOver(db, members, span), played);
        expect(await walksAreTrue(db)).toEqual([]);

        // A cut of a cut: three parts, still the same walk
        await splitTimelineAtBeat({
            db,
            timelineId: (await moveAt(db, span.start + 2)).id,
            beat: span.start + 5,
        });
        parts = (await links(db)).map((l) => JSON.parse(l.data!).part);
        expect(parts).toHaveLength(3 * N);
        expect(
            parts.filter((p) => p.from === at && p.to === 5 * 480),
        ).toHaveLength(N);
        expectSamePlay(await playedOver(db, members, span), played);
        expect(await walksAreTrue(db)).toEqual([]);

        // The shape twice as wide on its own page: every part is worked out again from it, and
        // the parts still meet where the cuts are
        await editCircle(db, shapeKey, members, outlineCircle(CENTER, 48, 0));
        expect(await walksAreTrue(db)).toEqual([]);
        const byMember = await partsByMember(db);
        for (const chain of byMember.values()) {
            expect(chain).toHaveLength(3);
            for (let k = 1; k < chain.length; k++) {
                const end = pathEnd(chain[k - 1]!);
                expect(
                    Math.hypot(
                        end[0] - chain[k]!.from[0],
                        end[1] - chain[k]!.from[1],
                    ),
                ).toBeLessThan(1e-9);
            }
        }

        // The last part made shorter: it plays its stretch over its new length
        const last = await moveAt(db, span.start + 5);
        await resizeTimeline({
            db,
            timelineId: last.id,
            start: last.start_beat,
            end: last.end_beat - 1,
        });
        expect(await walksAreTrue(db)).toEqual([]);

        // A path drawn over the first part ends the walk: every part's link goes, the routes stay
        const first = (await moves(db)).b;
        await drawRoute({
            db,
            timelineId: first.id,
            marcherId: members[0]!,
            points: [{ at: [CENTER.x, CENTER.y] }],
        });
        expect(await links(db)).toHaveLength(3 * N - 3);
        expect(await walksAreTrue(db)).toEqual([]);

        // All of it undone: the show before the walk
        for (let i = 0; i < 6; i++) await performUndo(db);
        expect(await tables(db)).toEqual(before);
    });
});

/** The walk's move's length in ticks */
async function moveTicks(db: DbConnection): Promise<number> {
    const { b } = await moves(db);
    return (b.end_beat - b.start_beat) * 480;
}

/** Where each member is at every half count of `span` */
async function playedOver(
    db: DbConnection,
    members: readonly number[],
    span: { start: number; end: number },
): Promise<XY[]> {
    const r = await resolverOf(db);
    const out: XY[] = [];
    for (const m of members)
        for (let beat = span.start; beat <= span.end; beat += 0.5)
            out.push(r.positionAt(m, beat));
    return out;
}

/**
 * Every member goes round the circle over `span`, never across it, from its listed spot at the
 * start to the one `k` on at the end
 */
function expectRoundTheCircle(
    r: Awaited<ReturnType<typeof resolverOf>>,
    members: readonly number[],
    span: { start: number; end: number },
    k: number,
) {
    const radius = radiusOf(circle, N);
    members.forEach((m, i) => {
        expect(near(r.positionAt(m, span.start), spots[i]!, 1e-6)).toBe(true);
        expect(
            near(
                r.positionAt(m, span.end),
                spots[(((i + k) % N) + N) % N]!,
                1e-6,
            ),
        ).toBe(true);
        for (let j = 1; j < 32; j++) {
            const p = r.positionAt(
                m,
                span.start + ((span.end - span.start) * j) / 32,
            );
            expect(
                Math.abs(Math.hypot(p[0] - CENTER.x, p[1] - CENTER.y) - radius),
            ).toBeLessThan(1e-6);
        }
    });
}

function expectSamePlay(now: readonly XY[], was: readonly XY[]) {
    expect(now).toHaveLength(was.length);
    now.forEach((p, i) =>
        expect(Math.hypot(p[0] - was[i]![0], p[1] - was[i]![1])).toBeLessThan(
            1e-6,
        ),
    );
}

/** Each member's walk parts' paths, in count order */
async function partsByMember(db: DbConnection) {
    const rows = await db
        .select({
            exact: schema.timeline_routes.exact_path,
            start: schema.timeline_transitions.start_beat,
            marcherId: schema.timeline_assignments.marcher_id,
        })
        .from(schema.timeline_route_sources)
        .innerJoin(
            schema.timeline_routes,
            eq(
                schema.timeline_routes.id,
                schema.timeline_route_sources.route_id,
            ),
        )
        .innerJoin(
            schema.timeline_lanes,
            eq(schema.timeline_lanes.route_id, schema.timeline_routes.id),
        )
        .innerJoin(
            schema.timeline_transitions,
            eq(
                schema.timeline_transitions.id,
                schema.timeline_lanes.transition_id,
            ),
        )
        .innerJoin(
            schema.timeline_assignments,
            and(
                eq(
                    schema.timeline_assignments.transition_id,
                    schema.timeline_lanes.transition_id,
                ),
                eq(
                    schema.timeline_assignments.slot_index,
                    schema.timeline_lanes.slot_index,
                ),
            ),
        )
        .orderBy(asc(schema.timeline_transitions.start_beat))
        .all();
    const out = new Map<number, ExactPath[]>();
    for (const r of rows) {
        const list = out.get(r.marcherId) ?? [];
        list.push(JSON.parse(r.exact!) as ExactPath);
        out.set(r.marcherId, list);
    }
    return out;
}

/** Where an exact path ends */
const pathEnd = (path: ExactPath): XY => {
    const last = path.shapes.at(-1)!;
    return last.kind === "points" ? last.points.at(-1)! : last.to;
};

/** The move starting at `beat` */
async function moveAt(db: DbConnection, beat: number) {
    return (await db
        .select()
        .from(schema.timelines)
        .where(eq(schema.timelines.start_beat, beat))
        .get())!;
}
