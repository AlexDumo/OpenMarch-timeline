import { expect, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
    exactEnd,
    frameMotion,
    TICKS_PER_BEAT,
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
import { performUndo, transactionWithHistory } from "../history";
import { exactPathFromSamples } from "@/pathways/recordedPath";
import { writeTake, type TakeWritten } from "@/pathways/recordTakeWrite";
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
import { shapeTurnState, shapeTurnsOutOfTrue } from "../shapeTurnUpkeep";
import { holdFromPreviousPage } from "../timelineHoldFromPrevious";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import {
    slideShapeRound,
    unlinkShapeWalks,
    walkShapeRound,
} from "../timelineShapeWalk";
import {
    CENTER,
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

/**
 * A mark the designer places where the walk ends (P8): the circle turned as drawn there, each
 * member listed where it lands, so it owns the walk's end spots
 */
async function turnAtEnd(
    db: DbConnection,
    shapeKey: number,
    members: readonly number[],
    count = 3,
) {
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
                return { marcherId, slot: (i + count) % N, x, y };
            }),
        }),
    );
}

/**
 * The shape's mark at count `beat` lists each member on a spot of its own, where it stands there
 * (`ON_SPOT`)
 */
async function expectMarkOnSpots(
    db: DbConnection,
    shapeKey: number,
    beat: number,
) {
    const mark = (await markAt(db, shapeKey, beat))!;
    const slots = mark.members.map((m) => m.slot);
    expect(new Set(slots).size).toBe(slots.length);
    const r = await resolverOf(db);
    for (const m of mark.members) {
        const [x, y] = r.positionAt(m.marcherId, beat);
        expect([
            m.marcherId,
            Math.abs(x - m.x) <= 0.01 && Math.abs(y - m.y) <= 0.01,
        ]).toEqual([m.marcherId, true]);
    }
    return mark;
}

/**
 * Another shape (Y, a small circle of its own) placed at the end of `move` with the marchers
 * `ids` moved onto its spots, turned as drawn by `turn`; a mark of shape `shapeKey` when given.
 * Its key.
 */
async function placeOther(
    db: DbConnection,
    ids: readonly number[],
    move: { start_beat: number; end_beat: number },
    turn = 0,
    shapeKey?: number,
) {
    const params = outlineCircle({ x: 300, y: 200 }, 12, 0);
    const at = circleSpots(params, ids.length);
    let key = shapeKey ?? -1;
    await moveMarchersInTarget({
        db,
        target: range(move),
        moves: ids.map((marcherId, i) => ({
            marcherId,
            x: at[i]!.x,
            y: at[i]!.y,
        })),
        keepUnchanged: true,
        afterWrite: async (tx, beat) => {
            key = await saveShapeRecipeInTransaction({
                tx,
                beat,
                ...(shapeKey === undefined ? {} : { shapeKey }),
                recipe: {
                    kind: "circle",
                    kindVersion: 2,
                    params: {
                        ...params,
                        spots: ids.length,
                        ...(turn ? { drawnTurn: turn } : {}),
                    },
                    orderMode: "keep",
                    reverse: false,
                },
                members: ids.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: at[i]!.x,
                    y: at[i]!.y,
                })),
            });
        },
    });
    return key;
}

