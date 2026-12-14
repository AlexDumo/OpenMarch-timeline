import { afterEach, describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
    type ExactPath,
    type RouteFrame,
    type RouteGeometry,
    type XY,
} from "@openmarch/core";
import { DbConnection, describeDbTests } from "@/test/base";
import {
    circleSpots,
    outlineCircle,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { arcTool } from "@/shapes/arc/arcTool";
import { withBend, withEnds, withStretch } from "@/shapes/arc/arcGeometry";
import { boxTool } from "@/shapes/box/boxTool";
import { filesBox } from "@/shapes/box/boxGeometry";
import { withMode } from "@/shapes/distribute/modes";
import { withDrawnTurn } from "@/shapes/frame/drawnTurn";
import { loopSpot, loopSpots } from "@/shapes/geometry/loopWalk";
import type { LineParams } from "@/shapes/line/lineGeometry";
import { placedOf } from "@/shapes/placed/placedBox";
import { writeMatchPreviousPage } from "@/shapes/placed/matchPreviousPage";
import type { ToolEnv } from "@/shapes/tool/toolKind";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
} from "@/timeline/timelineStore";
import { performRedo, performUndo } from "../history";
import {
    readShapeMarks,
    saveShapeRecipeInTransaction,
    type ShapeRecipeRecord,
    type StoredShapeRecipe,
} from "../shapeRecipes";
import {
    ownsEndSpots,
    playsAsWhole,
    walkLinkOf,
    walksAreTrue,
} from "../shapeWalkUpkeep";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import type { TimelineWriteError } from "../timelineErrors";
import {
    CENTER,
    circle,
    dragAsCanvas,
    editCircle,
    expectStraight,
    expectWalkRound,
    links,
    moves,
    N,
    near,
    placeCircle,
    playback,
    reported,
    resolverOf,
    routeOf,
    spots,
    tables,
    walk,
} from "./shapeWalkShow";

/**
 * **The bean** (#1174, bean council P8): a walk round a shape whose designer placed a mark of it
 * where the walk ends, turned, moved, made bigger or stretched, rides the frame from the shape
 * where it starts to that mark. Each member's route keeps the static walk round the start shape
 * and gets `frame`; the resolver carries the walk, so each lands on its end spot exactly and the
 * members keep even gaps all the way. Make shape match previous page puts the static walk back,
 * another form there unlinks the walk (its members walk straight), and Split at a count inside it
 * keeps both halves riding their share of the frame.
 */

afterEach(() => stopTimelineResolver());

const TAU = 2 * Math.PI;
const env: ToolEnv = {
    stepPx: 10,
    snap: false,
    pull: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};

/**
 * The show's circle turned by `k` spots' angle about its center, so its slot `s` stands where
 * slot `s + k` stood, with the turn as drawn
 */
function turnedBy(k: number): CircleParams {
    for (const sign of [1, -1]) {
        const rotation = (sign * k * TAU) / N;
        const params = outlineCircle(CENTER, 24, rotation);
        const at = circleSpots(params, N);
        if (at.every((p, s) => near([p.x, p.y], spots[(s + k + N) % N]!)))
            return withDrawnTurn(params, rotation);
    }
    throw new Error(`no turn of the circle puts slot 0 on slot ${k}`);
}

const circleRecipe = (params: CircleParams, n = N): ShapeRecipeRecord => ({
    kind: "circle",
    kindVersion: 2,
    params: { ...params, spots: n },
    orderMode: "keep",
    reverse: false,
});

/** The walk's move, as Expert edits it, or Basic at its end */
async function walkTarget(
    db: DbConnection,
    basic = false,
): Promise<TimelineEditTarget> {
    const { b } = await moves(db);
    return basic
        ? {
              kind: "point",
              beat: b.end_beat,
              box: { start: b.start_beat, end: b.end_beat },
          }
        : { kind: "range", start: b.start_beat, end: b.end_beat };
}

/**
 * The designer's mark of the shape where the walk ends, as the app writes an edit of the shape
 * there: `members` (in their start slot order) moved onto `recipe`'s spots `at`, member `i` on
 * slot `(i + slide) % N`, and the mark saved over the one there (if any), in one edit; `range`:
 * the move to edit, ending where the walk ends (the walk's move by default)
 */
