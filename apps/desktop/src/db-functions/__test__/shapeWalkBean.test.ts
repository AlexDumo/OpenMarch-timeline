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
    radiusOf,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { arcTool } from "@/shapes/arc/arcTool";
import { circleTool } from "@/shapes/circle/circleTool";
import { withBend, withEnds, withStretch } from "@/shapes/arc/arcGeometry";
import { boxTool } from "@/shapes/box/boxTool";
import { filesBox } from "@/shapes/box/boxGeometry";
import { withMode } from "@/shapes/distribute/modes";
import { withDrawnTurn } from "@/shapes/frame/drawnTurn";
import { DEFAULT_PIVOT } from "@/shapes/frame/frame";
import { turnShape } from "@/shapes/frame/gestures";
import { loopSpot, loopSpots } from "@/shapes/geometry/loopWalk";
import type { LineParams } from "@/shapes/line/lineGeometry";
import { lineTool } from "@/shapes/line/lineTool";
import { placedOf } from "@/shapes/placed/placedBox";
import { writeMatchPreviousPage } from "@/shapes/placed/matchPreviousPage";
import type { AnyToolKind, ToolEnv } from "@/shapes/tool/toolKind";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
} from "@/timeline/timelineStore";
import { performRedo, performUndo } from "../history";
import { shapeTurnsOutOfTrue } from "../shapeTurnUpkeep";
import {
    readShapeMarks,
    sameBeat,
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
import { walkShapeRound } from "../timelineShapeWalk";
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
 * slot `(i + slide) % N` (or on slot `slide(i)`), and the mark saved over the one there (if any),
 * in one edit; `range`: the move to edit, ending where the walk ends (the walk's move by default)
 */
async function markWalkEnd(
    db: DbConnection,
    shapeKey: number,
    members: readonly number[],
    recipe: ShapeRecipeRecord,
    at: readonly { x: number; y: number }[],
    slide: number | ((i: number) => number),
    basic = false,
    range?: { start: number; end: number },
) {
    const { b } = await moves(db);
    const end = range?.end ?? b.end_beat;
    const there = (await readShapeMarks(db, [shapeKey])).find(
        (m) => Math.abs(m.beat - end) < 1e-9,
    );
    const slotOf =
        typeof slide === "function"
            ? slide
            : (i: number) => (((i + slide) % N) + N) % N;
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
 * fewer there (member 5): 11 spots against 12, so the frame fits the spots only nearly. `swap`:
 * members 9 and 2, which would stand on slots 0 and 5 there, swapped
 */
async function elevenSpotBean(db: DbConnection, swap = false) {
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
    if (swap) [order[0], order[5]] = [order[5]!, order[0]!];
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
    return { shapeKey, members, at, order: order.map((o) => o.m) };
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

/** The spots of `kind`'s loop for `params` with `n` spots, in slot order */
function kindSpots(
    kind: AnyToolKind,
    params: unknown,
    n = N,
): { x: number; y: number }[] {
    const placed = placedOf({
        id: 0,
        kind: kind.shape.id,
        kindVersion: kind.shape.version,
        params: { ...(params as object), spots: n },
        members: [],
    })!;
    const loop = placed.kind.loop!(placed.params, placed.spots)!;
    return Array.from({ length: loopSpots(loop) }, (_, s) => {
        const p = loopSpot(loop, s)!;
        return { x: p.x, y: p.y };
    });
}

const kindRecipe = (
    kind: AnyToolKind,
    params: unknown,
    n = N,
): ShapeRecipeRecord => ({
    kind: kind.shape.id,
    kindVersion: kind.shape.version,
    params: { ...(params as object), spots: n },
    orderMode: "keep",
    reverse: false,
});

/** `n` marchers placed on `kind` with `params` at the end of the first move: member i on slot i */
async function placeKind(
    db: DbConnection,
    kind: AnyToolKind,
    params: unknown,
    n = N,
) {
    const { a } = await moves(db);
    const members = (await resolverOf(db)).marcherIds().slice(0, n);
    expect(members).toHaveLength(n);
    const at = kindSpots(kind, params, n);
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
                recipe: kindRecipe(kind, params, n),
                members: members.map((marcherId, i) => ({
                    marcherId,
                    slot: i,
                    x: at[i]!.x,
                    y: at[i]!.y,
                })),
            });
        },
    });
    return { shapeKey, members };
}

