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
});