async function markWalkEnd(
    db: DbConnection,
    shapeKey: number,
    members: readonly number[],
    recipe: ShapeRecipeRecord,
    at: readonly { x: number; y: number }[],
    slide: number,
    basic = false,
    range?: { start: number; end: number },
) {
    const { b } = await moves(db);
    const end = range?.end ?? b.end_beat;
    const there = (await readShapeMarks(db, [shapeKey])).find(
        (m) => Math.abs(m.beat - end) < 1e-9,
    );
    const slotOf = (i: number) => (((i + slide) % N) + N) % N;
    await moveMarchersInTarget({
        db,
        target: range
            ? { kind: "range", ...range }
            : await walkTarget(db, basic),
        moves: members.map((marcherId, i) => ({
            marcherId,
            x: at[slotOf(i)]!.x,
            y: at[slotOf(i)]!.y,
        })),
        keepUnchanged: true,
        afterWrite: async (tx, beat) => {
            await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe,
                shapeKey,
                ...(there ? { replaces: there.id } : {}),
                members: members.map((marcherId, i) => ({
                    marcherId,
                    slot: slotOf(i),
                    x: at[slotOf(i)]!.x,
                    y: at[slotOf(i)]!.y,
                })),
            });
        },
    });
}

/** The circle turned by `k` spots' angle where the walk (sliding `slide`) ends */
const turnWalkEnd = (
    db: DbConnection,
    shapeKey: number,
    members: readonly number[],
    k: number,
    slide: number,
    basic = false,
) => {
    const params = turnedBy(k);
    return markWalkEnd(
        db,
        shapeKey,
        members,
        circleRecipe(params),
        circleSpots(params, N),
        slide,
        basic,
    );
};

/** Every walk route's stored geometry */
async function walkGeometries(db: DbConnection): Promise<RouteGeometry[]> {
    const out: RouteGeometry[] = [];
    for (const link of await links(db))
        if (walkLinkOf(link.data))
            out.push(
                JSON.parse(
                    (await routeOf(db, link.route_id)).geometry,
                ) as RouteGeometry,
            );
    return out;
}

/** How far round the circle each member is at `beat`, from slot 0's spot, in member order */
async function anglesAt(
    db: DbConnection,
    members: readonly number[],
    beat: number,
): Promise<number[]> {
    const r = await resolverOf(db);
    return members.map((m) => {
        const [x, y] = r.positionAt(m, beat);
        return Math.atan2(y - CENTER.y, x - CENTER.x);
    });
}

/** The members stand on the show's circle at `beat`, every gap between neighbors a twelfth of it */
async function expectEvenOnCircle(
    db: DbConnection,
    members: readonly number[],
    beat: number,
) {
    const r = await resolverOf(db);
    const radius = Math.hypot(spots[0]!.x - CENTER.x, spots[0]!.y - CENTER.y);
    for (const m of members) {
        const [x, y] = r.positionAt(m, beat);
        expect(
            Math.abs(Math.hypot(x - CENTER.x, y - CENTER.y) - radius),
        ).toBeLessThan(1e-6);
    }
    const angles = await anglesAt(db, members, beat);
    angles.forEach((a, i) => {
        const next = angles[(i + 1) % N]!;
        const gap = Math.abs(
            ((((next - a) % TAU) + TAU + Math.PI) % TAU) - Math.PI,
        );
        expect(Math.abs(gap - TAU / N)).toBeLessThan(1e-6);
    });
}

/** Where each member is from count `start` to `end`, sampled as `playback` samples a move */
async function playbackOver(
    db: DbConnection,
    members: readonly number[],
    start: number,
    end: number,
): Promise<XY[]> {
    const r = await resolverOf(db);
    return members.flatMap((m) =>
        Array.from({ length: 17 }, (_, k) =>
            r.positionAt(m, start + ((end - start) * k) / 16),
        ),
    );
}

/** Two samplings of playback (`playback`: 17 counts a member) match point for point */
function expectSamePlayback(a: readonly XY[], b: readonly XY[], tol = 1e-6) {
    expect(a).toHaveLength(b.length);
    const off = a.map((p, i) => Math.hypot(p[0] - b[i]![0], p[1] - b[i]![1]));
    const worst = Math.max(...off);
    const at = off.indexOf(worst);
    expect(
        worst,
        `member ${Math.floor(at / 17)} at sample ${at % 17}: ${a[at]} vs ${b[at]}`,
    ).toBeLessThan(tol);
}