const DEG = Math.PI / 180;

/** `start` turned `deg` about its center, with the turn as drawn */
const turnedAs = (kind: AnyToolKind, start: unknown, deg: number) =>
    withDrawnTurn(
        turnShape(kind, start, N, deg * DEG, DEFAULT_PIVOT, env) as object,
        deg * DEG,
    );

const outlineBox = () =>
    withMode(boxTool, filesBox(4, 30, 30, CENTER, 0), N, "outline", env);

/** A closed line round four corners, the third at (`x`, `y`) */
const quad = (x: number, y: number): LineParams => ({
    points: [
        { x: 300, y: 200, tension: 0 },
        { x: 500, y: 200, tension: 0 },
        { x, y, tension: 0 },
        { x: 300, y: 400, tension: 0 },
    ],
    closed: true,
    spacing: { mode: "fit" },
});

describeDbTests("A designer's end spot the walk can't reach", (it) => {
    const swaps: {
        name: string;
        kind: AnyToolKind;
        start: () => unknown;
        end: (start: unknown) => unknown;
        swap: readonly [number, number];
    }[] = [
        {
            name: "the circle turned a quarter, members 0 and 2 swapped",
            kind: circleTool,
            start: () => circle,
            end: (s) => turnedAs(circleTool, s, 90),
            swap: [0, 2],
        },
        {
            name: "the circle turned 45°, neighbours 4 and 5 swapped",
            kind: circleTool,
            start: () => circle,
            end: (s) => turnedAs(circleTool, s, 45),
            swap: [4, 5],
        },
        {
            name: "the circle moved, members 0 and 9 swapped (0 back on the spot it started from)",
            kind: circleTool,
            start: () => circle,
            end: (s) => ({ ...(s as object), center: { x: 470, y: 260 } }),
            swap: [0, 9],
        },
        {
            name: "a box outline turned a quarter, members 0 and 6 swapped",
            kind: boxTool,
            start: outlineBox,
            end: (s) => turnedAs(boxTool, s, 90),
            swap: [0, 6],
        },
    ];
    for (const basic of [false, true])
        for (const s of swaps)
            it(`${basic ? "Basic" : "Expert"}, ${s.name} where the walk ends: those two leave the walk for their spots (endOffWalk), the others ride on`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const start = s.start();
                const { shapeKey, members } = await placeKind(
                    db,
                    s.kind,
                    start,
                );
                await walk(db, shapeKey, 3);
                const before = await tables(db);
                const { b } = await moves(db);
                const [p, q] = s.swap;
                const slotOf = (i: number) =>
                    ((i === p ? q : i === q ? p : i) + 3) % N;
                const end = s.end(start);
                const at = kindSpots(s.kind, end);
                const did = await reported(() =>
                    markWalkEnd(
                        db,
                        shapeKey,
                        members,
                        kindRecipe(s.kind, end),
                        at,
                        slotOf,
                        basic,
                    ),
                );
                expect(
                    did.ended
                        .map((e) => [members.indexOf(e.marcherId!), e.reason])
                        .sort(),
                ).toEqual([
                    [p, "endOffWalk"],
                    [q, "endOffWalk"],
                ]);
                expect(await walkGeometries(db)).toHaveLength(N - 2);
                const r = await resolverOf(db);
                members.forEach((m, i) =>
                    expect(
                        near(r.positionAt(m, b.end_beat), at[slotOf(i)]!, 1e-9),
                    ).toBe(true),
                );
                await expectStraight(db, members[p]!);
                await expectStraight(db, members[q]!);
                expect(await walksAreTrue(db, { playing: true })).toEqual([]);
                const after = await tables(db);
                await performUndo(db);
                expect(await tables(db)).toEqual(before);
                await performRedo(db);
                expect(await tables(db)).toEqual(after);
            });

    // The frame fitted to a stretch or a reshape misses the spots by a distance of its own (12
    // field units for the round Arc stretched 1.6 times), however close together they are: the
    // slot each member lands on is what counts, never how far
    const reshapes: {
        name: string;
        kind: AnyToolKind;
        start: unknown;
        end: unknown;
        n: number;
        basic: boolean;
    }[] = [
        ...(
            [
                [12, 1.6],
                [20, 3],
                [24, 3],
                [32, 2],
                [48, 1.6],
                [48, 1.2],
            ] as const
        ).flatMap(([n, k]) =>
            [false, true].map((basic) => ({
                name: `an Arc closed to a circle, ${n} on it, stretched ${k} times into an oval`,
                kind: arcTool,
                start: roundArc(),
                end: withStretch(roundArc(), k),
                n,
                basic,
            })),
        ),
        ...(
            [
                [12, 600, 500],
                [24, 540, 440],
                [24, 450, 350],
            ] as const
        ).map(([n, x, y]) => ({
            name: `a closed line of ${n} with its corner moved to (${x}, ${y})`,
            kind: lineTool,
            start: quad(500, 400),
            end: quad(x, y),
            n,
            basic: false,
        })),
    ];
    for (const s of reshapes)
        it(`${s.basic ? "Basic" : "Expert"}, ${s.name} where the walk ends: the frame fits its spots only nearly, and nobody leaves, everyone riding it onto their spot`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeKind(
                db,
                s.kind,
                s.start,
                s.n,
            );
            await walk(db, shapeKey, 3);
            const { b } = await moves(db);
            const at = kindSpots(s.kind, s.end, s.n);
            const slotOf = (i: number) => (i + 3) % s.n;
            const did = await reported(() =>
                markWalkEnd(
                    db,
                    shapeKey,
                    members,
                    kindRecipe(s.kind, s.end, s.n),
                    at,
                    slotOf,
                    s.basic,
                ),
            );
            expect(did.ended).toEqual([]);
            expect(await walkGeometries(db)).toHaveLength(s.n);
            const r = await resolverOf(db);
            members.forEach((m, i) =>
                expect(
                    near(r.positionAt(m, b.end_beat), at[slotOf(i)]!, 1e-9),
                ).toBe(true),
            );
            expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        });

    for (const swap of [false, true])
        it(`11 spots against 12 where the walk ends${swap ? ", two members swapped" : ""}: the spots don't pair, so the members both marks list keep their order round the loop${swap ? ", and the two out of turn leave the walk (endOffWalk)" : ", and nobody leaves but the one taken out"}`, async ({
            db,
            marchersAndPages: _,
        }) => {
            let bean: Awaited<ReturnType<typeof elevenSpotBean>> | undefined;
            const did = await reported(async () => {
                bean = await elevenSpotBean(db, swap);
            });
            const { members, at, order } = bean!;
            expect(
                did.ended
                    .map((e) => [members.indexOf(e.marcherId!), e.reason])
                    .sort(),
            ).toEqual(
                swap
                    ? [
                          [2, "endOffWalk"],
                          [5, "offSpot"],
                          [9, "endOffWalk"],
                      ]
                    : [[5, "offSpot"]],
            );
            expect(await walkGeometries(db)).toHaveLength(swap ? N - 3 : N - 1);
            const { b } = await moves(db);
            const r = await resolverOf(db);
            order.forEach((m, s) =>
                expect(near(r.positionAt(m, b.end_beat), at[s]!, 1e-9)).toBe(
                    true,
                ),
            );
            if (swap) {
                await expectStraight(db, members[2]!);
                await expectStraight(db, members[9]!);
            }
            expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        });
});

