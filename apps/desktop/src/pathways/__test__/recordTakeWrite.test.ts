import { afterEach, expect } from "vitest";
import { TICKS_PER_BEAT } from "@openmarch/core";
import { type DbConnection, describeDbTests, schema } from "@/test/base";
import { readShowTiming } from "@/timeline/showTiming";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { createLastPage, deletePages } from "@/db-functions/page";
import { moveMarchersInTarget } from "@/db-functions/timelineMoves";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import { exactPathFromSamples, type RecordedSample } from "../recordedPath";
import { writeTake } from "../recordTakeWrite";

/**
 * Saving a Record path take (`writeTake`): the window's move is written and each marcher's walk is
 * stored as its exact path there. Pages 1–3 are empty pages of 8 counts, so page 2 is `[9, 17)`.
 */

afterEach(() => stopTimelineResolver());

const resolver = () => useTimelineResolverStore.getState().resolver!;

/** Pages 1–3 of 8 counts, nobody moved */
async function pages(db: DbConnection): Promise<number[]> {
    const all = [...(await readShowTiming(db)).pages].sort(
        (a, b) => a.order - b.order,
    );
    await deletePages({
        db,
        pageIds: new Set(all.filter((p) => p.order >= 2).map((p) => p.id)),
    });
    for (let i = 0; i < 2; i++) await createLastPage({ db, newPageCounts: 8 });
    await startTimelineResolver(db);
    return resolver().marcherIds();
}

/** A hand-drawn walk from `from` to `to` over `ticks`, bowing out to the side */
function walk(
    from: { x: number; y: number },
    to: { x: number; y: number },
    ticks: number,
): RecordedSample[] {
    const out: RecordedSample[] = [];
    for (let tick = 0; tick <= ticks; tick += 16) {
        const t = tick / ticks;
        out.push({
            tick,
            x: from.x + (to.x - from.x) * t,
            y: from.y + (to.y - from.y) * t + 40 * Math.sin(t * Math.PI),
        });
    }
    return out;
}

/** The exact path stored for `marcherId`'s move over `[start, end]`, or undefined */
async function storedPath(
    db: DbConnection,
    marcherId: number,
    start: number,
    end: number,
): Promise<unknown> {
    const assignments = await db
        .select()
        .from(schema.timeline_assignments)
        .all();
    const transitions = await db
        .select()
        .from(schema.timeline_transitions)
        .all();
    const lanes = await db.select().from(schema.timeline_lanes).all();
    const routes = await db.select().from(schema.timeline_routes).all();
    const mine = assignments.find(
        (a) =>
            a.marcher_id === marcherId &&
            transitions.some(
                (t) =>
                    t.id === a.transition_id &&
                    t.start_beat === start &&
                    t.end_beat === end,
            ),
    );
    const lane =
        mine &&
        lanes.find(
            (l) =>
                l.transition_id === mine.transition_id &&
                l.slot_index === mine.slot_index,
        );
    const exact =
        lane && routes.find((r) => r.id === lane.route_id)?.exact_path;
    return exact ? JSON.parse(exact) : undefined;
}

