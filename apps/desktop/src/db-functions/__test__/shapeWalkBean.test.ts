import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { type RouteGeometry, type XY } from "@openmarch/core";
import { DbConnection, describeDbTests } from "@/test/base";
import {
    circleSpots,
    outlineCircle,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { boxTool } from "@/shapes/box/boxTool";
import { filesBox } from "@/shapes/box/boxGeometry";
import { withMode } from "@/shapes/distribute/modes";
import { withDrawnTurn } from "@/shapes/frame/drawnTurn";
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
} from "../shapeRecipes";
import { walkLinkOf, walksAreTrue } from "../shapeWalkUpkeep";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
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

const circleRecipe = (params: CircleParams): ShapeRecipeRecord => ({
    kind: "circle",
    kindVersion: 2,
    params: { ...params, spots: N },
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
 * slot `(i + slide) % N`, and the mark saved over the one there (if any), in one edit
 */
async function markWalkEnd(
    db: DbConnection,
    shapeKey: number,
    members: readonly number[],
    recipe: ShapeRecipeRecord,
    at: readonly { x: number; y: number }[],
    slide: number,
    basic = false,
) {
    const { b } = await moves(db);
    const there = (await readShapeMarks(db, [shapeKey])).find(
        (m) => Math.abs(m.beat - b.end_beat) < 1e-9,
    );
    const slotOf = (i: number) => (((i + slide) % N) + N) % N;
    await moveMarchersInTarget({
        db,
        target: await walkTarget(db, basic),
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
        // The playback check: each path starts where its member stands, and lands on its end spot
        // carried by its frame
        expect(await walksAreTrue(db)).toEqual([]);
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
        it(`Make shape match previous page, in ${mode}, takes the frame away: the static walk is back, one undo step`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const { shapeKey, members } = await placeCircle(db);
            await walk(db, shapeKey, 3);
            const plain = await playback(db, members);
            const { b } = await moves(db);
            await turnWalkEnd(db, shapeKey, members, 3, 3);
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
            await expectWalkRound(db, members, circle, 3);
            expectSamePlayback(await playback(db, members), plain);
            expect(await walksAreTrue(db)).toEqual([]);
            const matched = await tables(db);

            await performUndo(db);
            expect(await tables(db)).toEqual(bean);
            await performRedo(db);
            expect(await tables(db)).toEqual(matched);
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