/**
 * Twelve members on `kind` (`start`), walked 3 round, then the designer's mark where the walk ends
 * with member 5 taken out, laid out by `end` for 11 spots: 11 spots against 12, so the spots don't
 * pair. Its listing, member indexes in the order the walk takes them round the loop, as `permute`
 * leaves it. Returns whom the mark ended and why, by member index, and who stands where there.
 */
async function elevenListed(
    db: DbConnection,
    kind: AnyToolKind,
    start: unknown,
    end: (n: number) => unknown,
    permute: (order: number[]) => number[],
) {
    const { shapeKey, members } = await placeKind(db, kind, start);
    const { b } = await moves(db);
    await walkShapeRound({
        db,
        target: { kind: "range", start: b.start_beat, end: b.end_beat },
        shapeKey,
        spots: 3,
    });
    const order = permute(
        members
            .map((_m, i) => ({ i, slot: (i + 3) % N }))
            .filter((x) => x.i !== 5)
            .sort((p, q) => p.slot - q.slot)
            .map((x) => x.i),
    );
    const params = end(N - 1);
    const at = kindSpots(kind, params, N - 1);
    const did = await reported(() =>
        moveMarchersInTarget({
            db,
            target: { kind: "range", start: b.start_beat, end: b.end_beat },
            moves: order.map((i, s) => ({
                marcherId: members[i]!,
                x: at[s]!.x,
                y: at[s]!.y,
            })),
            keepUnchanged: true,
            afterWrite: async (tx, beat) => {
                await saveShapeRecipeInTransaction({
                    tx,
                    beat,
                    recipe: kindRecipe(kind, params, N - 1),
                    shapeKey,
                    members: order.map((i, s) => ({
                        marcherId: members[i]!,
                        slot: s,
                        x: at[s]!.x,
                        y: at[s]!.y,
                    })),
                });
            },
        }),
    );
    const ended = did.ended
        .map((e) => [members.indexOf(e.marcherId!), e.reason] as const)
        .sort((p, q) => p[0] - q[0]);
    // Everyone lands on the spot the mark lists them on, riding the walk or walking straight
    const r = await resolverOf(db);
    order.forEach((i, s) =>
        expect(near(r.positionAt(members[i]!, b.end_beat), at[s]!, 1e-9)).toBe(
            true,
        ),
    );
    expect(await walksAreTrue(db, { playing: true })).toEqual([]);
    return { ended, members, order };
}

