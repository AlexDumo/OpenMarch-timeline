import { expect } from "vitest";
import type { XY } from "@openmarch/core";
import { describeDbTests } from "@/test/base";
import { performRedo, performUndo } from "../history";
import { drawRoute } from "../timelineRoutes";
import { walksAreTrue } from "../shapeWalkUpkeep";
import {
    readShapeSlide,
    removeShapeWalk,
    shapeWalkAt,
    shownWalkOf,
    slideShapeRound,
} from "../timelineShapeWalk";
import {
    CENTER,
    circle,
    links,
    moves,
    N,
    placeCircle,
    resolverOf,
    spots,
    tables,
    walk,
} from "./shapeWalkShow";
import { radiusOf } from "@/shapes/circle/circleGeometry";

/**
 * The slide, the data (bean council D7, P7; #1208): what the Follow tool's slide on a placed loop
 * shape starts from (`readShapeSlide`: the members' start spots and the walk there now), a slide
 * written again over one already there, a slide back to 0 (everyone back on their own spots, the
 * walk gone), and Remove trail on a walk (`removeShapeWalk`: straight to the same end spots). Each
 * is one undo step.
 */

const near = (a: XY, b: { x: number; y: number }, tol = 1e-6) =>
    Math.hypot(a[0] - b.x, a[1] - b.y) <= tol;

/** The second move, as the slide's edit window */
async function window(db: Parameters<typeof moves>[0]) {
    const { b } = await moves(db);
    return {
        b,
        target: {
            kind: "range" as const,
            start: b.start_beat,
            end: b.end_beat,
        },
    };
}

describeDbTests("The slide: the data", (it) => {
    it("starts from each member's spot and the walk there now", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { target } = await window(db);
        const first = await readShapeSlide({ db, target, shapeKey });
        expect(first.n).toBe(N);
        expect(first.stored).toBe(0);
        expect(first.members.map((m) => m.marcherId)).toEqual(members);
        first.members.forEach((m, i) => {
            expect(m.slot).toBe(i);
            expect(Math.hypot(m.at.x - spots[i]!.x, m.at.y - spots[i]!.y)).toBe(
                0,
            );
        });

        await walk(db, shapeKey, -5);
        expect((await readShapeSlide({ db, target, shapeKey })).stored).toBe(
            -5,
        );
        // Slid again: the new walk replaces the old
        await slideShapeRound({ db, target, shapeKey, spots: 15 });
        expect((await readShapeSlide({ db, target, shapeKey })).stored).toBe(
            15,
        );
    });

    it("slid again over a walk: everyone goes on from their own spot, one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b, target } = await window(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);

        await slideShapeRound({ db, target, shapeKey, spots: 7 });
        const r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(near(r.positionAt(m, b.end_beat), spots[(i + 7) % N]!)).toBe(
                true,
            ),
        );
        const now = await links(db);
        expect(now).toHaveLength(N);
        expect(now.every((l) => JSON.parse(l.data!).spots === 7)).toBe(true);
        expect(await walksAreTrue(db)).toEqual([]);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("slid back to 0: everyone ends on their own spot, the walk goes, one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b, target } = await window(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);

        const done = await slideShapeRound({ db, target, shapeKey, spots: 0 });
        expect(done.walking).toEqual([]);
        const r = await resolverOf(db);
        members.forEach((m, i) =>
            expect(near(r.positionAt(m, b.end_beat), spots[i]!)).toBe(true),
        );
        expect(await links(db)).toEqual([]);
        expect(await shapeWalkAt(db, shapeKey, b.end_beat)).toBeNull();
        expect((await readShapeSlide({ db, target, shapeKey })).stored).toBe(0);

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
        await performRedo(db);
        expect(await links(db)).toEqual([]);
    });

    it("slid to 0 with no walk there: nothing is written", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        const { target } = await window(db);
        const before = await tables(db);
        const done = await slideShapeRound({ db, target, shapeKey, spots: 0 });
        expect(done.walking).toEqual([]);
        expect(await tables(db)).toEqual(before);
    });

    it("Remove trail on a walk: everyone walks straight to the same end spot, one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        const { b } = await window(db);
        await walk(db, shapeKey, 3);
        const walked = await tables(db);
        const here = (await shapeWalkAt(db, shapeKey, b.end_beat))!;
        expect(here.spots).toBe(3);
        expect([...here.marcherIds].sort((x, y) => x - y)).toEqual(
            [...members].sort((x, y) => x - y),
        );

        const removed = await removeShapeWalk({ db, routeIds: here.routeIds });
        expect(removed.marcherIds).toEqual([...members].sort((x, y) => x - y));
        expect(await links(db)).toEqual([]);
        const r = await resolverOf(db);
        const mid = b.start_beat + (b.end_beat - b.start_beat) / 2;
        const radius = radiusOf(circle, N);
        members.forEach((m, i) => {
            expect(near(r.positionAt(m, b.end_beat), spots[(i + 3) % N]!)).toBe(
                true,
            );
            // Straight across the circle now, not round it
            const p = r.positionAt(m, mid);
            expect(Math.hypot(p[0] - CENTER.x, p[1] - CENTER.y)).toBeLessThan(
                radius - 1,
            );
        });

        await performUndo(db);
        expect(await tables(db)).toEqual(walked);
    });

    it("the selected marchers' own paths are a walk when every one is linked to the same shape's", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await placeCircle(db);
        const { b } = await window(db);
        const done = await walk(db, shapeKey, 4);
        const routeIds = done.walking.map((w) => w.routeId);

        expect(await shownWalkOf(db, routeIds)).toEqual({
            shapeKey,
            spots: 4,
            routeIds,
        });
        expect((await shownWalkOf(db, routeIds.slice(0, 2)))?.spots).toBe(4);
        expect(await shownWalkOf(db, [])).toBeNull();

        // A path drawn over one member's walk: its route is an own path like any other now
        await drawRoute({
            db,
            timelineId: b.id,
            marcherId: done.walking[0]!.marcherId,
            points: [{ at: [CENTER.x, CENTER.y] }],
        });
        expect(await shownWalkOf(db, routeIds)).toBeNull();
        expect(await shownWalkOf(db, routeIds.slice(1))).not.toBeNull();
    });
});
