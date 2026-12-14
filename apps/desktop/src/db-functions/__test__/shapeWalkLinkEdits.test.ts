import { expect, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
    exactEnd,
    frameMotion,
    type ExactPath,
    type RouteGeometry,
} from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import {
    circleSpots,
    outlineCircle,
    radiusOf,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { transactionWithHistory } from "../history";
import {
    deleteShapeRecipeInTransaction,
    readShapeMarks,
    saveShapeRecipeInTransaction,
} from "../shapeRecipes";
import {
    onShapeWalkReport,
    walkLinkOf,
    walksAreTrue,
} from "../shapeWalkUpkeep";
import { holdFromPreviousPage } from "../timelineHoldFromPrevious";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import { unlinkShapeWalks, walkShapeRound } from "../timelineShapeWalk";
import {
    circle,
    dragAsCanvas,
    editCircle,
    expectStraight,
    expectWalkRound,
    firstMove,
    links,
    moves,
    N,
    near,
    placeCircle,
    placeCircleAtHome,
    reported,
    resolverOf,
    spots,
    walk,
} from "./shapeWalkShow";

/**
 * The link (P6, #1208) through the edits the app makes, from the review of #1754: a walker's end
 * spot dragged as the canvas drags it, the walk's own mark where it ends and a mark the designer
 * placed there (P8), laps kept as a fraction of the loop when members join or leave, a member
 * leaving a walk cut in two, joiners (after the start mark is deleted, Held over the walk, many at
 * once), Unlink twice, a report listener that throws, chained walks walked again, and drags and
 * swaps where the walk starts, page 1 included.
 */

/** The owner's circle on page 14 made bigger, turned and moved (#1208, 2026-12-07) */
const EDITED = outlineCircle({ x: 430, y: 280 }, 36, Math.PI / 6);

const range = (move: {
    start_beat: number;
    end_beat: number;
}): TimelineEditTarget => ({
    kind: "range",
    start: move.start_beat,
    end: move.end_beat,
});

/** Basic's edit at a move's end, on its page */
const pointAtEnd = (move: {
    start_beat: number;
    end_beat: number;
}): TimelineEditTarget => ({
    kind: "point",
    beat: move.end_beat,
    box: { start: move.start_beat, end: move.end_beat },
});

/** The shape's mark at count `beat`, if it has one there */
async function markAt(db: DbConnection, shapeKey: number, beat: number) {
    return (await readShapeMarks(db, [shapeKey])).find(
        (m) => Math.abs(m.beat - beat) < 1e-9,
    );
}

/** Every walk link's data, read */
async function walkLinks(db: DbConnection) {
    return (await links(db)).map((l) => walkLinkOf(l.data)!);
}

/** How many undo steps there are */
const undoGroups = async (db: DbConnection): Promise<number> =>
    (
        await db
            .select({
                n: sql<number>`COUNT(DISTINCT ${schema.history_undo.history_group})`,
            })
            .from(schema.history_undo)
            .get()
    )?.n ?? 0;

/**
 * Every linked walk plays as stored: its path starts where its member stands where the move starts
 * and ends on its end spot (carried there by its frame, if it has one: P8's bean), so playback
 * never bends a walk off its shape
 */
async function expectPlaysAsStored(db: DbConnection) {
    const S = schema.timeline_route_sources;
    const R = schema.timeline_routes;
    const L = schema.timeline_lanes;
    const T = schema.timeline_transitions;
    const A = schema.timeline_assignments;
    const rows = await db
        .select({
            path: R.exact_path,
            geometry: R.geometry,
            start: T.start_beat,
            end: T.end_beat,
            marcher: A.marcher_id,
        })
        .from(S)
        .innerJoin(R, eq(R.id, S.route_id))
        .innerJoin(L, and(eq(L.route_id, S.route_id), isNull(L.offset_x)))
        .innerJoin(T, eq(T.id, L.transition_id))
        .innerJoin(
            A,
            and(
                eq(A.transition_id, T.id),
                eq(A.slot_index, L.slot_index),
                eq(A.start_beat, T.start_beat),
            ),
        )
        .where(
            and(
                eq(S.kind, "recipe"),
                sql`json_extract(${S.data}, '$.role') = 'walk'`,
            ),
        )
        .all();
    expect(rows.length).toBe((await links(db)).length);
    const r = await resolverOf(db);
    for (const row of rows) {
        const path = JSON.parse(row.path!) as ExactPath;
        const from = r.positionAt(row.marcher, row.start);
        const to = r.positionAt(row.marcher, row.end);
        expect(near(from, { x: path.from[0], y: path.from[1] }, 1e-4)).toBe(
            true,
        );
        const { frame } = JSON.parse(row.geometry) as RouteGeometry;
        const end = frame
            ? frameMotion(frame).push(1, exactEnd(path))
            : exactEnd(path);
        expect(near(to, { x: end[0], y: end[1] }, 1e-4)).toBe(true);
    }
}

/** `marcherId` walks straight from `start` to `end` */
async function expectStraightOver(
    db: DbConnection,
    marcherId: number,
    start: number,
    end: number,
) {
    const r = await resolverOf(db);
    const A = r.positionAt(marcherId, start);
    const B = r.positionAt(marcherId, end);
    for (let k = 1; k < 8; k++) {
        const f = k / 8;
        expect(
            near(r.positionAt(marcherId, start + (end - start) * f), {
                x: A[0] + (B[0] - A[0]) * f,
                y: A[1] + (B[1] - A[1]) * f,
            }),
        ).toBe(true);
    }
}

/** Each of `members` (in slot order on `params`) stands `count` spots on at `beat` */
async function expectLandsOn(
    db: DbConnection,
    members: readonly number[],
    params: CircleParams,
    n: number,
    count: number,
    beat: number,
    slotOf: (i: number) => number = (i) => i,
) {
    const at = circleSpots(params, n);
    const r = await resolverOf(db);
    members.forEach((m, i) => {
        const want = at[(((slotOf(i) + count) % n) + n) % n]!;
        expect(near(r.positionAt(m, beat), want)).toBe(true);
    });
}

describeDbTests(
    "Walk round a shape: the link through the app's edits",
    (it) => {
        it("a walker's end spot dragged off as the canvas drags it leaves; the walk's own end mark doesn't hold the others, and follows the shape when it's edited", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const [gone, ...rest] = members;

            const did = await reported(() =>
                dragAsCanvas(db, range(b), b.end_beat, [
                    { marcherId: gone!, x: 600, y: 300 },
                ]),
            );
            expect(did.ended).toEqual([
                { shapeKey, marcherId: gone, reason: "offSpot" },
            ]);
            // The canvas saved a mark of the circle where the walk ends, without the one dragged off
            const end = (await markAt(db, shapeKey, b.end_beat))!;
            expect(end.members.map((m) => m.marcherId)).not.toContain(gone);
            await expectStraight(db, gone!);
            expect(await links(db)).toHaveLength(N - 1);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);

            // The circle edited where the walk starts: the others go round the new one and their end
            // spots move with them; the end mark follows
            const edited = await reported(() =>
                editCircle(db, shapeKey, members, EDITED),
            );
            expect(edited.ended).toEqual([]);
            expect(edited.endsMoved).toHaveLength(N - 1);
            await expectLandsOn(
                db,
                rest,
                EDITED,
                N,
                3,
                b.end_beat,
                (i) => i + 1,
            );
            const followed = (await markAt(db, shapeKey, b.end_beat))!;
            const start = (await markAt(
                db,
                shapeKey,
                (await moves(db)).a.end_beat,
            ))!;
            expect(followed.id).toBe(end.id);
            expect(followed.params).toEqual(start.params);
            expect(
                new Map(followed.members.map((m) => [m.marcherId, m.slot])),
            ).toEqual(new Map(rest.map((m, i) => [m, (i + 1 + 3) % N])));
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("a mark the designer placed where the walk ends (turned there) keeps its end spots when the start shape is edited (P8's)", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const r = await resolverOf(db);
            await transactionWithHistory(db, "turnAtEnd", (tx) =>
                saveShapeRecipeInTransaction({
                    tx,
                    beat: b.end_beat,
                    shapeKey,
                    recipe: {
                        kind: "circle",
                        kindVersion: 2,
                        params: { ...circle, spots: N, drawnTurn: Math.PI / 6 },
                        orderMode: "keep",
                        reverse: false,
                    },
                    members: members.map((marcherId, i) => {
                        const [x, y] = r.positionAt(marcherId, b.end_beat);
                        return { marcherId, slot: (i + 3) % N, x, y };
                    }),
                }),
            );
            const before = members.map((m) => r.positionAt(m, b.end_beat));

            const edited = await reported(() =>
                editCircle(db, shapeKey, members, EDITED),
            );
            expect(edited.endsMoved).toEqual([]);
            expect(edited.ended).toEqual([]);
            const after = await resolverOf(db);
            members.forEach((m, i) =>
                expect(after.positionAt(m, b.end_beat)).toEqual(before[i]),
            );
            // Each walk goes round the edited circle in a frame that carries it onto the kept end
            // spot (P8's bean), so it plays as stored (the playback check)
            await expectPlaysAsStored(db);
            expect(await walksAreTrue(db)).toEqual([]);
        });

        it("one lap of 12 with a 13th joining stays one lap, of 13", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const extra = (await resolverOf(db)).marcherIds()[N]!;
            const { b } = await moves(db);

            // One lap of 12, a 13th joins: one lap of 13
            await walk(db, shapeKey, N);
            const joined = await reported(() =>
                editCircle(db, shapeKey, [...members, extra], circle),
            );
            expect(joined.joined.map((j) => j.marcherId)).toEqual([extra]);
            expect(joined.ended).toEqual([]);
            for (const link of await walkLinks(db))
                expect([link.spots, link.n]).toEqual([N + 1, N + 1]);
            await expectLandsOn(
                db,
                [...members, extra],
                circle,
                N + 1,
                0,
                b.end_beat,
            );
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("3 spots of 12 with a 13th joining is 3 spots of 13", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const extra = (await resolverOf(db)).marcherIds()[N]!;
            const { b } = await moves(db);
            await walk(db, shapeKey, 3);
            await editCircle(db, shapeKey, [...members, extra], circle);
            for (const link of await walkLinks(db))
                expect([link.spots, link.n]).toEqual([3, N + 1]);
            await expectLandsOn(
                db,
                [...members, extra],
                circle,
                N + 1,
                3,
                b.end_beat,
            );
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("8 laps of 12 with one taken out is 88 of 11: the others keep walking", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const { b } = await moves(db);
            const [out, ...rest] = members;
            await walk(db, shapeKey, 8 * N);
            const did = await reported(() =>
                editCircle(db, shapeKey, rest, circle),
            );
            expect(did.ended).toEqual([
                { shapeKey, marcherId: out, reason: "notMember" },
            ]);
            expect(await links(db)).toHaveLength(N - 1);
            for (const link of await walkLinks(db))
                expect([link.spots, link.n]).toEqual([88, N - 1]);
            await expectLandsOn(db, rest, circle, N - 1, 88, b.end_beat);
            await expectStraight(db, out!);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("a member leaving a walk cut in two walks straight over both halves, taken out where it starts or dragged off where it ends", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const cut = b.start_beat + 2;
            await splitTimelineAtBeat({ db, timelineId: b.id, beat: cut });
            expect(await links(db)).toHaveLength(2 * N);
            const [out, last, ...rest] = members;

            // Taken out where the walk starts: both halves end, and both go straight
            const taken = await reported(() =>
                editCircle(db, shapeKey, [last!, ...rest], circle),
            );
            expect(
                taken.ended
                    .filter((e) => e.marcherId === out)
                    .map((e) => e.reason),
            ).toEqual(["notMember", "notMember"]);
            await expectStraightOver(db, out!, b.start_beat, cut);
            await expectStraightOver(db, out!, cut, b.end_beat);
            expect(await links(db)).toHaveLength(2 * (N - 1));

            // Dragged off its end spot as the canvas drags it: both halves of its walk go
            const dragged = await reported(() =>
                dragAsCanvas(
                    db,
                    { kind: "range", start: cut, end: b.end_beat },
                    b.end_beat,
                    [{ marcherId: last!, x: 600, y: 300 }],
                ),
            );
            expect(
                dragged.ended
                    .filter((e) => e.marcherId === last)
                    .map((e) => e.reason),
            ).toEqual(["offSpot", "offSpot"]);
            await expectStraightOver(db, last!, b.start_beat, cut);
            await expectStraightOver(db, last!, cut, b.end_beat);
            expect(await links(db)).toHaveLength(2 * (N - 2));
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("the walk's start mark deleted: a member the shape's earlier mark lists, on its spot there, joins", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const { b, c } = await moves(db);
            // Everyone stands on the circle over the second move; a mark where the third starts leaves
            // the first member out, and the walk goes round it over the third
            await holdFromPreviousPage({
                db,
                pageBox: { start: b.start_beat, end: b.end_beat },
                marcherIds: members,
            });
            const [x, ...rest] = members;
            const mark = await transactionWithHistory(db, "mark", (tx) =>
                saveShapeRecipeInTransaction({
                    tx,
                    beat: b.end_beat,
                    shapeKey,
                    recipe: {
                        kind: "circle",
                        kindVersion: 2,
                        params: { ...circle, spots: N },
                        orderMode: "keep",
                        reverse: false,
                    },
                    members: rest.map((marcherId, i) => ({
                        marcherId,
                        slot: i + 1,
                        x: spots[i + 1]!.x,
                        y: spots[i + 1]!.y,
                    })),
                }),
            );
            await walkShapeRound({ db, target: range(c), shapeKey, spots: 3 });
            expect(await links(db)).toHaveLength(N - 1);

            const did = await reported(() =>
                transactionWithHistory(db, "deleteMark", (tx) =>
                    deleteShapeRecipeInTransaction(tx, mark),
                ),
            );
            expect(did.joined.map((j) => j.marcherId)).toEqual([x]);
            expect(await links(db)).toHaveLength(N);
            await expectLandsOn(db, members, circle, N, 3, c.end_beat);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("a joiner Held over the walk and after keeps its hold after the walk, on its end spot", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const extra = (await resolverOf(db)).marcherIds()[N]!;
            const { b, c } = await moves(db);
            await holdFromPreviousPage({
                db,
                pageBox: { start: b.start_beat, end: b.end_beat },
                marcherIds: [extra],
            });
            await holdFromPreviousPage({
                db,
                pageBox: { start: c.start_beat, end: c.end_beat },
                marcherIds: [extra],
            });
            const H = schema.timeline_held_marks;
            const heldOver = async (start: number, end: number) =>
                (await db.select().from(H).all()).some(
                    (h) =>
                        h.marcher_id === extra &&
                        h.start_beat <= start + 1e-9 &&
                        h.end_beat >= end - 1e-9,
                );
            expect(await heldOver(b.start_beat, c.end_beat)).toBe(true);
            await walk(db, shapeKey, 3);

            const did = await reported(() =>
                editCircle(db, shapeKey, [...members, extra], circle),
            );
            expect(did.joined.map((j) => j.marcherId)).toEqual([extra]);
            // It walks the walk's move, then is Held after it, where it landed
            expect(await heldOver(c.start_beat, c.end_beat)).toBe(true);
            expect(await heldOver(b.start_beat, b.end_beat)).toBe(false);
            const r = await resolverOf(db);
            const landed = r.positionAt(extra, b.end_beat);
            expect(r.positionAt(extra, c.end_beat)).toEqual(landed);
            expect(
                near(landed, circleSpots(circle, N + 1)[(N + 3) % (N + 1)]!),
            ).toBe(true);
            expect(await walksAreTrue(db)).toEqual([]);
        });

        it("several members added at once join in one write: every one walks, the spots are dealt again, and 3 spots of 12 are 4 of 15", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const added = (await resolverOf(db)).marcherIds().slice(N, N + 3);
            expect(added).toHaveLength(3);
            const { b } = await moves(db);
            await walk(db, shapeKey, 3);
            const did = await reported(() =>
                editCircle(db, shapeKey, [...members, ...added], circle),
            );
            expect(did.joined.map((j) => j.marcherId).sort()).toEqual(
                [...added].sort(),
            );
            await expectLandsOn(
                db,
                [...members, ...added],
                circle,
                N + 3,
                4,
                b.end_beat,
            );
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("Unlink on a walk already unlinked does nothing: no error, no undo step", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const routeId = (await links(db))[0]!.route_id;
            expect(
                await unlinkShapeWalks({ db, routeIds: [routeId] }),
            ).toHaveLength(1);
            const steps = await undoGroups(db);
            expect(await unlinkShapeWalks({ db, routeIds: [routeId] })).toEqual(
                [],
            );
            expect(await undoGroups(db)).toBe(steps);
        });

        it("a report listener that throws doesn't fail the edit, and the others still hear the report", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const errors = vi
                .spyOn(console, "error")
                .mockImplementation(() => {});
            const stop = onShapeWalkReport(() => {
                throw new Error("a listener's own mistake");
            });
            try {
                const did = await reported(() =>
                    editCircle(db, shapeKey, members, EDITED),
                );
                expect(did.endsMoved).toHaveLength(N);
                expect(errors).toHaveBeenCalled();
            } finally {
                stop();
                errors.mockRestore();
            }
            await expectWalkRound(db, members, EDITED, 3);
        });

        it("chained walks walked again: page 2 by 3, page 3 by −2, then page 2 to 5; page 3 goes on −2 from where page 2 now ends, on the circle", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const { b, c } = await moves(db);
            await walk(db, shapeKey, 3);
            await walkShapeRound({ db, target: range(c), shapeKey, spots: -2 });
            await expectLandsOn(db, members, circle, N, 1, c.end_beat);

            await walkShapeRound({ db, target: range(b), shapeKey, spots: 5 });
            await expectLandsOn(db, members, circle, N, 5, b.end_beat);
            await expectLandsOn(db, members, circle, N, 3, c.end_beat);
            // On the circle all through page 3
            const r = await resolverOf(db);
            const radius = radiusOf(circle, N);
            for (const m of members)
                for (let k = 1; k < 16; k++) {
                    const p = r.positionAt(
                        m,
                        c.start_beat + ((c.end_beat - c.start_beat) * k) / 16,
                    );
                    expect(
                        Math.abs(
                            Math.hypot(
                                p[0] - circle.center.x,
                                p[1] - circle.center.y,
                            ) - radius,
                        ),
                    ).toBeLessThan(1e-6);
                }
            const third = (await walkLinks(db)).filter((l) => l.spots === -2);
            expect(third).toHaveLength(N);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        for (const basic of [false, true])
            it(`a member dragged a little off its spot where the walk starts, as the canvas drags it${basic ? " in Basic" : ""}, leaves and walks straight`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey, members } = await placeCircle(db);
                await walk(db, shapeKey, 3);
                const { a } = await moves(db);
                const [m, ...rest] = members;
                const r = await resolverOf(db);
                const [x, y] = r.positionAt(m!, a.end_beat);
                const did = await reported(() =>
                    dragAsCanvas(
                        db,
                        basic ? pointAtEnd(a) : range(a),
                        a.end_beat,
                        [{ marcherId: m!, x: x + 3, y }],
                    ),
                );
                expect(did.ended.map((e) => e.marcherId)).toEqual([m]);
                await expectStraight(db, m!);
                expect(await links(db)).toHaveLength(N - 1);
                await expectLandsOn(
                    db,
                    rest,
                    circle,
                    N,
                    3,
                    (await moves(db)).b.end_beat,
                    (i) => i + 1,
                );
                expect(await walksAreTrue(db)).toEqual([]);
                await expectPlaysAsStored(db);
            });

        for (const where of ["start", "end"] as const)
            it(`a member nudged a hair where the walk ${where === "start" ? "starts" : "ends"} (still on its spot) stays on the walk, and its path is on its spots exactly, so it plays as stored`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey, members } = await placeCircle(db);
                await walk(db, shapeKey, 3);
                const { a, b } = await moves(db);
                const move = where === "start" ? a : b;
                const m = members[0]!;
                const [x, y] = (await resolverOf(db)).positionAt(
                    m,
                    move.end_beat,
                );
                const did = await reported(() =>
                    moveMarchersInTarget({
                        db,
                        target: range(move),
                        moves: [{ marcherId: m, x: x + 0.004, y }],
                        keepUnchanged: true,
                    }),
                );
                expect(did.ended).toEqual([]);
                expect(await links(db)).toHaveLength(N);
                // The playback check (on by default): it starts where the member stands and ends
                // on its end spot
                expect(await walksAreTrue(db)).toEqual([]);
                await expectPlaysAsStored(db);
            });

        for (const canvas of [false, true])
            it(`page 1: a member nudged off its starting spot${canvas ? " as the canvas drags it" : ""} leaves the walk and walks straight; two members trading starting spots walk from where they stand or walk straight, never off the circle`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey, members } = await placeCircleAtHome(db);
                const first = await firstMove(db);
                await walkShapeRound({
                    db,
                    target: range(first),
                    shapeKey,
                    spots: 3,
                });
                expect(await links(db)).toHaveLength(N);
                const r = await resolverOf(db);
                const at = (id: number) => {
                    const [x, y] = r.positionAt(id, 0);
                    return { x, y };
                };
                const drag = (
                    moves: { marcherId: number; x: number; y: number }[],
                ) =>
                    canvas
                        ? dragAsCanvas(db, { kind: "home" }, 0, moves)
                        : moveMarchersInTarget({
                              db,
                              target: { kind: "home" },
                              moves,
                          });

                const nudged = members[0]!;
                const did = await reported(() =>
                    drag([
                        {
                            marcherId: nudged,
                            x: at(nudged).x + 3,
                            y: at(nudged).y,
                        },
                    ]),
                );
                expect(did.ended.map((e) => e.marcherId)).toEqual([nudged]);
                await expectStraightOver(
                    db,
                    nudged,
                    first.start_beat,
                    first.end_beat,
                );
                expect(await walksAreTrue(db)).toEqual([]);
                await expectPlaysAsStored(db);

                const [p, q] = [members[1]!, members[2]!];
                const P = at(p);
                const Q = at(q);
                await drag([
                    { marcherId: p, ...Q },
                    { marcherId: q, ...P },
                ]);
                expect(await walksAreTrue(db)).toEqual([]);
                await expectPlaysAsStored(db);
            });
    },
);