describeDbTests("The bean: a walk round a shape that turns", (it) => {
    it("a circle turning a quarter while sliding 3: each route rides the quarter, every member lands on its end spot exactly, gaps even all the way", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b } = await moves(db);
        const did = await reported(() =>
            turnWalkEnd(db, shapeKey, members, 3, 3),
        );
        expect(did.ended).toEqual([]);
        expect(await links(db)).toHaveLength(N);
        const geometries = await walkGeometries(db);
        expect(geometries).toHaveLength(N);
        for (const g of geometries) {
            expect(Math.abs(g.frame!.turn)).toBeCloseTo(Math.PI / 2, 9);
            expect(g.frame!.at).toEqual(g.frame!.to);
        }
        const end = circleSpots(turnedBy(3), N);
        const r = await resolverOf(db);
        members.forEach((m, i) => {
            expect(near(r.positionAt(m, b.start_beat), spots[i]!, 1e-9)).toBe(
                true,
            );
            expect(
                near(r.positionAt(m, b.end_beat), end[(i + 3) % N]!, 1e-9),
            ).toBe(true);
        });
        for (let k = 1; k < 8; k++)
            await expectEvenOnCircle(
                db,
                members,
                b.start_beat + ((b.end_beat - b.start_beat) * k) / 8,
            );
        // The playback check: each path starts where its member stands, lands on its end spot
        // carried by its frame, and is what plays inside its move, carried by it too
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    });

    for (const [j, k] of [
        [2, 3],
        [3, -1],
        [-2, 4],
    ] as const)
        it(`on a circle, turning by ${k} spots' angle while sliding ${j} plays as sliding ${j + k}`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, j + k);
            const plain = await playback(db, members);
            await performUndo(db);
            await walk(db, shapeKey, j);
            await turnWalkEnd(db, shapeKey, members, k, j);
            expectSamePlayback(await playback(db, members), plain);
            expect(await walksAreTrue(db)).toEqual([]);
        });

    it("the circle moved and made bigger where the walk ends: a drift and a scale, landing exactly", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b } = await moves(db);
        const bigger = outlineCircle({ x: 430, y: 280 }, 36, 0);
        const at = circleSpots(bigger, N);
        await markWalkEnd(db, shapeKey, members, circleRecipe(bigger), at, 3);
        const [g] = await walkGeometries(db);
        expect(g!.frame!.scale![0]).toBeCloseTo(1.5, 9);
        expect(g!.frame!.to[0] - g!.frame!.at[0]).toBeCloseTo(30, 9);
        const r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(
                near(r.positionAt(m, b.end_beat), at[(i + 3) % N]!, 1e-9),
            ).toBe(true),
        );
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("parity: a walk with no mark of its own where it ends writes no frame", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        for (const g of await walkGeometries(db))
            expect("frame" in g).toBe(false);
        await expectWalkRound(db, members, circle, 3);
        // The same circle placed again there (no turn, the walk's own spots) is no change of pose
        const { b } = await moves(db);
        const at = circleSpots(circle, N);
        await markWalkEnd(db, shapeKey, members, circleRecipe(circle), at, 3);
        expect(
            (await readShapeMarks(db, [shapeKey])).some(
                (m) => Math.abs(m.beat - b.end_beat) < 1e-9,
            ),
        ).toBe(true);
        for (const g of await walkGeometries(db))
            expect("frame" in g).toBe(false);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("parity: a member joining after another left where the walk ends rides no frame: the walk's own mark there isn't the designer's", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b } = await moves(db);
        // Dragged off its end spot as the canvas drags: it leaves, and the walk's own mark is
        // saved where the walk ends, without it
        const [x, y] = (await resolverOf(db)).positionAt(
            members[6]!,
            b.end_beat,
        );
        await dragAsCanvas(db, await walkTarget(db), b.end_beat, [
            { marcherId: members[6]!, x, y: y - 2 },
        ]);
        // A member added where the walk starts, the circle made smaller: it joins
        const extra = (await resolverOf(db)).marcherIds()[N]!;
        const did = await reported(() =>
            editCircle(
                db,
                shapeKey,
                [...members, extra],
                outlineCircle(CENTER, 16, 0),
            ),
        );
        expect(did.joined.map((j) => j.marcherId)).toContain(extra);
        for (const g of await walkGeometries(db))
            expect("frame" in g).toBe(false);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    for (const mode of ["Basic", "Expert"] as const)
        for (const [slide, walked] of [
            [3, "3 round"],
            // Once round, the static walk ends where it starts: Basic keeps it as Expert does
            [N, "once round"],
        ] as const)
            it(`Make shape match previous page, in ${mode}, on a walk ${walked}, takes the frame away: the static walk is back, one undo step`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey, members } = await placeCircle(db);
                await walk(db, shapeKey, slide);
                const plain = await playback(db, members);
                const { b } = await moves(db);
                await turnWalkEnd(db, shapeKey, members, 3, slide);
                const bean = await tables(db);
                await startTimelineResolver(db);
                const marks = await readShapeMarks(db, [shapeKey]);
                const mark = marks.find(
                    (m) => Math.abs(m.beat - b.end_beat) < 1e-9,
                )!;
                const previous = marks.find((m) => m.beat < b.end_beat)!;
                const target = await walkTarget(db, mode === "Basic");
                expect(
                    await writeMatchPreviousPage({
                        mark,
                        previous,
                        plan: { ok: true, target, beat: b.end_beat },
                        queryClient: new QueryClient(),
                        failure: "Couldn't match",
                    }),
                ).toBe(true);
                await timelineResolverSettled();
                expect(
                    (await readShapeMarks(db, [shapeKey])).map((m) => m.beat),
                ).toEqual([previous.beat]);
                expect(await links(db)).toHaveLength(N);
                for (const g of await walkGeometries(db))
                    expect("frame" in g).toBe(false);
                await expectWalkRound(db, members, circle, slide);
                expectSamePlayback(await playback(db, members), plain);
                expect(await walksAreTrue(db)).toEqual([]);
                const matched = await tables(db);

                await performUndo(db);
                expect(await tables(db)).toEqual(bean);
                await performRedo(db);
                expect(await tables(db)).toEqual(matched);
            });

    it("walking a bean page again is refused with how to get there: Make shape match previous page where it ends, then walk again", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        await turnWalkEnd(db, shapeKey, members, 3, 3);
        const before = await links(db);
        const refusal = async (): Promise<unknown> => {
            try {
                await walk(db, shapeKey, 5);
            } catch (e) {
                return (e as TimelineWriteError).text;
            }
            return undefined;
        };
        expect(await refusal()).toEqual({
            key: "timeline.refusals.walk.changesAtEnd",
        });
        expect(await links(db)).toEqual(before);
        // Taken away, the walk slides again
        const { b } = await moves(db);
        await startTimelineResolver(db);
        const marks = await readShapeMarks(db, [shapeKey]);
        expect(
            await writeMatchPreviousPage({
                mark: marks.find((m) => Math.abs(m.beat - b.end_beat) < 1e-9)!,
                previous: marks.find((m) => m.beat < b.end_beat)!,
                plan: {
                    ok: true,
                    target: await walkTarget(db),
                    beat: b.end_beat,
                },
                queryClient: new QueryClient(),
                failure: "Couldn't match",
            }),
        ).toBe(true);
        await timelineResolverSettled();
        expect(await refusal()).toBe(undefined);
        await expectWalkRound(db, members, circle, 5);
    });

    it("a member added to the shape where the walk starts doesn't join the bean: the designer's mark where it ends keeps its spots and gets no spot for them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        await turnWalkEnd(db, shapeKey, members, 3, 3);
        const { b } = await moves(db);
        const extra = (await resolverOf(db)).marcherIds()[N]!;
        const stood = (await resolverOf(db)).positionAt(extra, b.end_beat);
        const did = await reported(() =>
            editCircle(db, shapeKey, [...members, extra], circle),
        );
        expect(did.joined).toEqual([]);
        expect(did.ended).toEqual([]);
        expect(await links(db)).toHaveLength(N);
        const r = await resolverOf(db);
        // The new member walks straight from its spot on the start shape to where it stood
        expect(
            near(r.positionAt(extra, b.end_beat), { x: stood[0], y: stood[1] }),
        ).toBe(true);
        const end = (await readShapeMarks(db, [shapeKey])).find(
            (m) => Math.abs(m.beat - b.end_beat) < 1e-9,
        )!;
        expect(end.members.map((m) => m.marcherId)).not.toContain(extra);
        // The walkers still land exactly on the designer's spots there
        const turned = circleSpots(turnedBy(3), N);
        members.forEach((m, i) =>
            expect(
                near(r.positionAt(m, b.end_beat), turned[(i + 3) % N]!, 1e-9),
            ).toBe(true),
        );
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("another kind where the walk ends unlinks it: its members walk straight to where they're put, and Undo brings the bean back", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        await turnWalkEnd(db, shapeKey, members, 3, 3);
        const bean = await tables(db);
        const box = withMode(
            boxTool,
            filesBox(4, 30, 30, CENTER, 0),
            N,
            "outline",
            env,
        );
        const at = boxTool.shape.generate(box, N, {
            stepPx: 10,
            snapPoint: (p) => p,
        });
        const did = await reported(() =>
            markWalkEnd(
                db,
                shapeKey,
                members,
                {
                    kind: boxTool.shape.id,
                    kindVersion: boxTool.shape.version,
                    params: { ...(box as object), spots: N },
                    orderMode: "keep",
                    reverse: false,
                },
                at,
                3,
            ),
        );
        expect(did.ended.map((e) => e.reason)).toEqual(
            Array(N).fill("anotherForm"),
        );
        expect(await links(db)).toEqual([]);
        for (const m of members) await expectStraight(db, m);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        expect(await tables(db)).toEqual(bean);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    for (const cut of [false, true])
        it(`a designer's mark where the walk ends that puts its members where the walk can't take them${cut ? ", the walk cut in two" : ""}: they leave the walk for their spots there (endOffWalk)`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            if (cut) {
                await splitTimelineAtBeat({
                    db,
                    timelineId: b.id,
                    beat: b.start_beat + 2,
                });
                expect(await links(db)).toHaveLength(2 * N);
            }
            // Turned 3 spots' worth, but each member on the turned spot of the one it started on:
            // the walk 3 round, carried by the turn, lands 3 spots past it
            const params = turnedBy(3);
            const at = circleSpots(params, N);
            const did = await reported(() =>
                markWalkEnd(
                    db,
                    shapeKey,
                    members,
                    circleRecipe(params),
                    at,
                    0,
                    false,
                    { start: b.start_beat + (cut ? 2 : 0), end: b.end_beat },
                ),
            );
            expect(new Set(did.ended.map((e) => e.reason))).toEqual(
                new Set(["endOffWalk"]),
            );
            // No walk is left: each rides the turn to its spot, or walks straight to it
            expect(
                (await links(db)).filter((l) => walkLinkOf(l.data) !== null),
            ).toEqual([]);
            const r = await resolverOf(db);
            members.forEach((m, i) =>
                expect(near(r.positionAt(m, b.end_beat), at[i]!, 1e-9)).toBe(
                    true,
                ),
            );
            expect(await walksAreTrue(db)).toEqual([]);
        });

    it("Split at a count inside the bean: both halves stay linked, each rides its share of the frame, and together they play the whole", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        await turnWalkEnd(db, shapeKey, members, 3, 3);
        const { b } = await moves(db);
        // The walk's move as it was: once cut, its halves are two moves
        const over = () => playbackOver(db, members, b.start_beat, b.end_beat);
        const whole = await over();
        const cut = b.start_beat + Math.round((b.end_beat - b.start_beat) / 3);
        await splitTimelineAtBeat({ db, timelineId: b.id, beat: cut });
        expect(await links(db)).toHaveLength(2 * N);
        const geometries = await walkGeometries(db);
        expect(geometries.every((g) => g.frame !== undefined)).toBe(true);
        expectSamePlayback(await over(), whole);
        expect(await walksAreTrue(db)).toEqual([]);
        // Where the halves meet, the half before ends where the half after starts
        const r = await resolverOf(db);
        for (const m of members)
            expect(r.positionAt(m, cut - 1e-9)[0]).toBeCloseTo(
                r.positionAt(m, cut)[0],
                6,
            );
        const split = await tables(db);
        await performUndo(db);
        expect(await links(db)).toHaveLength(N);
        expectSamePlayback(await over(), whole);
        await performRedo(db);
        expect(await tables(db)).toEqual(split);
    });

    it("in Basic, the circle turned where the walk ends rides the turn too, and Undo and Redo are exact", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const before = await tables(db);
        const { b } = await moves(db);
        await turnWalkEnd(db, shapeKey, members, 3, 3, true);
        expect(await links(db)).toHaveLength(N);
        for (const g of await walkGeometries(db))
            expect(Math.abs(g.frame!.turn)).toBeCloseTo(Math.PI / 2, 9);
        const end = circleSpots(turnedBy(3), N);
        const r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(
                near(r.positionAt(m, b.end_beat), end[(i + 3) % N]!, 1e-9),
            ).toBe(true),
        );
        expect(await walksAreTrue(db)).toEqual([]);
        const after = await tables(db);
        await performUndo(db);
        expect(await tables(db)).toEqual(before);
        await performRedo(db);
        expect(await tables(db)).toEqual(after);
    });
});

