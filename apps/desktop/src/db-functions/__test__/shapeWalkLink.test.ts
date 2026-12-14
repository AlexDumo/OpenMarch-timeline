import { expect } from "vitest";
import type { XY } from "@openmarch/core";
import { DbConnection, describeDbTests } from "@/test/base";
import {
    circleSpots,
    outlineCircle,
    radiusOf,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { insertCounts } from "@/tempo/tempoWrites";
import { performRedo, performUndo, transactionWithHistory } from "../history";
import { deleteShapeRecipeInTransaction } from "../shapeRecipes";
import {
    LEAVES,
    onShapeWalkReport,
    walksAreTrue,
    type WalkUpkeep,
} from "../shapeWalkUpkeep";
import { holdFromPreviousPage } from "../timelineHoldFromPrevious";
import { moveMarchersInTarget } from "../timelineMoves";
import { resizeTimeline } from "../timelineResize";
import { readRoutes } from "../timelineRoutes";
import { walkFollowOf } from "@/pathways/pathTarget";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import { unlinkShapeWalks, walkShapeRound } from "../timelineShapeWalk";
import {
    circle,
    CENTER,
    editCircle,
    links,
    moves,
    N,
    placeCircle,
    playback,
    resolverOf,
    spots,
    tables,
    walk,
} from "./shapeWalkShow";

/**
 * The link (bean council D4 and D6, P6; #1208): a walk round a shape follows the shape where it
 * starts. Editing that shape works every member's walk out again and moves its end spot, in the
 * edit's undo step; a member added joins, one taken out or dragged off leaves and walks straight;
 * the shape deleted, or Unlink, ends the links and keeps playback as it was. The upkeep's report
 * (`ended`, `joined`, through `onShapeWalkReport`) is read here; nothing is shown.
 */

const near = (a: XY, b: { x: number; y: number }, tol = 1e-6) =>
    Math.hypot(a[0] - b.x, a[1] - b.y) <= tol;

/** What the walk upkeep reported over `edit`, as its listeners hear it once the edit commits */
async function reported(edit: () => Promise<unknown>): Promise<WalkUpkeep> {
    const out = {
        rewritten: [] as number[],
        endsMoved: [] as number[],
        joined: [] as WalkUpkeep["joined"][number][],
        ended: [] as WalkUpkeep["ended"][number][],
    };
    const stop = onShapeWalkReport((did) => {
        out.rewritten.push(...did.rewritten);
        out.endsMoved.push(...did.endsMoved);
        out.joined.push(...did.joined);
        out.ended.push(...did.ended);
    });
    try {
        await edit();
        return out;
    } finally {
        stop();
    }
}

/** Each member lands `count` spots on round `params`, along it all the way */
async function expectWalkRound(
    db: DbConnection,
    members: readonly number[],
    params: CircleParams,
    count: number,
) {
    const { b } = await moves(db);
    const r = await resolverOf(db);
    const at = circleSpots(params, members.length);
    const radius = radiusOf(params, members.length);
    members.forEach((m, i) => {
        expect(near(r.positionAt(m, b.start_beat), at[i]!)).toBe(true);
        expect(
            near(
                r.positionAt(m, b.end_beat),
                at[(i + count) % members.length]!,
            ),
        ).toBe(true);
        for (let k = 1; k < 16; k++) {
            const p = r.positionAt(
                m,
                b.start_beat + ((b.end_beat - b.start_beat) * k) / 16,
            );
            expect(
                Math.abs(
                    Math.hypot(p[0] - params.center.x, p[1] - params.center.y) -
                        radius,
                ),
            ).toBeLessThan(1e-6);
        }
    });
}

/** `marcherId` walks the move straight, from where it starts to where it ends */
async function expectStraight(db: DbConnection, marcherId: number) {
    const { b } = await moves(db);
    const r = await resolverOf(db);
    const A = r.positionAt(marcherId, b.start_beat);
    const B = r.positionAt(marcherId, b.end_beat);
    for (let k = 1; k < 8; k++) {
        const f = k / 8;
        const p = r.positionAt(
            marcherId,
            b.start_beat + (b.end_beat - b.start_beat) * f,
        );
        expect(
            near(p, {
                x: A[0] + (B[0] - A[0]) * f,
                y: A[1] + (B[1] - A[1]) * f,
            }),
        ).toBe(true);
    }
}

/** The owner's circle on page 14 made bigger, turned and moved (#1208, 2026-12-07) */
const EDITED = outlineCircle({ x: 430, y: 280 }, 36, Math.PI / 6);

describeDbTests("Walk round a shape: the link", (it) => {
    it("the owner's page 14 to 15: the circle made bigger, turned and moved, the walk goes round the new one and lands 3 spots on, in one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);

        const did = await reported(() =>
            editCircle(db, shapeKey, members, EDITED),
        );
        expect(did.ended).toEqual([]);
        expect(did.joined).toEqual([]);
        expect(did.endsMoved).toHaveLength(N);
        await expectWalkRound(db, members, EDITED, 3);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db)).toEqual([]);

        const edited = await tables(db);
        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
        await expectWalkRound(db, members, circle, 3);
        await performRedo(db);
        expect(await tables(db)).toEqual(edited);
    });

    it("the shape deleted: every link ends, the routes stay and play as before; Undo brings the links back", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const played = await playback(db, members);
        const walked = await tables(db);

        const did = await reported(() =>
            transactionWithHistory(db, "deleteShape", (tx) =>
                deleteShapeRecipeInTransaction(tx, shapeKey),
            ),
        );
        expect(did.ended).toHaveLength(N);
        for (const e of did.ended) {
            expect(e.shapeKey).toBe(shapeKey);
            expect(e.reason).toBe("noShape");
            expect(LEAVES.has(e.reason)).toBe(false);
        }
        expect(
            did.ended.map((e) => e.marcherId).sort((a, b) => a! - b!),
        ).toEqual([...members].sort((a, b) => a - b));
        expect(await links(db)).toEqual([]);
        expect(await playback(db, members)).toEqual(played);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("a member added to the shape where the walk starts joins it, and the spots are dealt again", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);
        const extra = (await resolverOf(db)).marcherIds()[N]!;
        const everyone = [...members, extra];

        const did = await reported(() =>
            editCircle(db, shapeKey, everyone, circle),
        );
        expect(did.ended).toEqual([]);
        expect(did.joined.map((j) => j.marcherId)).toEqual([extra]);
        await expectWalkRound(db, everyone, circle, 3);
        expect(await links(db)).toHaveLength(N + 1);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("a member taken out of the shape leaves: its link and path go and it walks straight; the others stay linked", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);
        const [out, ...rest] = members;

        const did = await reported(() =>
            editCircle(db, shapeKey, rest, circle),
        );
        expect(did.ended.map((e) => [e.marcherId, e.reason])).toEqual([
            [out, "notMember"],
        ]);
        await expectStraight(db, out!);
        await expectWalkRound(db, rest, circle, 3);
        expect(await links(db)).toHaveLength(N - 1);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("a member dragged off its spot where the walk starts leaves and walks straight; the others stay linked", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);
        const { a } = await moves(db);

        const did = await reported(() =>
            moveMarchersInTarget({
                db,
                target: { kind: "range", start: a.start_beat, end: a.end_beat },
                moves: [{ marcherId: members[0]!, x: 600, y: 300 }],
                keepUnchanged: true,
            }),
        );
        expect(did.ended.map((e) => e.marcherId)).toEqual([members[0]]);
        expect(LEAVES.has(did.ended[0]!.reason)).toBe(true);
        await expectStraight(db, members[0]!);
        expect(await links(db)).toHaveLength(N - 1);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("a member's end spot dragged off where the walk ends leaves the walk; it walks straight to where it was put", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);
        const played = await playback(db, members.slice(1));
        const { b } = await moves(db);

        const did = await reported(() =>
            moveMarchersInTarget({
                db,
                target: { kind: "range", start: b.start_beat, end: b.end_beat },
                moves: [{ marcherId: members[0]!, x: 600, y: 300 }],
                keepUnchanged: true,
            }),
        );
        expect(did.ended.map((e) => [e.marcherId, e.reason])).toEqual([
            [members[0], "offSpot"],
        ]);
        const r = await resolverOf(db);
        expect(
            near(r.positionAt(members[0]!, b.end_beat), { x: 600, y: 300 }),
        ).toBe(true);
        await expectStraight(db, members[0]!);
        expect(await playback(db, members.slice(1))).toEqual(played);
        expect(await links(db)).toHaveLength(N - 1);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("the walk's move made shorter keeps the walk round the shape, over its new length", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b } = await moves(db);

        const did = await reported(() =>
            resizeTimeline({
                db,
                timelineId: b.id,
                start: b.start_beat,
                end: b.end_beat - 2,
            }),
        );
        expect(did.ended).toEqual([]);
        expect((await moves(db)).b.end_beat).toBe(b.end_beat - 2);
        await expectWalkRound(db, members, circle, 3);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("counts inserted inside the walk keep it round the shape, over the longer move", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);
        const { b } = await moves(db);

        const did = await reported(() =>
            insertCounts({
                at: b.start_beat + 2,
                count: 2,
                duration: 0.5,
                drill: "adjust",
            }),
        );
        expect(did.ended).toEqual([]);
        const longer = (await moves(db)).b;
        expect(longer.end_beat - longer.start_beat).toBe(
            b.end_beat - b.start_beat + 2,
        );
        await expectWalkRound(db, members, circle, 3);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("held after page 15: the hold goes on from the moved end spot, and an edit inside the hold leaves the walk's end alone", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b, c } = await moves(db);
        const held = await holdFromPreviousPage({
            db,
            pageBox: { start: c.start_beat, end: c.end_beat },
            marcherIds: members,
        });
        expect(held.skipped).toEqual([]);

        // The circle edited where the walk starts: each member holds on its new end spot
        await editCircle(db, shapeKey, members, EDITED);
        const at = circleSpots(EDITED, N);
        let r = await resolverOf(db);
        members.forEach((m, i) => {
            for (const beat of [
                b.end_beat,
                (c.start_beat + c.end_beat) / 2,
                c.end_beat,
            ])
                expect(near(r.positionAt(m, beat), at[(i + 3) % N]!)).toBe(
                    true,
                );
        });
        expect(await walksAreTrue(db)).toEqual([]);

        // A member moved at the hold's end: it walks over the held page from where the walk left
        // it, and the walk's end stays (#1460)
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: c.start_beat, end: c.end_beat },
            moves: [{ marcherId: members[0]!, x: 600, y: 300 }],
            keepUnchanged: true,
        });
        r = await resolverOf(db);
        expect(near(r.positionAt(members[0]!, b.end_beat), at[3]!)).toBe(true);
        expect(
            near(r.positionAt(members[0]!, c.end_beat), { x: 600, y: 300 }),
        ).toBe(true);
        expect(await links(db)).toHaveLength(N);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("Unlink takes only the link rows: playback stays, and a later edit of the shape leaves the unlinked member's path alone", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const walked = await tables(db);
        const played = await playback(db, members);
        const one = done.walking[0]!;

        const ended = await unlinkShapeWalks({ db, routeIds: [one.routeId] });
        expect(ended).toEqual([
            {
                shapeKey,
                marcherId: one.marcherId,
                reason: "unlinked",
            },
        ]);
        const unlinked = await tables(db);
        expect(unlinked.routes).toEqual(walked.routes);
        expect(unlinked.lanes).toEqual(walked.lanes);
        expect(unlinked.links).toHaveLength(N - 1);
        expect(await playback(db, members)).toEqual(played);

        // The shape edited: the others follow it, the unlinked member keeps its own path and
        // doesn't join again
        const path = unlinked.routes.find((x) => x.id === one.routeId)!;
        const did = await reported(() =>
            editCircle(db, shapeKey, members, EDITED),
        );
        expect(did.joined).toEqual([]);
        expect(did.ended).toEqual([]);
        expect(
            (await tables(db)).routes.find((x) => x.id === one.routeId),
        ).toEqual(path);
        expect(await links(db)).toHaveLength(N - 1);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });
    it("chained walks: the shape widened where the first starts, the second goes on round the new circle from where the first now ends", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { c } = await moves(db);
        await walkShapeRound({
            db,
            target: { kind: "range", start: c.start_beat, end: c.end_beat },
            shapeKey,
            spots: 2,
        });
        const walked = await tables(db);

        const wider = outlineCircle(CENTER, 48, 0);
        const did = await reported(() =>
            editCircle(db, shapeKey, members, wider),
        );
        expect(did.ended).toEqual([]);
        expect(did.endsMoved).toHaveLength(2 * N);
        await expectWalkRound(db, members, wider, 3);
        const at = circleSpots(wider, N);
        const radius = radiusOf(wider, N);
        const r = await resolverOf(db);
        members.forEach((m, i) => {
            expect(near(r.positionAt(m, c.end_beat), at[(i + 5) % N]!)).toBe(
                true,
            );
            for (let k = 0; k <= 16; k++) {
                const p = r.positionAt(
                    m,
                    c.start_beat + ((c.end_beat - c.start_beat) * k) / 16,
                );
                expect(
                    Math.abs(
                        Math.hypot(p[0] - CENTER.x, p[1] - CENTER.y) - radius,
                    ),
                ).toBeLessThan(1e-6);
            }
        });
        expect(await links(db)).toHaveLength(2 * N);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("a member dragged off the shape where a carried walk starts isn't walked round: it keeps its own move, the others walk", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b, c } = await moves(db);
        // Dragged off its end spot where the first walk ends, it left that walk
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: b.start_beat, end: b.end_beat },
            moves: [{ marcherId: members[0]!, x: 600, y: 300 }],
            keepUnchanged: true,
        });
        const before = (await resolverOf(db)).positionAt(
            members[0]!,
            c.end_beat,
        );

        const done = await walkShapeRound({
            db,
            target: { kind: "range", start: c.start_beat, end: c.end_beat },
            shapeKey,
            spots: 2,
        });
        expect(done.straight).toEqual([
            { marcherId: members[0], reason: "offSpot" },
        ]);
        expect(done.walking).toHaveLength(N - 1);
        const r = await resolverOf(db);
        expect(
            near(r.positionAt(members[0]!, c.end_beat), {
                x: before[0],
                y: before[1],
            }),
        ).toBe(true);
        expect(await walksAreTrue(db)).toEqual([]);
    });

    it("a window starting mid-move walks round only those standing on the shape there", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b } = await moves(db);
        // Mid-move, nobody stands on the circle: nothing to walk
        await expect(
            walkShapeRound({
                db,
                target: {
                    kind: "range",
                    start: b.start_beat + 2,
                    end: b.end_beat,
                },
                shapeKey,
                spots: 3,
            }),
        ).rejects.toMatchObject({
            text: { key: "timeline.refusals.walk.noneOnSpot" },
        });

        // Held on the circle over the page, they stand on it mid-page and walk from there
        const held = await holdFromPreviousPage({
            db,
            pageBox: { start: b.start_beat, end: b.end_beat },
            marcherIds: members,
        });
        expect(held.skipped).toEqual([]);
        const done = await walkShapeRound({
            db,
            target: { kind: "range", start: b.start_beat + 2, end: b.end_beat },
            shapeKey,
            spots: 3,
        });
        expect(done.straight).toEqual([]);
        expect(done.walking).toHaveLength(N);
        const r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(near(r.positionAt(m, b.end_beat), spots[(i + 3) % N]!)).toBe(
                true,
            ),
        );
        expect(await walksAreTrue(db)).toEqual([]);
    });
    it("Unlink on one part of a walk cut in two unlinks the whole walk, and playback stays", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b } = await moves(db);
        await splitTimelineAtBeat({
            db,
            timelineId: b.id,
            beat: b.start_beat + 2,
        });
        expect(await links(db)).toHaveLength(2 * N);
        const played = await playback(db, members);
        const second = (await links(db)).find(
            (l) => JSON.parse(l.data!).part.from > 0,
        )!;

        const ended = await unlinkShapeWalks({
            db,
            routeIds: [second.route_id],
        });
        expect(ended).toHaveLength(2);
        expect(new Set(ended.map((e) => e.marcherId)).size).toBe(1);
        expect(await links(db)).toHaveLength(2 * N - 2);
        expect(await playback(db, members)).toEqual(played);
        expect(await walksAreTrue(db)).toEqual([]);
    });
    it("the path bar's label reads the walk off its route: the shape and where the walk starts, gone once unlinked", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        const done = await walk(db, shapeKey, 3);
        const { b } = await moves(db);
        const routes = await readRoutes(db);
        const mine = routes.find(
            (r) => r.routeId === done.walking[0]!.routeId,
        )!;
        expect(walkFollowOf(mine, routes)).toEqual({
            shapeKey,
            start: b.start_beat,
        });

        await unlinkShapeWalks({ db, routeIds: [mine.routeId] });
        const after = await readRoutes(db);
        const unlinked = after.find((r) => r.routeId === mine.routeId)!;
        expect(unlinked.walkLink).toBeUndefined();
        expect(walkFollowOf(unlinked, after)).toBeNull();
    });
});
