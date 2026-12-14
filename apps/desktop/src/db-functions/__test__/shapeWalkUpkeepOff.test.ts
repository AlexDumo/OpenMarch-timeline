import { expect, vi } from "vitest";
import { sql } from "drizzle-orm";
import { describeDbTests } from "@/test/base";
import { outlineCircle } from "@/shapes/circle/circleGeometry";
import { walksAreTrue } from "../shapeWalkUpkeep";
import { moveMarchersInTarget } from "../timelineMoves";
import {
    CENTER,
    dragAsCanvas,
    editCircle,
    moves,
    N,
    placeCircle,
    walk,
} from "./shapeWalkShow";

/**
 * Negative control for the walks-are-true invariant (`shapeWalkFuzz.test.ts`): with the upkeep
 * switched off, an edit of the shape's mark leaves every walk stale, a walker's end spot dragged
 * off as the canvas drags it (a mark of the shape saved where the walk ends) leaves it linked but
 * off its walk, a row of the walker's own written over the walk leaves it linked under that row,
 * and a walk whose row stops before its move ends doesn't play as stored: `walksAreTrue` says so.
 */
vi.mock("../shapeWalkUpkeep", async (original) => ({
    ...(await original<typeof import("../shapeWalkUpkeep")>()),
    keepLinkedWalksTrueInTransaction: async () => ({
        rewritten: [],
        endsMoved: [],
        joined: [],
        straight: [],
        ended: [],
        marks: [],
    }),
}));

describeDbTests("Walks are true, with the upkeep off", (it) => {
    it("an edit of the shape's mark leaves every walk stale", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        expect(await walksAreTrue(db)).toEqual([]);
        // The circle twice as wide where it's placed, its members moved onto it
        await editCircle(db, shapeKey, members, outlineCircle(CENTER, 48, 0));
        const untrue = await walksAreTrue(db);
        expect(untrue).toHaveLength(N);
        expect(new Set(untrue.map((u) => u.problem))).toEqual(
            new Set(["stale"]),
        );
    });

    it("a walker's end spot dragged off as the canvas drags it, still linked, is off its walk", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b } = await moves(db);
        await dragAsCanvas(
            db,
            { kind: "range", start: b.start_beat, end: b.end_beat },
            b.end_beat,
            [{ marcherId: members[0]!, x: 600, y: 300 }],
        );
        expect(
            (await walksAreTrue(db)).map((u) => [u.marcherId, u.problem]),
        ).toEqual([[members[0], "stale"]]);
    });

    it("an Expert move written over a walk, still linked, is the walker's own move there", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        const { b } = await moves(db);
        const m = members[4]!;
        await moveMarchersInTarget({
            db,
            target: {
                kind: "range",
                start: b.start_beat + 2,
                end: b.start_beat + 6,
            },
            moves: [{ marcherId: m, x: CENTER.x, y: CENTER.y }],
        });
        expect(
            (await walksAreTrue(db, { playing: true })).map((u) => [
                u.marcherId,
                u.problem,
            ]),
        ).toEqual([[m, "ownMove"]]);
    });

    it("the playing check finds a walk that doesn't play as stored: its row stops three counts in (`notPlaying`)", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey, members } = await placeCircle(db);
        await walk(db, shapeKey, 3);
        expect(await walksAreTrue(db, { playing: true })).toEqual([]);
        // A row written over the walk is the walker's own move (`ownMove`, above), found before
        // playback is asked, so the walk's own row is cut short by hand: its path, frame, lane and
        // end spots are as the walk wrote them, but from three counts in the member stands still
        const { b } = await moves(db);
        const m = members[4]!;
        await db.run(sql`
            UPDATE timeline_assignments SET end_beat = ${b.start_beat + 3}
             WHERE marcher_id = ${m}
               AND start_beat = ${b.start_beat}
               AND end_beat = ${b.end_beat}`);
        expect(
            (await walksAreTrue(db, { playing: true })).map((u) => [
                u.marcherId,
                u.problem,
            ]),
        ).toEqual([[m, "notPlaying"]]);
        // Only on request: the rows, paths and spots the walk wrote are all there
        expect(await walksAreTrue(db, { playing: false })).toEqual([]);
    });
});