const arcRecipe = (params: unknown): ShapeRecipeRecord => ({
    kind: arcTool.shape.id,
    kindVersion: arcTool.shape.version,
    params: { ...(params as object), spots: N },
    orderMode: "keep",
    reverse: false,
});

/** The spots of an Arc with `params`, in slot order */
function arcSpots(params: unknown): { x: number; y: number }[] {
    const placed = placedOf({
        id: 0,
        kind: arcTool.shape.id,
        kindVersion: arcTool.shape.version,
        params: { ...(params as object), spots: N },
        members: [],
    })!;
    const loop = placed.kind.loop!(placed.params, placed.spots)!;
    return Array.from({ length: loopSpots(loop) }, (_, s) => {
        const p = loopSpot(loop, s)!;
        return { x: p.x, y: p.y };
    });
}

/** An Arc with Close to circle: round, 200 across */
const roundArc = () =>
    withEnds(
        withBend(
            {
                points: [
                    { x: 300, y: 300, tension: 0 },
                    { x: 500, y: 300, tension: 0 },
                ],
                spacing: { mode: "fit" },
            } satisfies LineParams,
            100,
        ),
        "circle",
    );

/**
 * Twelve marchers placed on the round Arc at the end of the first move, walked 3 round it over the
 * second, and the Arc stretched into an oval where the walk ends
 */
