/* eslint-disable max-lines-per-function */
import { afterEach, expect } from "vitest";
import { eq } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { performRedo, performUndo } from "@/db-functions/history";
import { readAllShapeRecipes } from "@/db-functions/shapeRecipes";
import { allAgentTools } from "@/agents/agentTools";
import { openShow, showClosed, showOpened } from "@/agents/openShow";
import { runAgentCall } from "@/agents/runAgentCall";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { useEditorModeStore } from "@/stores/EditorModeStore";

/**
 * Turning shapes (#355, bean council D1 and D5): a member that rides a turned move between two
 * marks of its shape walks its own lane in the turn, so the shape wheels as one. On the
 * `marchersAndPages` show page N's box is `[8N − 7, 8N + 1)`: a shape placed on page 2 has its mark
 * at count 17, one on page 3 at count 25.
 */

afterEach(() => {
    stopTimelineResolver();
    showClosed();
    useEditorModeStore.setState({ mode: "expert" });
});

const IDS = [1, 2, 3, 4, 5, 6];
const performers = IDS.map((id) => `m_${id}`);

const positionAt = (marcherId: number, beat: number) =>
    useTimelineResolverStore.getState().resolver!.positionAt(marcherId, beat);

const pageAt = async (db: DbConnection, start: number) =>
    pageFlags((await readShowTiming(db)).pages).find(
        (f) => f.range?.start === start,
    )!.page.id;

async function callAgent(tool: string, args: Record<string, unknown>) {
    const show = openShow() ?? showOpened("Show");
    const tools = new Map(allAgentTools().map((t) => [t.listing.name, t]));
    return (
        await runAgentCall(
            {
                callId: "c1",
                tool,
                args: { show: show.id, ...args },
                client: "Test Agent",
            },
            tools,
            new AbortController().signal,
        )
    ).result as Record<string, unknown>;
}

/** The blend links, lanes and routes the show stores, by id */
async function blends(db: DbConnection) {
    const links = await db
        .select()
        .from(schema.timeline_route_sources)
        .where(eq(schema.timeline_route_sources.kind, "recipe"))
        .all();
    const lanes = await db.select().from(schema.timeline_lanes).all();
    const routes = await db.select().from(schema.timeline_routes).all();
    return { links, lanes, routes };
}

const centerOf = (points: readonly (readonly [number, number])[]) =>
    [
        points.reduce((s, p) => s + p[0], 0) / points.length,
        points.reduce((s, p) => s + p[1], 0) / points.length,
    ] as const;

/** A box placed on page 2 (count 17), its members cleared off page 3 so page 3 carries it */
async function boxOnPage2(db: DbConnection) {
    await startTimelineResolver(db);
    const page2 = await pageAt(db, 9);
    const page3 = await pageAt(db, 17);
    const placed = await callAgent("place_shape", {
        performers,
        when: { page: `pg_${page2}` },
        shape: {
            kind: "box",
            center: { x_steps: 0, y_steps: 30 },
            columns: 3,
        },
    });
    expect(placed).toMatchObject({ ok: true });
    const shape = (placed.changed as { shapes: string[] }).shapes[0]!;
    await callAgent("clear_positions", {
        performers,
        page: `pg_${page3}`,
    });
    await timelineResolverSettled();
    return { page2, page3, shape };
}

describeDbTests("turning shapes", (it) => {
    it("a box turned a quarter on page 3 wheels about its center, in one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await boxOnPage2(db);
        // Nothing turns yet: no links, no lanes
        expect((await blends(db)).links).toEqual([]);
        const from = IDS.map((id) => positionAt(id, 17));
        const center = centerOf(from);

        const turned = await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 90,
        });
        expect(turned).toMatchObject({ ok: true });
        await timelineResolverSettled();
        const marks = await readAllShapeRecipes(db);
        expect(marks.map((m) => m.beat)).toEqual([17, 25]);
        expect(marks[0]!.shapeKey).toBe(marks[1]!.shapeKey);

        const laid = await blends(db);
        expect(laid.links).toHaveLength(IDS.length);
        for (const link of laid.links)
            expect(JSON.parse(link.data!)).toEqual({
                v: 1,
                shapeKey: marks[0]!.shapeKey,
                role: "blend",
            });

        // Halfway, every member is an eighth of a turn round the center, as far from it as ever
        IDS.forEach((id, i) => {
            const [ax, ay] = from[i]!;
            const dx = ax - center[0];
            const dy = ay - center[1];
            const c = Math.cos(Math.PI / 4);
            const s = Math.sin(Math.PI / 4);
            const [x, y] = positionAt(id, 21);
            expect(x).toBeCloseTo(center[0] + c * dx - s * dy, 6);
            expect(y).toBeCloseTo(center[1] + s * dx + c * dy, 6);
            // And it arrives on its spot, exactly
            const [bx, by] = positionAt(id, 25);
            expect(bx).toBeCloseTo(center[0] - dy, 6);
            expect(by).toBeCloseTo(center[1] + dx, 6);
        });

        // Undo takes the turn and its lanes away in one step; redo brings back the same rows
        await performUndo(db);
        await timelineResolverSettled();
        expect((await blends(db)).links).toEqual([]);
        expect((await readAllShapeRecipes(db)).map((m) => m.beat)).toEqual([
            17,
        ]);
        await performRedo(db);
        await timelineResolverSettled();
        expect(await blends(db)).toEqual(laid);
    });
});