/** How near the circle's center member `m` comes over the walk, as a share of its radius */
async function nearestToCenter(db: DbConnection, m: number) {
    const { b } = await moves(db);
    const r = await resolverOf(db);
    let least = Infinity;
    for (let k = 0; k <= 32; k++) {
        const [x, y] = r.positionAt(
            m,
            b.start_beat + ((b.end_beat - b.start_beat) * k) / 32,
        );
        least = Math.min(least, Math.hypot(x - CENTER.x, y - CENTER.y));
    }
    return least / radiusOf(circle, N);
}

describeDbTests(
    "A designer's end mark with another count: whose order the walk keeps",
    (it) => {
        const circleEnd = () =>
            withDrawnTurn(outlineCircle(CENTER, 24, Math.PI / 2), Math.PI / 2);
        const boxOutline = (n: number) =>
            withMode(
                boxTool,
                filesBox(4, 30, 30, CENTER, 0),
                n,
                "outline",
                env,
            );
        const reversed = (o: number[]) => [...o].reverse();
        /** The member listed at `from` in the order moved to `to`, the others closing up */
        const moved = (from: number, to: number) => (o: number[]) => {
            const out = [...o];
            out.splice(to, 0, ...out.splice(from, 1));
            return out;
        };
        const mirrors: {
            name: string;
            kind: AnyToolKind;
            start: unknown;
            end: (n: number) => unknown;
        }[] = [
            { name: "circle", kind: circleTool, start: circle, end: circleEnd },
            {
                name: "box outline",
                kind: boxTool,
                start: boxOutline(N),
                end: (n) => {
                    const box = boxOutline(n);
                    return withDrawnTurn(
                        turnShape(
                            boxTool,
                            box,
                            n,
                            20 * DEG,
                            DEFAULT_PIVOT,
                            env,
                        ),
                        20 * DEG,
                    );
                },
            },
            {
                name: "closed line",
                kind: lineTool,
                start: quad(500, 400),
                end: () => quad(560, 460),
            },
        ];
        for (const m of mirrors)
            it(`${m.name}, the listing mirrored: no order round the loop is kept by more than half of them, so all leave the walk (endOffWalk) and walk straight rather than cross the form`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { ended, members } = await elevenListed(
                    db,
                    m.kind,
                    m.start,
                    m.end,
                    reversed,
                );
                expect(ended).toEqual(
                    members.map((_m, i) => [
                        i,
                        i === 5 ? "offSpot" : "endOffWalk",
                    ]),
                );
                expect(await walkGeometries(db)).toEqual([]);
                for (const i of [0, 3, 9])
                    await expectStraight(db, members[i]!);
            });

        it("a member moved 5 places round the listing: 5 against 5, no order kept by more than half, so all leave the walk", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { ended, members } = await elevenListed(
                db,
                circleTool,
                circle,
                circleEnd,
                moved(2, 7),
            );
            expect(ended).toEqual(
                members.map((_m, i) => [i, i === 5 ? "offSpot" : "endOffWalk"]),
            );
            expect(await walkGeometries(db)).toEqual([]);
        });

        it("a member moved 8 places round the listing: the 8 pushed back a place keep their order and ride, the 3 others leave, and nobody riding crosses the form", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { ended, members, order } = await elevenListed(
                db,
                circleTool,
                circle,
                circleEnd,
                moved(0, 8),
            );
            const left = ended.filter((e) => e[1] === "endOffWalk");
            expect(left).toHaveLength(3);
            expect(ended.filter((e) => e[1] !== "endOffWalk")).toEqual([
                [5, "offSpot"],
            ]);
            // The one moved leaves
            expect(left.map((e) => e[0])).toContain(order[8]);
            expect(await walkGeometries(db)).toHaveLength(N - 4);
            const gone = new Set(ended.map((e) => e[0]));
            for (const [i, m] of members.entries())
                if (!gone.has(i))
                    expect(await nearestToCenter(db, m)).toBeGreaterThan(0.8);
        });

        it("everyone listed one spot on: one order all of them keep, so all ride it", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { ended, members } = await elevenListed(
                db,
                circleTool,
                circle,
                circleEnd,
                (o) => [...o.slice(1), o[0]!],
            );
            expect(ended).toEqual([[5, "offSpot"]]);
            expect(await walkGeometries(db)).toHaveLength(N - 1);
            for (const [i, m] of members.entries())
                if (i !== 5)
                    expect(await nearestToCenter(db, m)).toBeGreaterThan(0.8);
        });
    },
);