async function ovalBean(db: DbConnection) {
    const { a } = await moves(db);
    const members = (await resolverOf(db)).marcherIds().slice(0, N);
    const round = roundArc();
    const at = arcSpots(round);
    let shapeKey = -1;
    await moveMarchersInTarget({
        db,
        target: { kind: "range", start: a.start_beat, end: a.end_beat },
        moves: members.map((marcherId, i) => ({
            marcherId,
            x: at[i]!.x,
            y: at[i]!.y,
        })),
        keepUnchanged: true,
        afterWrite: async (tx, beat) => {
            shapeKey = await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: arcRecipe(round),
                members: members.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: at[i]!.x,
                    y: at[i]!.y,
                })),
            });
        },
    });
    await walk(db, shapeKey, 3);
    const oval = withStretch(round, 1.6);
    await markWalkEnd(
        db,
        shapeKey,
        members,
        arcRecipe(oval),
        arcSpots(oval),
        3,
    );
    return { shapeKey, members };
}

/**
 * The show's circle walked 3 round, then turned a quarter where the walk ends with one member
 * fewer there: 11 spots against 12, so the frame fits the spots only nearly
 */
async function elevenSpotBean(db: DbConnection) {
    const { shapeKey, members } = await placeCircle(db);
    await walk(db, shapeKey, 3);
    const { b } = await moves(db);
    const params = withDrawnTurn(
        outlineCircle(CENTER, 24, Math.PI / 2),
        Math.PI / 2,
    );
    const at = circleSpots(params, N - 1);
    const order = members
        .map((m, i) => ({ m, slot: (i + 3) % N }))
        .filter((x) => x.m !== members[5])
        .sort((p, q) => p.slot - q.slot);
    await moveMarchersInTarget({
        db,
        target: { kind: "range", start: b.start_beat, end: b.end_beat },
        moves: order.map((o, s) => ({
            marcherId: o.m,
            x: at[s]!.x,
            y: at[s]!.y,
        })),
        keepUnchanged: true,
        afterWrite: async (tx, beat) => {
            await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: circleRecipe(params, N - 1),
                shapeKey,
                members: order.map((o, s) => ({
                    marcherId: o.m,
                    slot: s,
                    x: at[s]!.x,
                    y: at[s]!.y,
                })),
            });
        },
    });
    return { shapeKey, members };
}