/** Where each of `ids` stands over `[from, to]`, sampled */
async function sampled(
    db: DbConnection,
    ids: readonly number[],
    from: number,
    to: number,
) {
    const r = await resolverOf(db);
    return ids.flatMap((m) =>
        Array.from({ length: 33 }, (_, k) =>
            r.positionAt(m, from + ((to - from) * k) / 32),
        ),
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
    expect(rows.length).toBe(
        (await links(db)).filter((l) => walkLinkOf(l.data)).length,
    );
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

        for (const repro of ["unlinked", "draggedOffStart"] as const)
            it(`the walk's own end mark follows it listing nobody off their spot, nor two on one spot: ${repro === "unlinked" ? "a walker unlinked, then a 13th added where the walk starts" : "a walker dragged off where the walk starts, then the shape dealt again to 11"}`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey, members } = await placeCircle(db);
                const walked = await walk(db, shapeKey, 3);
                const { a, b } = await moves(db);
                // The walk's own mark where it ends: a walker dragged off its end spot
                await dragAsCanvas(db, range(b), b.end_beat, [
                    { marcherId: members[0]!, x: 600, y: 300 },
                ]);
                const other = members[repro === "unlinked" ? 9 : 5]!;
                if (repro === "unlinked") {
                    await unlinkShapeWalks({
                        db,
                        routeIds: [
                            walked.walking.find((w) => w.marcherId === other)!
                                .routeId,
                        ],
                    });
                    const extra = (await resolverOf(db)).marcherIds()[N]!;
                    await editCircle(db, shapeKey, [...members, extra], circle);
                } else {
                    const [x, y] = (await resolverOf(db)).positionAt(
                        other,
                        a.end_beat,
                    );
                    await dragAsCanvas(db, range(a), a.end_beat, [
                        { marcherId: other, x: x + 3, y },
                    ]);
                    await editCircle(
                        db,
                        shapeKey,
                        members.filter((m) => m !== other),
                        circle,
                    );
                }
                const mark = await expectMarkOnSpots(db, shapeKey, b.end_beat);
                expect(mark.members.map((m) => m.marcherId)).not.toContain(
                    other,
                );
                expect(await walksAreTrue(db)).toEqual([]);
                await expectPlaysAsStored(db);
            });

        it("a walker dragged off its end spot: the page is walked and slid again, not refused, and everyone goes round from their spots", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            await dragAsCanvas(db, range(b), b.end_beat, [
                { marcherId: members[0]!, x: 600, y: 300 },
            ]);
            // The walk's own mark where it ends, saved as the walker left the circle there
            expect(await markAt(db, shapeKey, b.end_beat)).toBeDefined();

            await walk(db, shapeKey, 5);
            await expectWalkRound(db, members, circle, 5);
            expect(await links(db)).toHaveLength(N);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);

            // Dragged off again, then the slide on the page (Basic)
            await dragAsCanvas(db, pointAtEnd(b), b.end_beat, [
                { marcherId: members[1]!, x: 600, y: 300 },
            ]);
            await slideShapeRound({
                db,
                target: pointAtEnd(b),
                shapeKey,
                spots: -2,
            });
            await expectWalkRound(db, members, circle, -2 + N);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("a turn from the walk's own end mark: the start shape edited, the end mark follows the walk and its riders turn from where the walk now ends", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b, c } = await moves(db);
            // The walk's own mark where it ends: a walker dragged off its end spot
            await dragAsCanvas(db, range(b), b.end_beat, [
                { marcherId: members[0]!, x: 600, y: 300 },
            ]);
            const own = (await markAt(db, shapeKey, b.end_beat))!;
            expect(own.members).toHaveLength(N - 1);
            // The circle turned on the next page: the others ride the turn from the walk's end
            const turn = Math.PI / 6;
            const params = outlineCircle(CENTER, 24, turn);
            const at = circleSpots(params, N);
            await moveMarchersInTarget({
                db,
                target: range(c),
                moves: own.members.map((m) => ({
                    marcherId: m.marcherId,
                    x: at[m.slot]!.x,
                    y: at[m.slot]!.y,
                })),
                keepUnchanged: true,
                afterWrite: async (tx, beat) => {
                    await saveShapeRecipeInTransaction({
                        tx,
                        beat,
                        shapeKey,
                        recipe: {
                            kind: "circle",
                            kindVersion: 2,
                            params: { ...params, spots: N, drawnTurn: turn },
                            orderMode: "keep",
                            reverse: false,
                        },
                        members: own.members.map((m) => ({
                            marcherId: m.marcherId,
                            slot: m.slot,
                            x: at[m.slot]!.x,
                            y: at[m.slot]!.y,
                        })),
                    });
                },
            });
            expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
            const riders = (await links(db)).filter(
                (l) => JSON.parse(l.data!).role === "blend",
            );
            expect(riders).toHaveLength(N - 1);

            // Moved: the turn after it is still a turn (one the size changes in is P8's)
            await editCircle(
                db,
                shapeKey,
                members,
                outlineCircle({ x: 430, y: 280 }, 24, 0),
            );
            // The end mark followed the walk onto the edited circle, and the turn is laid from it
            expect((await markAt(db, shapeKey, b.end_beat))!.params).toEqual(
                (await markAt(db, shapeKey, (await moves(db)).a.end_beat))!
                    .params,
            );
            expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
            // Each rider leaves from where its walk ends, along its turn
            const r = await resolverOf(db);
            for (const { marcherId } of own.members) {
                const end = r.positionAt(marcherId, b.end_beat);
                const next = r.positionAt(marcherId, b.end_beat + 1e-3);
                expect(
                    Math.hypot(next[0] - end[0], next[1] - end[1]),
                ).toBeLessThan(0.05);
            }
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

        for (const canvas of [false, true])
            it(`a mark the designer placed where the walk ends: a member dragged off its end spot there${canvas ? " as the canvas drags it" : ""} leaves and walks straight (D6)`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey, members } = await placeCircle(db);
                await walk(db, shapeKey, 3);
                const { b } = await moves(db);
                await turnAtEnd(db, shapeKey, members);
                const gone = members[0]!;
                const drag = [{ marcherId: gone, x: 600, y: 300 }];
                const did = await reported(() =>
                    canvas
                        ? dragAsCanvas(db, range(b), b.end_beat, drag)
                        : moveMarchersInTarget({
                              db,
                              target: range(b),
                              moves: drag,
                              keepUnchanged: true,
                          }),
                );
                expect(did.ended).toEqual([
                    { shapeKey, marcherId: gone, reason: "offSpot" },
                ]);
                await expectStraight(db, gone);
                expect(await links(db)).toHaveLength(N - 1);
                expect(await walksAreTrue(db)).toEqual([]);
                await expectPlaysAsStored(db);
            });

        it("the designer turns the circle a quarter where the walk ends, its members moved onto its spots: the walk rides the turn (the bean, P8), each lands on its spot, nobody walks straight and no path playback bends (fuzz seed -106190714)", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const turned = {
                ...circle,
                rotation: circle.rotation - Math.PI / 2,
            };
            const at = circleSpots(turned, N);
            const on = members.map((marcherId, i) => {
                const slot = (i + 3) % N;
                return { marcherId, slot, x: at[slot]!.x, y: at[slot]!.y };
            });
            // As the app writes an edit of the shape there: the members moved onto the turned
            // circle's spots, and the mark saved with them
            const did = await reported(() =>
                moveMarchersInTarget({
                    db,
                    target: range(b),
                    moves: on.map(({ marcherId, x, y }) => ({
                        marcherId,
                        x,
                        y,
                    })),
                    keepUnchanged: true,
                    afterWrite: async (tx, written) => {
                        await saveShapeRecipeInTransaction({
                            tx,
                            beat: written,
                            shapeKey,
                            recipe: {
                                kind: "circle",
                                kindVersion: 2,
                                params: {
                                    ...turned,
                                    spots: N,
                                    drawnTurn: -Math.PI / 2,
                                },
                                orderMode: "keep",
                                reverse: false,
                            },
                            members: on,
                        });
                    },
                }),
            );
            // A frame fits the turn, so `endOffWalk` (no frame can land a member) never comes up
            expect(did.ended).toEqual([]);
            expect(await links(db)).toHaveLength(N);
            const r = await resolverOf(db);
            for (const { marcherId, x, y } of on)
                expect(
                    near(r.positionAt(marcherId, b.end_beat), { x, y }),
                ).toBe(true);
            expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        });

        it("a mark the designer placed where the walk ends: a member added where the walk starts doesn't join, the report says why (`endMarkSet`), and the walkers keep their end spots", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const extra = (await resolverOf(db)).marcherIds()[N]!;
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            await turnAtEnd(db, shapeKey, members);
            const r = await resolverOf(db);
            const ends = members.map((m) => r.positionAt(m, b.end_beat));

            const did = await reported(() =>
                editCircle(db, shapeKey, [...members, extra], circle),
            );
            expect(did.joined).toEqual([]);
            expect(did.straight).toEqual([
                { shapeKey, marcherId: extra, reason: "endMarkSet" },
            ]);
            expect(did.ended).toEqual([]);
            expect(await links(db)).toHaveLength(N);
            await expectStraight(db, extra);
            const after = await resolverOf(db);
            members.forEach((m, i) =>
                expect(after.positionAt(m, b.end_beat)).toEqual(ends[i]),
            );
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("the walk's own end mark (a walker dragged off its end spot): a member added where the walk starts joins as before, and the end mark follows, one to a spot", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const extra = (await resolverOf(db)).marcherIds()[N]!;
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            await dragAsCanvas(db, range(b), b.end_beat, [
                { marcherId: members[0]!, x: 600, y: 300 },
            ]);
            expect(
                (await markAt(db, shapeKey, b.end_beat))!.members,
            ).toHaveLength(N - 1);

            const did = await reported(() =>
                editCircle(db, shapeKey, [...members, extra], circle),
            );
            expect(did.joined.map((j) => j.marcherId)).toEqual([extra]);
            expect(did.straight).toEqual([]);
            expect(did.ended).toEqual([]);
            // The 11 still walking and the joiner, dealt again round 13 spots
            expect(await links(db)).toHaveLength(N);
            const end = await expectMarkOnSpots(db, shapeKey, b.end_beat);
            expect(end.members.map((m) => m.marcherId)).toContain(extra);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("two members on one spot of a carried circle: walked round from there, one walks from the spot and the other walks straight (`sharedSpot`), so the walk's own end mark lists one to a spot", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const { b, c } = await moves(db);
            const [first, second] = members;
            const was = (await resolverOf(db)).positionAt(second!, c.end_beat);
            // Where the circle is only carried to (the move after its mark), two of it on one spot
            await moveMarchersInTarget({
                db,
                target: range(b),
                moves: members.map((marcherId, i) => ({
                    marcherId,
                    x: spots[i === 1 ? 0 : i]!.x,
                    y: spots[i === 1 ? 0 : i]!.y,
                })),
            });
            const walked = await walkShapeRound({
                db,
                target: range(c),
                shapeKey,
                spots: 3,
            });
            expect(walked.straight).toEqual([
                { marcherId: second, reason: "sharedSpot" },
            ]);
            expect(walked.walking.map((w) => w.marcherId).sort()).toEqual(
                members.filter((m) => m !== second).sort(),
            );
            // The one the circle lists on the spot walks from it; the other does as it did
            const r = await resolverOf(db);
            expect(near(r.positionAt(first!, c.end_beat), spots[3]!)).toBe(
                true,
            );
            expect(r.positionAt(second!, c.end_beat)).toEqual(was);

            // A third dragged off its end spot: the walk's own end mark, one to a spot
            await dragAsCanvas(db, range(c), c.end_beat, [
                { marcherId: members[5]!, x: 600, y: 300 },
            ]);
            await expectMarkOnSpots(db, shapeKey, c.end_beat);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("a walk from a carried circle: a member moved onto another's spot where it starts leaves (`sharedSpot`) and walks straight, and the one the circle lists on that spot walks on", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const { b, c } = await moves(db);
            const [first, second] = members;
            // The circle carried on to where the next move starts, and walked round from there
            await moveMarchersInTarget({
                db,
                target: range(b),
                moves: members.map((marcherId, i) => ({
                    marcherId,
                    x: spots[i]!.x,
                    y: spots[i]!.y,
                })),
            });
            await walkShapeRound({ db, target: range(c), shapeKey, spots: 3 });
            expect(await links(db)).toHaveLength(N);

            const did = await reported(() =>
                moveMarchersInTarget({
                    db,
                    target: range(b),
                    moves: [
                        { marcherId: second!, x: spots[0]!.x, y: spots[0]!.y },
                    ],
                    keepUnchanged: true,
                }),
            );
            expect(did.ended).toEqual([
                { shapeKey, marcherId: second, reason: "sharedSpot" },
            ]);
            expect(await links(db)).toHaveLength(N - 1);
            await expectStraightOver(db, second!, c.start_beat, c.end_beat);
            const r = await resolverOf(db);
            expect(near(r.positionAt(first!, c.end_beat), spots[3]!)).toBe(
                true,
            );
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        for (const edit of ["walked again", "split inside the walk"] as const)
            it(`a turn on the next page goes on from wherever the walk ends: the walk ${edit}, every rider still rides it`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey } = await placeCircle(db);
                await walk(db, shapeKey, 3);
                const { a, b, c } = await moves(db);
                // The circle turned where the next move ends, each member on its slot of the
                // walk's start: they ride the turn on from the walk's end
                const start = (await markAt(db, shapeKey, a.end_beat))!;
                const turn = Math.PI / 6;
                const params = outlineCircle(CENTER, 24, turn);
                const at = circleSpots(params, N);
                const listed = start.members.map(({ marcherId, slot }) => ({
                    marcherId,
                    slot,
                    x: at[slot]!.x,
                    y: at[slot]!.y,
                }));
                await moveMarchersInTarget({
                    db,
                    target: range(c),
                    moves: listed,
                    keepUnchanged: true,
                    afterWrite: async (tx, beat) => {
                        await saveShapeRecipeInTransaction({
                            tx,
                            beat,
                            shapeKey,
                            recipe: {
                                kind: "circle",
                                kindVersion: 2,
                                params: {
                                    ...params,
                                    spots: N,
                                    drawnTurn: turn,
                                },
                                orderMode: "keep",
                                reverse: false,
                            },
                            members: listed,
                        });
                    },
                });
                const riders = async () =>
                    (await links(db)).filter(
                        (l) => JSON.parse(l.data!).role === "blend",
                    ).length;
                expect(await riders()).toBe(N);
                const before = await shapeTurnState(db);

                if (edit === "walked again") await walk(db, shapeKey, 5);
                else
                    await splitTimelineAtBeat({
                        db,
                        timelineId: b.id,
                        beat: b.start_beat + 3,
                    });
                // The walk's end spots are the walk's, not stops of the members' own (D5)
                expect(await shapeTurnsOutOfTrue(db, before)).toEqual({
                    lay: 0,
                    end: 0,
                });
                expect(await riders()).toBe(N);
                expect(await walksAreTrue(db)).toEqual([]);
            });

        for (const basic of [false, true])
            it(`a turn where the next move ends, that move walked to a count inside its page, then this one${basic ? " in Basic" : ""}: the members' moves left between the walks still ride the turn (#1796)`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey } = await placeCircle(db);
                await walk(db, shapeKey, 3);
                const { a, b, c } = await moves(db);
                // The circle turned where the next move ends, each member on its slot of the
                // walk's start
                const there = (await markAt(db, shapeKey, a.end_beat))!;
                const turn = Math.PI / 6;
                const params = outlineCircle(CENTER, 24, turn);
                const at = circleSpots(params, N);
                const listed = there.members.map(({ marcherId, slot }) => ({
                    marcherId,
                    slot,
                    x: at[slot]!.x,
                    y: at[slot]!.y,
                }));
                await moveMarchersInTarget({
                    db,
                    target: range(c),
                    moves: listed,
                    keepUnchanged: true,
                    afterWrite: async (tx, beat) => {
                        await saveShapeRecipeInTransaction({
                            tx,
                            beat,
                            shapeKey,
                            recipe: {
                                kind: "circle",
                                kindVersion: 2,
                                params: {
                                    ...params,
                                    spots: N,
                                    drawnTurn: turn,
                                },
                                orderMode: "keep",
                                reverse: false,
                            },
                            members: listed,
                        });
                    },
                });
                const riders = async () =>
                    (await links(db)).filter(
                        (l) => JSON.parse(l.data!).role === "blend",
                    ).length;
                // The next move walked back one spot over its first 3 counts: the rest of it
                // rides the turn
                await walkShapeRound({
                    db,
                    target: {
                        kind: "range",
                        start: c.start_beat,
                        end: c.start_beat + 3,
                    },
                    shapeKey,
                    spots: -1,
                });
                expect(await riders()).toBe(N);
                const before = await shapeTurnState(db);

                // This move walked on two spots over its first 5 counts. Its members leave the
                // group's move, which hands their slots to the marchers left on it: the pieces
                // left to them until the next walk end where the group's move ended, which isn't a
                // stop set by hand, so they ride the turn from there too
                const window = {
                    start_beat: b.start_beat,
                    end_beat: b.start_beat + 5,
                };
                await walkShapeRound({
                    db,
                    target: basic
                        ? {
                              kind: "point",
                              beat: window.end_beat,
                              box: { start: b.start_beat, end: b.end_beat },
                          }
                        : range(window),
                    shapeKey,
                    spots: 2,
                });
                expect(await shapeTurnsOutOfTrue(db, before)).toEqual({
                    lay: 0,
                    end: 0,
                });
                // Each member rides its piece of this move and the next move's rest
                expect(await riders()).toBe(2 * N);
                expect(await walksAreTrue(db)).toEqual([]);
                // and stands on its spot of the turned circle where the turn ends
                const end = (await markAt(db, shapeKey, c.end_beat))!;
                const r = await resolverOf(db);
                for (const { marcherId, x, y } of end.members)
                    expect(
                        near(r.positionAt(marcherId, c.end_beat), { x, y }),
                    ).toBe(true);
                await expectPlaysAsStored(db);
            });

        for (const window of ["page", "two pages"] as const)
            it(`another shape taking members inside the walk's window (${window}): they're left out, reported taken, and do as they did; that shape's marks and turn are untouched`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey, members } = await placeCircle(db);
                const { a, b, c } = await moves(db);
                // Y takes six of the circle's members at the end of the next move, and turns
                // over the one after
                const six = members.slice(6);
                const y = await placeOther(db, six, b);
                await placeOther(db, six, c, Math.PI / 6, y);
                const marksBefore = await readShapeMarks(db, [y]);
                const end = window === "page" ? b.end_beat : c.end_beat;
                const before = await sampled(db, six, a.end_beat, c.end_beat);
                expect(await shapeTurnsOutOfTrue(db)).toEqual({
                    lay: 0,
                    end: 0,
                });

                const result = await walkShapeRound({
                    db,
                    target: { kind: "range", start: a.end_beat, end },
                    shapeKey,
                    spots: 3,
                });
                expect(result.walking.map((w) => w.marcherId)).toEqual(
                    members.slice(0, 6),
                );
                expect(result.straight).toEqual(
                    six.map((marcherId) => ({ marcherId, reason: "taken" })),
                );
                expect(await readShapeMarks(db, [y])).toEqual(marksBefore);
                expect(await sampled(db, six, a.end_beat, c.end_beat)).toEqual(
                    before,
                );
                expect(await shapeTurnsOutOfTrue(db)).toEqual({
                    lay: 0,
                    end: 0,
                });
                expect(await walksAreTrue(db)).toEqual([]);
                await expectPlaysAsStored(db);
            });

        it("another shape placed inside a walk's move takes its members there: the invariant finds them, and the upkeep has them leave, walking straight", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const six = members.slice(6);
            const r = await resolverOf(db);
            const mark = (
                tx: Parameters<typeof saveShapeRecipeInTransaction>[0]["tx"],
            ) =>
                saveShapeRecipeInTransaction({
                    tx,
                    beat: b.end_beat,
                    recipe: {
                        kind: "circle",
                        kindVersion: 2,
                        params: {
                            ...outlineCircle({ x: 300, y: 200 }, 12, 0),
                            spots: six.length,
                        },
                        orderMode: "keep",
                        reverse: false,
                    },
                    // Listed where they stand: only who's in it changes
                    members: six.map((marcherId, slot) => {
                        const [x, y] = r.positionAt(marcherId, b.end_beat);
                        return { marcherId, slot, x, y };
                    }),
                });
            // Written with no upkeep, the invariant finds each of them
            const y = await db.transaction(async (tx) => await mark(tx));
            expect(
                (await walksAreTrue(db)).map((w) => [w.marcherId, w.problem]),
            ).toEqual(six.map((m) => [m, "taken"]));
            await db
                .delete(schema.timeline_shape_recipes)
                .where(eq(schema.timeline_shape_recipes.shape_key, y));
            expect(await walksAreTrue(db)).toEqual([]);

            // Placed as an edit: they leave the walk and walk straight to the same spots
            const did = await reported(() =>
                transactionWithHistory(db, "placeOther", (tx) => mark(tx)),
            );
            expect(did.ended).toEqual(
                six.map((marcherId) => ({
                    shapeKey,
                    marcherId,
                    reason: "taken",
                })),
            );
            for (const m of six) await expectStraight(db, m);
            expect(await links(db)).toHaveLength(N - 6);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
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

        it("6 of 12, one taken out and put back, is 6 of 12 again: a walk scales from how it was slid, so it never drifts", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            const [out, ...rest] = members;
            await walk(db, shapeKey, 6);
            await editCircle(db, shapeKey, rest, circle);
            for (const link of await walkLinks(db))
                expect([link.spots, link.n, link.spots0, link.n0]).toEqual([
                    6,
                    N - 1,
                    6,
                    N,
                ]);

            const back = await reported(() =>
                editCircle(db, shapeKey, members, circle),
            );
            expect(back.joined.map((j) => j.marcherId)).toEqual([out]);
            expect(await links(db)).toHaveLength(N);
            for (const link of await walkLinks(db))
                expect(link).toEqual({
                    v: 1,
                    shapeKey,
                    role: "walk",
                    spots: 6,
                    n: N,
                });
            await expectWalkRound(db, members, circle, 6);

            // Out and back again, and one more out: every link scales from 6 of 12, so the joiner
            // walks with the others
            await editCircle(db, shapeKey, rest, circle);
            await editCircle(db, shapeKey, members, circle);
            await editCircle(db, shapeKey, members.slice(0, N - 2), circle);
            for (const link of await walkLinks(db))
                expect([link.spots, link.n, link.spots0, link.n0]).toEqual([
                    5,
                    N - 2,
                    6,
                    N,
                ]);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);

            // Slid again (typed or dragged): it's slid as that, of the loop as it is
            await walk(db, shapeKey, 4);
            for (const link of await walkLinks(db))
                expect([link.spots, link.n, link.spots0]).toEqual([
                    4,
                    N - 2,
                    undefined,
                ]);
            expect(await walksAreTrue(db)).toEqual([]);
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

        it("a walk cut in two: an Expert move at the end of its first part is the member's own move inside the walk, so it leaves both parts (`ownMove`) and the second never starts off where it stands (fuzz seed 1759087430)", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const cut = b.start_beat + 3;
            await splitTimelineAtBeat({ db, timelineId: b.id, beat: cut });
            expect(await links(db)).toHaveLength(2 * N);
            const m = members[0]!;
            const stop = { x: CENTER.x + 3, y: CENTER.y + 7 };
            const did = await reported(() =>
                moveMarchersInTarget({
                    db,
                    target: { kind: "range", start: cut - 1, end: cut },
                    moves: [{ marcherId: m, ...stop }],
                }),
            );
            expect(
                did.ended.filter((e) => e.marcherId === m).map((e) => e.reason),
            ).toEqual(["ownMove", "ownMove"]);
            expect(did.ended.filter((e) => e.marcherId !== m)).toEqual([]);
            expect(await links(db)).toHaveLength(2 * (N - 1));
            expect(await walksAreTrue(db)).toEqual([]);
            expect(near((await resolverOf(db)).positionAt(m, cut), stop)).toBe(
                true,
            );
            await expectStraightOver(db, m, cut, b.end_beat);
            await expectPlaysAsStored(db);
        });

        it("a Record take over the middle of a walk is the walker's own move there: its link ends (`ownMove`), the take plays, and the others go on round", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const m = members[0]!;
            const start = b.start_beat + 2;
            const end = b.start_beat + 6;
            const [x, y] = (await resolverOf(db)).positionAt(m, start);
            const to = { x: x + 12, y: y - 30 };
            const ticks = (end - start) * TICKS_PER_BEAT;
            const samples = [];
            for (let tick = 0; tick <= ticks; tick += 16) {
                const t = tick / ticks;
                samples.push({
                    tick,
                    x: x + (to.x - x) * t + 10 * Math.sin(t * Math.PI),
                    y: y + (to.y - y) * t,
                });
            }
            const path = exactPathFromSamples(samples, ticks, 0.1125)!;
            let written: TakeWritten | null = null;
            const did = await reported(async () => {
                written = await writeTake({
                    database: db,
                    start,
                    end,
                    paths: [{ marcherId: m, path }],
                    moves: [{ marcherId: m, ...to }],
                });
            });
            expect(written!.saved).toEqual([m]);
            expect(did.ended).toEqual([
                { shapeKey, marcherId: m, reason: "ownMove" },
            ]);
            expect(await links(db)).toHaveLength(N - 1);
            expect(await walksAreTrue(db)).toEqual([]);
            const r = await resolverOf(db);
            expect(near(r.positionAt(m, end), to)).toBe(true);
            expect(near(r.positionAt(m, b.end_beat), spots[3]!)).toBe(true);
            const radius = radiusOf(circle, N);
            for (const other of members.slice(1)) {
                const [ox, oy] = r.positionAt(other, start + 1);
                expect(Math.hypot(ox - CENTER.x, oy - CENTER.y)).toBeCloseTo(
                    radius,
                    6,
                );
            }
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

        it("two hair nudges where the walk ends add up: as far off as a nudge that leaves, the member leaves and walks straight", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const m = members[0]!;
            const nudge = async () => {
                const [x, y] = (await resolverOf(db)).positionAt(m, b.end_beat);
                return await reported(() =>
                    moveMarchersInTarget({
                        db,
                        target: range(b),
                        moves: [{ marcherId: m, x: x + 0.008, y }],
                        keepUnchanged: true,
                    }),
                );
            };
            expect((await nudge()).ended).toEqual([]);
            expect(await walksAreTrue(db)).toEqual([]);

            const again = await nudge();
            expect(again.ended).toEqual([
                { shapeKey, marcherId: m, reason: "offSpot" },
            ]);
            expect(again.endsMoved).toEqual([]);
            await expectStraight(db, m);
            const [x] = (await resolverOf(db)).positionAt(m, b.end_beat);
            expect(x).toBeCloseTo(spots[3]!.x + 0.016, 9);
            expect(await links(db)).toHaveLength(N - 1);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectPlaysAsStored(db);
        });

        it("an Expert move set inside a walk ends that walker's link (its own stop): it walks straight, the others go on round, and undo brings the walk back", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const m = members[0]!;
            const inner = { start: b.start_beat + 2, end: b.start_beat + 6 };
            const stop = { x: CENTER.x + 3, y: CENTER.y + 7 };
            const did = await reported(() =>
                moveMarchersInTarget({
                    db,
                    target: { kind: "range", ...inner },
                    moves: [{ marcherId: m, ...stop }],
                }),
            );
            expect(did.ended).toEqual([
                { shapeKey, marcherId: m, reason: "ownMove" },
            ]);
            expect(await links(db)).toHaveLength(N - 1);
            expect(await walksAreTrue(db)).toEqual([]);
            // Straight from its spot to its end spot, its own stop played over the middle
            const r = await resolverOf(db);
            expect(near(r.positionAt(m, b.start_beat), spots[0]!)).toBe(true);
            expect(near(r.positionAt(m, b.end_beat), spots[3]!)).toBe(true);
            const f = 1 / (b.end_beat - b.start_beat);
            expect(
                near(r.positionAt(m, b.start_beat + 1), {
                    x: spots[0]!.x + (spots[3]!.x - spots[0]!.x) * f,
                    y: spots[0]!.y + (spots[3]!.y - spots[0]!.y) * f,
                }),
            ).toBe(true);
            expect(near(r.positionAt(m, inner.end), stop)).toBe(true);
            // The others go on round the circle
            const radius = radiusOf(circle, N);
            for (const other of members.slice(1)) {
                const [x, y] = r.positionAt(
                    other,
                    (b.start_beat + b.end_beat) / 2,
                );
                expect(Math.hypot(x - CENTER.x, y - CENTER.y)).toBeCloseTo(
                    radius,
                    6,
                );
            }

            await performUndo(db);
            expect(await links(db)).toHaveLength(N);
            expect(await walksAreTrue(db)).toEqual([]);
            await expectWalkRound(db, members, circle, 3);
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