describeDbTests("A designer's mark where a walk is cut", (it) => {
    for (const bean of [false, true])
        it(`the circle turned at the count where a ${bean ? "bean" : "walk"} is cut: the shape changes on the way, so both parts end (markInside) and everyone walks straight, to their spot there and on`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 4);
            const { b } = await moves(db);
            // The bean: the circle turned a quarter where the walk ends
            if (bean) await turnWalkEnd(db, shapeKey, members, 3, 4);
            const cut = b.start_beat + (b.end_beat - b.start_beat) / 2;
            await splitTimelineAtBeat({ db, timelineId: b.id, beat: cut });
            expect(await walkGeometries(db)).toHaveLength(2 * N);
            const split = await tables(db);
            const r0 = await resolverOf(db);
            const ends = members.map((m) => r0.positionAt(m, b.end_beat));
            // Where each member stands at the cut, on the form there (two spots on). The turn is
            // no whole number of spots (a spot is 30°), so no spot of the turned circle is one of
            // the old one's
            const turn = bean ? 45 + 20 : 20;
            const form = bean ? turnedAs(circleTool, circle, 45) : circle;
            const there = kindSpots(circleTool, form);
            const slotAt = members.map((m) => {
                const [x, y] = r0.positionAt(m, cut);
                return there.findIndex((s) => near([x, y], s, 0.01));
            });
            expect(slotAt).toEqual(members.map((_m, i) => (i + 2) % N));
            // The designer turns the circle there, each member on its spot of the turned circle
            const turned = turnedAs(circleTool, circle, turn);
            const at = kindSpots(circleTool, turned);
            const did = await reported(() =>
                markWalkEnd(
                    db,
                    shapeKey,
                    members,
                    kindRecipe(circleTool, turned),
                    at,
                    2,
                    false,
                    { start: b.start_beat, end: cut },
                ),
            );
            expect(new Set(did.ended.map((e) => e.reason))).toEqual(
                new Set(["markInside"]),
            );
            expect(did.ended).toHaveLength(2 * N);
            expect(await walkGeometries(db)).toEqual([]);
            expect(await walksAreTrue(db, { playing: true })).toEqual([]);
            expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
            // Straight to their spot on the turned circle at the cut (where the first part now
            // ends, not the old circle's spot), and straight on to the end spot they had
            const r = await resolverOf(db);
            members.forEach((m, i) => {
                const legs = [
                    [b.start_beat, r.positionAt(m, b.start_beat)],
                    [cut, r.positionAt(m, cut)],
                    [b.end_beat, r.positionAt(m, b.end_beat)],
                ] as const;
                expect(near(legs[1][1], at[(i + 2) % N]!, 1e-9)).toBe(true);
                expect(
                    near(legs[2][1], { x: ends[i]![0], y: ends[i]![1] }, 1e-9),
                ).toBe(true);
                for (const [[s, A], [e, B]] of [
                    [legs[0], legs[1]],
                    [legs[1], legs[2]],
                ] as const)
                    for (let k = 1; k < 8; k++) {
                        const f = k / 8;
                        expect(
                            near(r.positionAt(m, s + (e - s) * f), {
                                x: A[0] + (B[0] - A[0]) * f,
                                y: A[1] + (B[1] - A[1]) * f,
                            }),
                        ).toBe(true);
                    }
            });
            const after = await tables(db);
            await performUndo(db);
            expect(await tables(db)).toEqual(split);
            expect(await walksAreTrue(db)).toEqual([]);
            await performRedo(db);
            expect(await tables(db)).toEqual(after);
        });
});