describeDbTests("The bean cut in two", (it) => {
    for (const [name, make] of [
        ["an Arc closed to a circle stretched into an oval", ovalBean],
        [
            "the circle turned with one spot fewer (11 against 12)",
            elevenSpotBean,
        ],
    ] as const)
        it(`${name} where the walk ends, cut at a count: the halves play as the whole walk, nothing rewritten`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { members } = await make(db);
            // The frame fits the spots only nearly, so each walk's last leg is bent onto its
            // end spot: the halves are cut from the walk as bent
            expect(await walksAreTrue(db)).toEqual([]);
            const { b } = await moves(db);
            const over = () =>
                playbackOver(db, members, b.start_beat, b.end_beat);
            const whole = await over();
            const cut = b.start_beat + (b.end_beat - b.start_beat) / 2;
            const did = await reported(() =>
                splitTimelineAtBeat({ db, timelineId: b.id, beat: cut }),
            );
            expectSamePlayback(await over(), whole, 0.01);
            expect(did.endsMoved).toEqual([]);
            expect(await walksAreTrue(db)).toEqual([]);
        });
});

describe("a part of a walk cut in two plays as the whole", () => {
    // A straight walk from (0, 0) to (100, 0) over 960 ticks, and its first half
    const line = (to: number, ticks: number): ExactPath => ({
        v: 1,
        from: [0, 0],
        shapes: [{ kind: "points", points: [[to, 0]] }],
        keys: [
            { tick: 0, u: 0 },
            { tick: ticks, u: 1 },
        ],
    });
    const whole = { path: line(100, 960), frame: null, from: 0, to: 0.5 };

    it("its share of the whole walk, point for point", () => {
        expect(playsAsWhole(line(50, 480), null, whole)).toBe(true);
    });

    it("cut from another walk (the whole walk before its end was bent): not", () => {
        expect(playsAsWhole(line(46, 480), null, whole)).toBe(false);
    });

    it("in a frame: the part's share of it against the whole walk's", () => {
        const frame: RouteFrame = {
            at: [0, 0],
            to: [0, 40],
            turn: 0,
        };
        const half: RouteFrame = { at: [0, 0], to: [0, 20], turn: 0 };
        const inFrame = { ...whole, frame };
        expect(playsAsWhole(line(50, 480), half, inFrame)).toBe(true);
        expect(playsAsWhole(line(50, 480), null, inFrame)).toBe(false);
    });
});