describeDbTests("Saving a Record path take", (it) => {
    it("stores each marcher's walk as the exact path of the move over the window", async ({
        db,
        marchersAndPages: _,
    }) => {
        const [first, second] = await pages(db);
        const ticks = 8 * TICKS_PER_BEAT;
        const takes = [first!, second!].map((marcherId, i) => {
            const [x, y] = resolver().positionAt(marcherId, 9);
            const to = { x: x + 60, y: y + 20 * i };
            return {
                marcherId,
                to,
                path: exactPathFromSamples(
                    walk({ x, y }, to, ticks),
                    ticks,
                    0.1125,
                )!,
            };
        });
        const written = await writeTake({
            database: db,
            start: 9,
            end: 17,
            paths: takes.map(({ marcherId, path }) => ({ marcherId, path })),
            moves: takes.map(({ marcherId, to }) => ({ marcherId, ...to })),
        });
        expect([...written.skipped]).toEqual([]);
        expect([...written.saved].sort()).toEqual(
            takes.map((t) => t.marcherId).sort(),
        );
        await timelineResolverSettled();
        // Each walk is stored on its marcher's lane in the move ending at 17
        const T = schema.timeline_transitions;
        const A = schema.timeline_assignments;
        const L = schema.timeline_lanes;
        const R = schema.timeline_routes;
        for (const { marcherId, path, to } of takes) {
            const [x, y] = resolver().positionAt(marcherId, 17);
            expect(Math.hypot(x - to.x, y - to.y)).toBeLessThan(1e-6);
            const lanes = await db.select().from(L).all();
            const routes = await db.select().from(R).all();
            const assignments = await db.select().from(A).all();
            const transitions = await db.select().from(T).all();
            const mine = assignments.find(
                (a) =>
                    a.marcher_id === marcherId &&
                    transitions.find((t) => t.id === a.transition_id)
                        ?.end_beat === 17,
            )!;
            expect(mine).toBeDefined();
            const lane = lanes.find(
                (l) =>
                    l.transition_id === mine.transition_id &&
                    l.slot_index === mine.slot_index,
            )!;
            expect(lane).toBeDefined();
            const route = routes.find((r) => r.id === lane.route_id)!;
            expect(JSON.parse(route.exact_path!)).toEqual(path);
        }
    });

    for (const [name, moved, start] of [
        ["moves over pages 1 and 2, a take over both", [1, 9], 1],
        ["a move over page 2, a take over its second half", [9], 13],
    ] as const)
        it(`a marcher ending on its old spot is skipped, the others still save (${name})`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const [kept, other] = await pages(db);
            // Its own moves already there, each a page long
            for (const [i, from] of moved.entries()) {
                await moveMarchersInTarget({
                    db,
                    target: { kind: "range", start: from, end: from + 8 },
                    moves: [kept!, other!].map((marcherId) => {
                        const [x, y] = resolver().positionAt(marcherId, from);
                        return { marcherId, x: x + 10 * (i + 1), y };
                    }),
                });
                await timelineResolverSettled();
            }
            const ticks = (17 - start) * TICKS_PER_BEAT;
            const takeOf = (
                marcherId: number,
                to: { x: number; y: number },
            ) => {
                const [x, y] = resolver().positionAt(marcherId, start);
                return {
                    marcherId,
                    to,
                    path: exactPathFromSamples(
                        walk({ x, y }, to, ticks),
                        ticks,
                        0.1125,
                    )!,
                };
            };
            // One ends where it already stood at 17 (Record keeps its old spot); one somewhere new
            const [kx, ky] = resolver().positionAt(kept!, 17);
            const [ox, oy] = resolver().positionAt(other!, 17);
            const takes = [
                takeOf(kept!, { x: kx, y: ky }),
                takeOf(other!, { x: ox + 50, y: oy + 30 }),
            ];
            const written = await writeTake({
                database: db,
                start,
                end: 17,
                paths: takes.map(({ marcherId, path }) => ({
                    marcherId,
                    path,
                })),
                moves: takes.map(({ marcherId, to }) => ({ marcherId, ...to })),
            });
            await timelineResolverSettled();
            expect([...written.saved]).toEqual([other]);
            expect([...written.skipped.keys()]).toEqual([kept]);
            expect(written.skipped.get(kept!)).toMatch(/isn't in this move/);
            expect(await storedPath(db, other!, start, 17)).toEqual(
                takes[1]!.path,
            );
            expect(await storedPath(db, kept!, start, 17)).toBeUndefined();
        });

    it("a Held marcher ending on its old spot is named as skipped, the others still save", async ({
        db,
        marchersAndPages: _,
    }) => {
        const [held, other] = await pages(db);
        // Held over page 3
        await holdFromPreviousPage({
            db,
            pageBox: { start: 17, end: 25 },
            marcherIds: [held!],
        });
        await timelineResolverSettled();
        const ticks = 8 * TICKS_PER_BEAT;
        const takeOf = (marcherId: number, to: { x: number; y: number }) => {
            const [x, y] = resolver().positionAt(marcherId, 17);
            return {
                marcherId,
                to,
                path: exactPathFromSamples(
                    walk({ x, y }, to, ticks),
                    ticks,
                    0.1125,
                )!,
            };
        };
        const [hx, hy] = resolver().positionAt(held!, 25);
        const [ox, oy] = resolver().positionAt(other!, 25);
        const takes = [
            takeOf(held!, { x: hx, y: hy }),
            takeOf(other!, { x: ox + 50, y: oy + 30 }),
        ];
        const written = await writeTake({
            database: db,
            start: 17,
            end: 25,
            paths: takes.map(({ marcherId, path }) => ({ marcherId, path })),
            moves: takes.map(({ marcherId, to }) => ({ marcherId, ...to })),
        });
        await timelineResolverSettled();
        expect([...written.saved]).toEqual([other]);
        expect([...written.skipped.keys()]).toEqual([held]);
        expect(written.skipped.get(held!)).toMatch(/isn't in this move/);
        expect(await storedPath(db, other!, 17, 25)).toEqual(takes[1]!.path);
    });
});