describeDbTests("The walk's own mark inside it", (it) => {
    const cases: {
        name: string;
        /** Where the walk is cut: at the mark's count, at another count, or nowhere */
        cut: "there" | "elsewhere" | "none";
        how: "drag" | "save";
        bean: boolean;
    }[] = [
        {
            name: "a member dragged off its spot where the walk is cut",
            cut: "there",
            how: "drag",
            bean: false,
        },
        {
            name: "the same circle saved where the walk is cut",
            cut: "there",
            how: "save",
            bean: false,
        },
        // The #1786 re-check: on the next edit of the circle where the walk starts, a mark
        // inside a walk that isn't cut there ended it (markInside)
        {
            name: "a member dragged off its spot inside a walk that isn't cut",
            cut: "none",
            how: "drag",
            bean: false,
        },
        {
            name: "a member dragged off its spot inside a bean that isn't cut",
            cut: "none",
            how: "drag",
            bean: true,
        },
        {
            name: "a member dragged off its spot inside a walk cut at another count",
            cut: "elsewhere",
            how: "drag",
            bean: false,
        },
    ];
    for (const c of cases)
        it(`${c.name}: the mark follows the walk as the circle where it starts is moved and made bigger, so the walk stays linked and true`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 4);
            const { b } = await moves(db);
            // The mark's count, halfway (two spots on); the walk cut there or 2 counts later
            const at = b.start_beat + (b.end_beat - b.start_beat) / 2;
            if (c.cut !== "none")
                await splitTimelineAtBeat({
                    db,
                    timelineId: b.id,
                    beat: c.cut === "there" ? at : at + 2,
                });
            if (c.how === "drag") {
                const [x, y] = (await resolverOf(db)).positionAt(
                    members[6]!,
                    at,
                );
                const did = await reported(() =>
                    dragAsCanvas(
                        db,
                        { kind: "range", start: b.start_beat, end: at },
                        at,
                        [{ marcherId: members[6]!, x: x + 3, y: y - 40 }],
                    ),
                );
                // A move of its own set inside the walk takes it out (dragged off its end spot where
                // the walk is cut), and the shape's mark there is written without it
                const reason = c.cut === "there" ? "offSpot" : "ownMove";
                expect(did.ended.map((e) => [e.marcherId, e.reason])).toEqual(
                    Array.from({ length: c.cut === "none" ? 1 : 2 }, () => [
                        members[6],
                        reason,
                    ]),
                );
            } else
                await markWalkEnd(
                    db,
                    shapeKey,
                    members,
                    circleRecipe(circle),
                    circleSpots(circle, N),
                    2,
                    false,
                    { start: b.start_beat, end: at },
                );
            const walkers = members.filter(
                (m) => c.how !== "drag" || m !== members[6],
            );
            // The bean, once the mark is there: the circle turned a quarter where the walk ends,
            // each walker on the spot the walk takes it to (no member stands on the circle's spots
            // halfway through a bean, so the drag writes no mark there)
            if (c.bean) {
                const params = turnedBy(3);
                await markWalkEnd(
                    db,
                    shapeKey,
                    walkers,
                    circleRecipe(params),
                    circleSpots(params, N),
                    (i) => (members.indexOf(walkers[i]!) + 4) % N,
                );
            }
            const routes = (c.cut === "none" ? 1 : 2) * walkers.length;
            expect(await walkGeometries(db)).toHaveLength(routes);
            const ownMark = (await readShapeMarks(db, [shapeKey])).find((m) =>
                sameBeat(m.beat, at),
            )!;
            expect(ownMark).toBeDefined();
            const before = await tables(db);
            for (const [i, params] of [
                outlineCircle({ x: CENTER.x + 10, y: CENTER.y }, 24, 0),
                outlineCircle({ x: CENTER.x + 10, y: CENTER.y }, 24, 0),
                outlineCircle({ x: CENTER.x + 10, y: CENTER.y }, 32, 0),
            ].entries()) {
                const did = await reported(() =>
                    editCircle(db, shapeKey, members, params),
                );
                expect(did.ended, `edit ${i}`).toEqual([]);
                expect(await walkGeometries(db)).toHaveLength(routes);
                expect(await walksAreTrue(db, { playing: true })).toEqual([]);
                // The mark there is the walk's own still: the loop it starts on, with the
                // walkers on the spots they stand on there (in a bean they stand between them,
                // and keep their slots)
                const marks = await readShapeMarks(db, [shapeKey]);
                const start = marks.find((m) => m.beat < at - 1e-9)!;
                const there = marks.find((m) => sameBeat(m.beat, at))!;
                expect(ownsEndSpots(there, [start])).toBe(false);
                expect(there.members.map((m) => m.marcherId).sort()).toEqual(
                    ownMark.members.map((m) => m.marcherId).sort(),
                );
                const spotsThere = circleSpots(params, N);
                const r = await resolverOf(db);
                for (const m of walkers) {
                    const listed = there.members.find(
                        (x) => x.marcherId === m,
                    )!;
                    expect(
                        c.bean
                            ? listed.slot ===
                                  ownMark.members.find(
                                      (x) => x.marcherId === m,
                                  )!.slot
                            : near(
                                  r.positionAt(m, at),
                                  spotsThere[listed.slot]!,
                                  1e-9,
                              ),
                    ).toBe(true);
                }
            }
            const after = await tables(db);
            for (let i = 0; i < 3; i++) await performUndo(db);
            expect(await tables(db)).toEqual(before);
            for (let i = 0; i < 3; i++) await performRedo(db);
            expect(await tables(db)).toEqual(after);
        });

    // The final pair review of #1786 + #1798, finding 1: the mark inside listed only the members it
    // listed already, so the shape after the walk left the joiner out, and walking the next page
    // left it behind. Sliding 4, the 13 stand on spots halfway; sliding 6 (7 of 13 once it joins),
    // they stand between two
    for (const slide of [4, 6])
        it(`a member added where an uncut walk sliding ${slide} starts, after one was dragged off its spot halfway: it joins, the walk's own mark halfway lists it, one to a spot, and it walks the next page with the others`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, slide);
            const { b, c } = await moves(db);
            const at = b.start_beat + (b.end_beat - b.start_beat) / 2;
            const [x, y] = (await resolverOf(db)).positionAt(members[6]!, at);
            await dragAsCanvas(
                db,
                { kind: "range", start: b.start_beat, end: at },
                at,
                [{ marcherId: members[6]!, x: x + 3, y: y - 40 }],
            );
            const walkers = members.filter((m) => m !== members[6]);
            const ownMark = (await readShapeMarks(db, [shapeKey])).find((m) =>
                sameBeat(m.beat, at),
            )!;
            expect(ownMark.members).toHaveLength(N - 1);
            const joiner = (await resolverOf(db)).marcherIds()[N]!;
            const before = await tables(db);

            const did = await reported(() =>
                editCircle(db, shapeKey, [...members, joiner], circle),
            );
            expect(did.joined.map((j) => j.marcherId)).toEqual([joiner]);
            expect(did.ended).toEqual([]);
            expect(await walkGeometries(db)).toHaveLength(N);
            expect(await walksAreTrue(db, { playing: true })).toEqual([]);
            const marks = await readShapeMarks(db, [shapeKey]);
            const start = marks.find((m) => m.beat < at - 1e-9)!;
            const there = marks.find((m) => sameBeat(m.beat, at))!;
            // Still the walk's own, listing the 11 and the joiner, one to a spot; each on the spot
            // it stands on there, when it stands on one
            expect(ownsEndSpots(there, [start])).toBe(false);
            expect(there.members.map((m) => m.marcherId).sort()).toEqual(
                [...walkers, joiner].sort(),
            );
            const slots = there.members.map((m) => m.slot);
            expect(new Set(slots).size).toBe(slots.length);
            const spotsThere = circleSpots(circle, N + 1);
            const r = await resolverOf(db);
            for (const m of there.members) {
                const stands = r.positionAt(m.marcherId, at);
                const onOne = spotsThere.findIndex((p) =>
                    near(stands, p, 0.01),
                );
                if (onOne >= 0)
                    expect([m.marcherId, m.slot]).toEqual([m.marcherId, onOne]);
            }
            // The shape after the walk lists it
            const inForce = [...marks]
                .reverse()
                .find((m) => m.beat <= b.end_beat + 1e-9)!;
            expect(inForce.members.map((m) => m.marcherId)).toContain(joiner);
            const joined = await tables(db);
            await performUndo(db);
            expect(await tables(db)).toEqual(before);
            await performRedo(db);
            expect(await tables(db)).toEqual(joined);

            // Walking the next page takes all 12, the joiner too
            const next = await walkShapeRound({
                db,
                target: { kind: "range", start: c.start_beat, end: c.end_beat },
                shapeKey,
                spots: 2,
            });
            expect(next.walking.map((w) => w.marcherId).sort()).toEqual(
                [...walkers, joiner].sort(),
            );
            expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        });
});