describe("whose are the end spots where a walk ends", () => {
    /** A mark of the show's circle (`params`) at `beat`, listing `members` as [marcher, slot] */
    const mark = (
        id: number,
        beat: number,
        params: CircleParams,
        members: readonly (readonly [number, number])[],
    ): StoredShapeRecipe => {
        const at = circleSpots(params, N);
        return {
            ...circleRecipe(params),
            id,
            beat,
            shapeKey: 1,
            members: members.map(([marcherId, slot]) => ({
                marcherId,
                slot,
                x: at[slot]!.x,
                y: at[slot]!.y,
            })),
        };
    };
    const everyone = Array.from({ length: N }, (_, i) => [i + 1, i] as const);
    const start = mark(1, 8, circle, everyone);

    it("the walk's own mark: the loop it starts on, no turn as drawn", () => {
        expect(ownsEndSpots(mark(2, 16, circle, everyone), [start])).toBe(
            false,
        );
    });

    it("the walk's own mark listing two members on one spot is still the walk's own: its loop has the spots it stores, not one per member", () => {
        const crowded = mark(2, 16, circle, [...everyone, [N + 1, 3]]);
        expect(ownsEndSpots(crowded, [start])).toBe(false);
    });

    it("the designer's: turned as drawn, or another loop", () => {
        expect(ownsEndSpots(mark(2, 16, turnedBy(3), everyone), [start])).toBe(
            true,
        );
        expect(
            ownsEndSpots(mark(2, 16, outlineCircle(CENTER, 32, 0), everyone), [
                start,
            ]),
        ).toBe(true);
    });
});