describeDbTests("Make shape match previous page on a bean cut in two", (it) => {
    // Cut halfway, each member stands where the static walk ends (turning 3 spots' worth while
    // sliding 3 is sliding 6): set back there, Basic took the last part for a move that goes
    // nowhere and dropped it. Cut a quarter of the way, nobody does
    for (const [share, where] of [
        [1 / 2, "halfway"],
        [1 / 4, "a quarter of the way"],
    ] as const)
        for (const mode of ["Basic", "Expert"] as const)
            it(`in ${mode}, on the page where a bean cut ${where} ends: the static walk is back in both parts, landing on its spots`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { shapeKey, members } = await placeCircle(db);
                await walk(db, shapeKey, 3);
                const plain = await playback(db, members);
                const { b } = await moves(db);
                await turnWalkEnd(db, shapeKey, members, 3, 3);
                const cut = b.start_beat + (b.end_beat - b.start_beat) * share;
                await splitTimelineAtBeat({ db, timelineId: b.id, beat: cut });
                expect(await walkGeometries(db)).toHaveLength(2 * N);
                const bean = await tables(db);
                await startTimelineResolver(db);
                const marks = await readShapeMarks(db, [shapeKey]);
                const mark = marks.find(
                    (m) => Math.abs(m.beat - b.end_beat) < 1e-9,
                )!;
                const previous = marks.find((m) => m.beat < b.end_beat)!;
                expect(
                    await writeMatchPreviousPage({
                        mark,
                        previous,
                        plan: {
                            ok: true,
                            target:
                                mode === "Basic"
                                    ? {
                                          kind: "point",
                                          beat: b.end_beat,
                                          box: {
                                              start: b.start_beat,
                                              end: b.end_beat,
                                          },
                                      }
                                    : {
                                          kind: "range",
                                          start: cut,
                                          end: b.end_beat,
                                      },
                            beat: b.end_beat,
                        },
                        queryClient: new QueryClient(),
                        failure: "Couldn't match",
                    }),
                ).toBe(true);
                await timelineResolverSettled();
                stopTimelineResolver();
                expect(
                    (await readShapeMarks(db, [shapeKey])).map((m) => m.beat),
                ).toEqual([previous.beat]);
                const geometries = await walkGeometries(db);
                expect(geometries).toHaveLength(2 * N);
                for (const g of geometries) expect("frame" in g).toBe(false);
                // The whole move as it was before the cut: the static walk, 3 round
                expectSamePlayback(
                    await playbackOver(db, members, b.start_beat, b.end_beat),
                    plain,
                );
                expect(await walksAreTrue(db, { playing: true })).toEqual([]);
                await performUndo(db);
                expect(await tables(db)).toEqual(bean);
            });
});
