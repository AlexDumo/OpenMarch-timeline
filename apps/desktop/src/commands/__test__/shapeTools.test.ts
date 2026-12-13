/* eslint-disable max-lines-per-function */
import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { eq } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { createItems } from "@/db-functions/items";
import { getMarcherRowsIncludingItems } from "@/db-functions/marcher";
import {
    readAllShapeRecipes,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import { dbMarcherToMarcher } from "@/global/classes/Marcher";
import { queryClient } from "@/global/queryClient";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { allAgentTools } from "@/agents/agentTools";
import {
    currentContextSnapshot,
    issueContextToken,
} from "@/agents/contextToken";
import { openShow, showClosed, showOpened } from "@/agents/openShow";
import { runAgentCall } from "@/agents/runAgentCall";
import { showRevision } from "@/agents/showRevision";
import { useBasicLocksStore } from "@/timeline/basicLocks";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { refreshHeldMarks, useHeldMarksStore } from "@/timeline/useHeldMarks";
import type { PageBox } from "@/stores/TimelineSelectionStore";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { usePreviewModeStore } from "@/stores/PreviewModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { arcGuide, END_KEYS } from "@/shapes/arc/arcGeometry";
import { arcTool } from "@/shapes/arc/arcTool";
import { boxTool } from "@/shapes/box/boxTool";
import { RADIUS_HANDLE } from "@/shapes/circle/circleGeometry";
import { circleTool } from "@/shapes/circle/circleTool";
import { DEGREE } from "@/shapes/frame/frame";
import { dragShape, flipShape, turnShape } from "@/shapes/frame/gestures";
import { carryPivot, pivotOf } from "@/shapes/frame/pivot";
import { groupTool } from "@/shapes/group/groupTool";
import { setShapeField } from "@/shapes/field/shapeField";
import {
    lineInterval,
    SMOOTH,
    type LineParams,
} from "@/shapes/line/lineGeometry";
import { LINE_ROWS } from "@/shapes/line/lineRows";
import { keptInterval } from "@/shapes/line/lineTool";
import { commitBox } from "@/shapes/placed/commitBox";
import { groupMarchers } from "@/shapes/placed/groupMarchers";
import {
    invalidatePlacedBoxes,
    placedBoxesRead,
    usePlacedBoxStore,
} from "@/shapes/placed/placedBoxStore";
import { ungroupShape } from "@/shapes/placed/ungroupShape";
import { editShapeCommand } from "../editShape";
import { runCommand } from "../runCommand";
import {
    exactToolEnv,
    readPlacedShapesAt,
    toFieldPoint,
} from "../shapeHelpers";
import { ungroupShapeCommand } from "../ungroupShape";

/**
 * Tests for `list_shapes`, `edit_shape` and `ungroup_shape`, including parity with the person's
 * real `commitBox` and `ungroupShape` paths.
 */

afterEach(() => {
    stopTimelineResolver();
    showClosed();
    setShapeField(null);
    useBasicLocksStore.setState({ boxes: [], locked: new Map() });
    useTimelineSelectionStore.getState().reset();
    useEditorModeStore.setState({ mode: "expert" });
    useIsPlayingStore.setState({ isPlaying: false });
    usePreviewModeStore.setState({ isPreview: false });
    usePlacedBoxStore.setState({ recipes: [], ends: new Map() });
    useHeldMarksStore.setState({ marks: [], version: null });
});

const IDS = [1, 2, 3, 4, 5, 6];

const positionAt = (marcherId: number, beat: number) =>
    useTimelineResolverStore.getState().resolver!.positionAt(marcherId, beat);

const spotsAt = (ids: readonly number[], beat: number) =>
    ids.map((id) => positionAt(id, beat));

const pageAt = async (db: DbConnection, start: number) =>
    pageFlags((await readShowTiming(db)).pages).find(
        (f) => f.range?.start === start,
    )!.page.id;

const page2Of = (db: DbConnection) => pageAt(db, 9);
const page3Of = (db: DbConnection) => pageAt(db, 17);

const fieldProperties = () =>
    queryClient.fetchQuery(fieldPropertiesQueryOptions());

async function callAgent(
    tool: string,
    args: Record<string, unknown>,
    includeShow = true,
) {
    const show = openShow() ?? showOpened("Show");
    const tools = new Map(allAgentTools().map((t) => [t.listing.name, t]));
    return (
        await runAgentCall(
            {
                callId: "c1",
                tool,
                args: includeShow ? { show: show.id, ...args } : args,
                client: "Test Agent",
            },
            tools,
            new AbortController().signal,
        )
    ).result as Record<string, unknown>;
}

const comparable = (recipes: readonly StoredShapeRecipe[]) =>
    JSON.parse(
        JSON.stringify(
            recipes.map(({ id: _, timelineId: __, members, ...recipe }) => ({
                ...recipe,
                members: [...members].sort((a, b) => a.marcherId - b.marcherId),
            })),
        ),
        (_key, value: unknown) =>
            typeof value === "number" ? Math.round(value * 1e6) / 1e6 : value,
    ) as unknown;

async function registerField(db: DbConnection, beat = 17) {
    const field = await fieldProperties();
    const marchers = (await getMarcherRowsIncludingItems({ db })).map(
        dbMarcherToMarcher,
    );
    setShapeField({
        fieldProperties: () => field,
        zoom: () => 1,
        marchers: () => marchers,
        drawn: (ids) =>
            new Map(
                ids.map((id) => {
                    const [x, y] = positionAt(id, beat);
                    return [id, { x, y }];
                }),
            ),
    });
    return field;
}

describeDbTests("list_shapes, edit_shape and ungroup_shape", (it) => {
    it("list_shapes lists circle, box, line, arc and group with sh_ ids, m_ members and params in steps", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const page3 = await page3Of(db);

        // Place circle, box, line, arc on page 2
        const c = await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "circle",
                center: { x_steps: -20, y_steps: 25 },
                radius_steps: 4,
            },
        });
        const b = await callAgent("place_shape", {
            performers: ["m_5", "m_6", "m_7", "m_8", "m_9", "m_10"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "box",
                center: { x_steps: 0, y_steps: 30 },
                columns: 3,
                spacing_steps: 2,
                depth_steps: 3,
            },
        });
        const l = await callAgent("place_shape", {
            performers: ["m_11", "m_12", "m_13", "m_14"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: 10, y_steps: 20 },
                end: { x_steps: 19, y_steps: 20 },
            },
        });
        const a = await callAgent("place_shape", {
            performers: ["m_15", "m_16", "m_17", "m_18"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "arc",
                start: { x_steps: 24, y_steps: 20 },
                end: { x_steps: 36, y_steps: 20 },
                sweep_degrees: 120,
            },
        });
        expect(c.ok && b.ok && l.ok && a.ok).toBe(true);

        // Also create a group via the person's groupMarchers on page 2
        await registerField(db, 17);
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await groupMarchers([19, 20, 21], new QueryClient());
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        const groupBeforeRead = await getCurrentUndoGroup(db);
        const listed = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        expect(listed).toMatchObject({
            ok: true,
            at: { beat: 17, page_id: `pg_${page2}`, count: 8 },
        });
        // Read-only: opened no undo step
        expect(await getCurrentUndoGroup(db)).toBe(groupBeforeRead);

        const shapes = listed.shapes as Array<{
            id: string;
            kind: string;
            members: string[];
            spots: number;
            placed_at_beat: number;
            params: Record<string, unknown>;
        }>;
        expect(shapes).toHaveLength(5);
        for (const s of shapes) {
            expect(s.id).toMatch(/^sh_\d+$/);
            expect(s.placed_at_beat).toBe(17);
            for (const m of s.members) expect(m).toMatch(/^m_\d+$/);
        }

        const byKind = new Map(shapes.map((s) => [s.kind, s]));
        expect(byKind.get("circle")!.params).toMatchObject({
            center: { x_steps: -20, y_steps: 25 },
            radius_steps: 4,
            rotation_degrees: 0,
            mode: "outline",
        });
        expect(byKind.get("box")!.params).toMatchObject({
            center: { x_steps: 0, y_steps: 30 },
            columns: 3,
            rows: 2,
            spacing_steps: 2,
            depth_steps: 3,
            mode: "files",
        });
        expect(byKind.get("line")!.params).toMatchObject({
            start: { x_steps: 10, y_steps: 20 },
            end: { x_steps: 19, y_steps: 20 },
            spacing_steps: 3,
            spacing_mode: "fit",
            closed: false,
        });
        expect(byKind.get("arc")!.params).toMatchObject({
            start: { x_steps: 24, y_steps: 20 },
            end: { x_steps: 36, y_steps: 20 },
            sweep_degrees: 120,
            ends: "open",
            stretch: 1,
        });
        expect(byKind.get("group")!.members.sort()).toEqual([
            "m_19",
            "m_20",
            "m_21",
        ]);

        // Works by beat, by page + count, and by context token
        const byBeat = await callAgent("list_shapes", { beat: 17 }, false);
        expect((byBeat.shapes as unknown[]).length).toBe(5);

        const byCount = await callAgent(
            "list_shapes",
            { page: `pg_${page2}`, count: 8 },
            false,
        );
        expect((byCount.shapes as unknown[]).length).toBe(5);

        useTimelineSelectionStore.getState().selectRange(9, 17);
        const token = issueContextToken(currentContextSnapshot());
        const byContext = await callAgent(
            "list_shapes",
            { context: token },
            false,
        );
        expect((byContext.shapes as unknown[]).length).toBe(5);

        // Clear page 3's positions so page 2's shapes carry onto page 3
        await callAgent("clear_positions", {
            performers: Array.from({ length: 21 }, (_, i) => `m_${i + 1}`),
            page: `pg_${page3}`,
        });
        await timelineResolverSettled();
        const onPage3 = await callAgent(
            "list_shapes",
            { page: `pg_${page3}` },
            false,
        );
        expect((onPage3.shapes as unknown[]).length).toBe(5);

        // Refusals: missing selector, multiple selectors, count without page, bad count, bare id
        expect(await callAgent("list_shapes", {}, false)).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "page",
        });
        expect(
            await callAgent(
                "list_shapes",
                { page: `pg_${page2}`, beat: 17 },
                false,
            ),
        ).toMatchObject({ ok: false, code: "invalid_params", param: "beat" });
        expect(
            await callAgent("list_shapes", { beat: 17, count: 1 }, false),
        ).toMatchObject({ ok: false, code: "invalid_params", param: "count" });
        expect(
            await callAgent(
                "list_shapes",
                { page: `pg_${page2}`, count: 99 },
                false,
            ),
        ).toMatchObject({ ok: false, code: "invalid_params", param: "count" });
        expect(
            await callAgent("list_shapes", { page: 2 }, false),
        ).toMatchObject({ ok: false, code: "invalid_params", param: "page" });
        expect(
            await callAgent("list_shapes", { page: "pg_9999" }, false),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "page",
            ids: ["pg_9999"],
        });
    });

    it("edit_shape matches the person's commitBox for box columns, arc sweep/ends, and line Rows menu", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const field = await registerField(db, 17);
        const everyone = useTimelineResolverStore
            .getState()
            .resolver!.marcherIds();
        const env = exactToolEnv(field);

        // 1. Box columns parity
        const placedBox = await callAgent("place_shape", {
            performers: IDS.map((id) => `m_${id}`),
            when: { page: `pg_${page2}` },
            shape: {
                kind: "box",
                center: { x_steps: 0, y_steps: 30 },
                columns: 3,
            },
        });
        const boxId = (placedBox.changed as { shapes: string[] }).shapes[0]!;
        await timelineResolverSettled();
        invalidatePlacedBoxes();
        await placedBoxesRead();

        const [liveBox] = await readPlacedShapesAt(
            db,
            17,
            useTimelineResolverStore.getState().resolver!,
        );
        useTimelineSelectionStore.getState().selectRange(9, 17);
        const sizeParam = boxTool.params.find((p) => p.key === "size")!;
        const personBoxParams = carryPivot(
            liveBox!.params,
            sizeParam.type!(
                liveBox!.params as never,
                liveBox!.spots,
                "2",
                env,
            )!,
        );
        await commitBox(liveBox!, personBoxParams, new QueryClient());
        await timelineResolverSettled();
        const personBoxSpots = spotsAt(everyone, 17);
        const personBoxRecipe = comparable(await readAllShapeRecipes(db));

        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        const group = await getCurrentUndoGroup(db);
        const agentBox = await callAgent("edit_shape", {
            shape: boxId,
            when: { page: `pg_${page2}` },
            columns: 2,
        });
        expect(agentBox).toMatchObject({
            ok: true,
            changed: { shapes: [boxId] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        await timelineResolverSettled();
        spotsAt(everyone, 17).forEach(([x, y], i) => {
            expect(x).toBeCloseTo(personBoxSpots[i]![0], 6);
            expect(y).toBeCloseTo(personBoxSpots[i]![1], 6);
        });
        expect(comparable(await readAllShapeRecipes(db))).toEqual(
            personBoxRecipe,
        );

        // Undo restores the 3-column box in one step
        await performUndo(db);
        await timelineResolverSettled();

        // 2. Arc sweep + ends parity
        const placedArc = await callAgent("place_shape", {
            performers: ["m_7", "m_8", "m_9", "m_10", "m_11", "m_12"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "arc",
                start: { x_steps: -8, y_steps: 20 },
                end: { x_steps: 8, y_steps: 20 },
                sweep_degrees: 90,
            },
        });
        const arcId = (placedArc.changed as { shapes: string[] }).shapes[0]!;
        await timelineResolverSettled();
        invalidatePlacedBoxes();
        await placedBoxesRead();

        const liveArc = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((s) => `sh_${s.recipe.id}` === arcId)!;
        useTimelineSelectionStore.getState().selectRange(9, 17);
        const bendParam = arcTool.params.find((p) => p.key === "bend")!;
        const endsChoice = arcTool.choices!.find((c) => c.key === "ends")!;
        let personArcParams = carryPivot(
            liveArc.params,
            bendParam.set!(liveArc.params as never, liveArc.spots, 150, env)!,
        );
        personArcParams = carryPivot(
            personArcParams,
            endsChoice.pick(
                personArcParams as never,
                liveArc.spots,
                "chord",
                env,
            ),
        );
        await commitBox(liveArc, personArcParams, new QueryClient());
        await timelineResolverSettled();
        const personArcSpots = spotsAt(everyone, 17);
        const personArcRecipe = comparable(await readAllShapeRecipes(db));

        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        const agentArc = await callAgent("edit_shape", {
            shape: arcId,
            when: { page: `pg_${page2}` },
            sweep_degrees: 150,
            ends: "chord",
        });
        expect(agentArc).toMatchObject({ ok: true });
        await timelineResolverSettled();
        spotsAt(everyone, 17).forEach(([x, y], i) => {
            expect(x).toBeCloseTo(personArcSpots[i]![0], 6);
            expect(y).toBeCloseTo(personArcSpots[i]![1], 6);
        });
        expect(comparable(await readAllShapeRecipes(db))).toEqual(
            personArcRecipe,
        );

        // 3. Line Rows menu parity (rows = 2, apart = 3, slant = 1, direction = back)
        const placedLine = await callAgent("place_shape", {
            performers: ["m_13", "m_14", "m_15", "m_16", "m_17", "m_18"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: 10, y_steps: 25 },
                end: { x_steps: 20, y_steps: 25 },
            },
        });
        const lineId = (placedLine.changed as { shapes: string[] }).shapes[0]!;
        await timelineResolverSettled();
        invalidatePlacedBoxes();
        await placedBoxesRead();

        const liveLine = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((s) => `sh_${s.recipe.id}` === lineId)!;
        useTimelineSelectionStore.getState().selectRange(9, 17);
        let personLine = LINE_ROWS.add(
            liveLine.params as LineParams,
            liveLine.spots,
            "far",
            env,
        )!;
        personLine = LINE_ROWS.apart.set!(personLine, liveLine.spots, 3, env)!;
        personLine = LINE_ROWS.slant.set!(personLine, liveLine.spots, 1, env)!;
        personLine = carryPivot(
            liveLine.params,
            LINE_ROWS.go.pick(personLine, liveLine.spots, "back", env),
        ) as LineParams;
        await commitBox(liveLine, personLine, new QueryClient());
        await timelineResolverSettled();
        const personLineSpots = spotsAt(everyone, 17);
        const personLineRecipe = comparable(await readAllShapeRecipes(db));

        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        const agentLine = await callAgent("edit_shape", {
            shape: lineId,
            when: { page: `pg_${page2}` },
            rows: 2,
            row_spacing_steps: 3,
            row_slant_steps: 1,
            row_direction: "back",
        });
        expect(agentLine).toMatchObject({ ok: true });
        await timelineResolverSettled();
        spotsAt(everyone, 17).forEach(([x, y], i) => {
            expect(x).toBeCloseTo(personLineSpots[i]![0], 6);
            expect(y).toBeCloseTo(personLineSpots[i]![1], 6);
        });
        expect(comparable(await readAllShapeRecipes(db))).toEqual(
            personLineRecipe,
        );

        // Verify list_shapes reports the rows accurately, and row_counts + rows: 1 clear works
        const listed = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        const foundLine = (
            listed.shapes as Array<{
                id: string;
                params: Record<string, unknown>;
            }>
        ).find((s) => s.id === lineId)!;
        expect(foundLine.params.rows).toEqual({
            count: 2,
            per_row: [3, 3],
            apart_steps: 3,
            slant_steps: 1,
            direction: "back",
        });

        // Verify row_counts parity against the person's LINE_ROWS.count editor param
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const liveLineRows = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((s) => `sh_${s.recipe.id}` === lineId)!;
        useTimelineSelectionStore.getState().selectRange(9, 17);
        const personRowCounts = carryPivot(
            liveLineRows.params,
            LINE_ROWS.count(0).set!(
                liveLineRows.params as LineParams,
                liveLineRows.spots,
                4,
                env,
            )!,
        );
        await commitBox(liveLineRows, personRowCounts, new QueryClient());
        await timelineResolverSettled();
        const personRowCountSpots = spotsAt(everyone, 17);
        const personRowCountRecipe = comparable(await readAllShapeRecipes(db));
        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                row_counts: [4, 2],
            }),
        ).toMatchObject({ ok: true });
        await timelineResolverSettled();
        spotsAt(everyone, 17).forEach(([x, y], i) => {
            expect(x).toBeCloseTo(personRowCountSpots[i]![0], 6);
            expect(y).toBeCloseTo(personRowCountSpots[i]![1], 6);
        });
        expect(comparable(await readAllShapeRecipes(db))).toEqual(
            personRowCountRecipe,
        );
        const afterCounts = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        expect(
            (
                afterCounts.shapes as Array<{
                    id: string;
                    params: Record<string, unknown>;
                }>
            ).find((s) => s.id === lineId)!.params.rows,
        ).toMatchObject({ count: 2, per_row: [4, 2] });

        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                rows: 1,
            }),
        ).toMatchObject({ ok: true });
        const afterClear = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        expect(
            (
                afterClear.shapes as Array<{
                    id: string;
                    params: Record<string, unknown>;
                }>
            ).find((s) => s.id === lineId)!.params.rows,
        ).toBeUndefined();
    });

    it("edit_shape handles recipe-only edits in one step, carried-onto page copies, no-ops, dry runs and refusals", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const page3 = await page3Of(db);

        const placed = await callAgent("place_shape", {
            performers: IDS.map((id) => `m_${id}`),
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: -10, y_steps: 20 },
                end: { x_steps: 10, y_steps: 20 },
            },
        });
        const lineId = (placed.changed as { shapes: string[] }).shapes[0]!;
        await timelineResolverSettled();
        const beforeSpots = spotsAt(IDS, 17);

        // Recipe-only edit (spacing_mode fit -> keep): nobody moves, ONE transaction, NO TwoStepsError!
        const groupBefore = await getCurrentUndoGroup(db);
        const recipeOnly = await callAgent("edit_shape", {
            shape: lineId,
            when: { page: `pg_${page2}` },
            spacing_mode: "keep",
        });
        expect(recipeOnly).toMatchObject({
            ok: true,
            changed: { marchers: [], shapes: [lineId] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(groupBefore + 1);
        await timelineResolverSettled();
        expect(spotsAt(IDS, 17)).toEqual(beforeSpots);

        // No-op edit (setting keep again): 0 undo steps, dryRun agrees
        const afterRecipe = await getCurrentUndoGroup(db);
        const noop = await callAgent("edit_shape", {
            shape: lineId,
            when: { page: `pg_${page2}` },
            spacing_mode: "keep",
        });
        expect(noop).toMatchObject({
            ok: true,
            summary:
                "That shape already has those settings here, so nothing changed.",
            changed: { marchers: [], shapes: [] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(afterRecipe);

        const dryEdit = await runCommand(
            editShapeCommand,
            {
                shape: Number(lineId.replace("sh_", "")),
                when: { page: page2 },
                rotation_degrees: 45,
            },
            { surface: "agent", db, dryRun: true },
        );
        expect(dryEdit.committed).toBe(false);
        expect(dryEdit.result).toMatchObject({
            ok: true,
            dryRun: true,
        });
        expect(await getCurrentUndoGroup(db)).toBe(afterRecipe);

        // Clear page 3 so page 2's line carries onto page 3; editing on page 3 gives page 3 its
        // own copy while page 2 keeps its original shape
        await callAgent("clear_positions", {
            performers: IDS.map((id) => `m_${id}`),
            page: `pg_${page3}`,
        });
        await timelineResolverSettled();
        // Carried-page dry run omits `shapes` because the new copy's id isn't assigned yet
        const carriedDry = await runCommand(
            editShapeCommand,
            {
                shape: Number(lineId.replace("sh_", "")),
                when: { page: page3 },
                center: { x_steps: 0, y_steps: 35 },
            },
            { surface: "agent", db, dryRun: true },
        );
        expect(carriedDry.committed).toBe(false);
        expect(carriedDry.result).toMatchObject({
            ok: true,
            dryRun: true,
            changed: { marchers: IDS },
        });
        expect(
            "shapes" in
                (carriedDry.result as { changed: Record<string, unknown> })
                    .changed,
        ).toBe(false);

        const page2SpotsBefore = spotsAt(IDS, 17);
        const onPage3 = await callAgent("edit_shape", {
            shape: lineId,
            when: { page: `pg_${page3}` },
            center: { x_steps: 0, y_steps: 35 },
        });
        expect(onPage3).toMatchObject({ ok: true });
        const page3ShapeId = (onPage3.changed as { shapes: string[] })
            .shapes[0]!;
        expect(page3ShapeId).not.toBe(lineId);
        await timelineResolverSettled();
        expect(spotsAt(IDS, 17)).toEqual(page2SpotsBefore);
        const page2Listed = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        expect((page2Listed.shapes as Array<{ id: string }>)[0]!.id).toBe(
            lineId,
        );
        const page3Listed = await callAgent(
            "list_shapes",
            { page: `pg_${page3}` },
            false,
        );
        expect((page3Listed.shapes as Array<{ id: string }>)[0]!.id).toBe(
            page3ShapeId,
        );

        // Refusals: unknown shape, wrong-kind param, playing, preview, isolated, stale revision
        expect(
            await callAgent("edit_shape", {
                shape: "sh_9999",
                when: { page: `pg_${page2}` },
                rotation_degrees: 30,
            }),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "shape",
            ids: ["sh_9999"],
        });
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                columns: 3,
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "columns",
        });
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                rows: 2,
                row_direction: "follow",
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "row_direction",
        });

        useIsPlayingStore.setState({ isPlaying: true });
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                rotation_degrees: 15,
            }),
        ).toMatchObject({ ok: false, code: "playing" });
        useIsPlayingStore.setState({ isPlaying: false });

        usePreviewModeStore.setState({ isPreview: true });
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                rotation_degrees: 15,
            }),
        ).toMatchObject({ ok: false, code: "read_only_view" });
        usePreviewModeStore.setState({ isPreview: false });

        useTimelineSelectionStore.setState({
            isolation: {
                timelineId: 1,
                start: 9,
                end: 17,
                restore: { startBeat: 0, playheadBeat: 0 },
            },
        });
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                rotation_degrees: 15,
            }),
        ).toMatchObject({ ok: false, code: "edit_refused", param: "when" });
        useTimelineSelectionStore.getState().reset();

        const stale = await editShapeCommand.run(
            {
                shape: Number(lineId.replace("sh_", "")),
                when: { page: page2 },
                rotation_degrees: 30,
            },
            {
                db,
                surface: "agent",
                dryRun: false,
                committed: () => false,
                revisionAtStart: showRevision() - 1,
            },
        );
        expect(stale).toMatchObject({ ok: false, code: "stale_revision" });
    });

    it("edit_shape edits circle radius/mode and reports warnings with m_ ids", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const field = await fieldProperties();

        const placed = await callAgent("place_shape", {
            performers: IDS.map((id) => `m_${id}`),
            when: { page: `pg_${page2}` },
            shape: {
                kind: "circle",
                center: { x_steps: 0, y_steps: 30 },
                radius_steps: 4,
            },
        });
        const circleId = (placed.changed as { shapes: string[] }).shapes[0]!;

        const resized = await callAgent("edit_shape", {
            shape: circleId,
            when: { page: `pg_${page2}` },
            radius_steps: 8,
            mode: "spread",
        });
        expect(resized).toMatchObject({ ok: true });
        const listed = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        expect(
            (listed.shapes as Array<{ params: Record<string, unknown> }>)[0]!
                .params,
        ).toMatchObject({ radius_steps: 8, mode: "spread" });

        // Moving circle off field emits off_field + big_steps warnings carrying m_ ids
        const offX =
            (field.width - field.centerFrontPoint.xPixels) /
                field.pixelsPerStep +
            20;
        const off = await callAgent("edit_shape", {
            shape: circleId,
            when: { page: `pg_${page2}` },
            center: { x_steps: offX, y_steps: 30 },
        });
        expect(off).toMatchObject({ ok: true });
        const warnings = off.warnings as Array<{ code: string; ids: string[] }>;
        expect(warnings.map((w) => w.code)).toContain("off_field");
        for (const w of warnings) {
            expect(w.ids.length).toBeGreaterThan(0);
            for (const id of w.ids) expect(id).toMatch(/^m_\d+$/);
        }
    });

    it("ungroup_shape matches the person's ungroupShape on own page and on a carried-onto page", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const page3 = await page3Of(db);
        await registerField(db, 17);

        const placed = await callAgent("place_shape", {
            performers: IDS.map((id) => `m_${id}`),
            when: { page: `pg_${page2}` },
            shape: {
                kind: "circle",
                center: { x_steps: 0, y_steps: 30 },
                radius_steps: 5,
            },
        });
        const shapeId = (placed.changed as { shapes: string[] }).shapes[0]!;
        await timelineResolverSettled();
        const spotsBefore = spotsAt(IDS, 17);

        // Parity on own page (page 2)
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const [live] = await readPlacedShapesAt(
            db,
            17,
            useTimelineResolverStore.getState().resolver!,
        );
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await ungroupShape(live!, new QueryClient());
        await timelineResolverSettled();
        const personRecipesOwn = comparable(await readAllShapeRecipes(db));
        expect(spotsAt(IDS, 17)).toEqual(spotsBefore);

        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        // Dry run writes nothing
        const groupBefore = await getCurrentUndoGroup(db);
        const dry = await runCommand(
            ungroupShapeCommand,
            {
                shape: Number(shapeId.replace("sh_", "")),
                when: { page: page2 },
            },
            { surface: "agent", db, dryRun: true },
        );
        expect(dry.committed).toBe(false);
        expect(dry.result).toMatchObject({
            ok: true,
            dryRun: true,
            changed: { removed_shapes: [Number(shapeId.replace("sh_", ""))] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(groupBefore);

        // Agent ungroup on own page
        const ungrouped = await callAgent("ungroup_shape", {
            shape: shapeId,
            when: { page: `pg_${page2}` },
        });
        expect(ungrouped).toMatchObject({
            ok: true,
            changed: { removed_shapes: [shapeId] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(groupBefore + 1);
        await timelineResolverSettled();
        expect(spotsAt(IDS, 17)).toEqual(spotsBefore);
        expect(comparable(await readAllShapeRecipes(db))).toEqual(
            personRecipesOwn,
        );
        const afterOwn = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        expect(afterOwn.shapes).toEqual([]);

        // Calling again refuses with not_found
        expect(
            await callAgent("ungroup_shape", {
                shape: shapeId,
                when: { page: `pg_${page2}` },
            }),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "shape",
            ids: [shapeId],
        });

        // Undo brings the shape back
        await performUndo(db);
        await timelineResolverSettled();
        const restored = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        expect((restored.shapes as unknown[]).length).toBe(1);

        // Clear page 3 so page 2's circle carries onto page 3, then check parity with person's
        // ungroupShape on page 3: page 2 keeps the shape, page 3 drops it, nobody moves
        await callAgent("clear_positions", {
            performers: IDS.map((id) => `m_${id}`),
            page: `pg_${page3}`,
        });
        await timelineResolverSettled();
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const [liveOn3] = await readPlacedShapesAt(
            db,
            25,
            useTimelineResolverStore.getState().resolver!,
        );
        expect(liveOn3).toBeDefined();
        useTimelineSelectionStore.getState().selectRange(17, 25);
        await ungroupShape(liveOn3!, new QueryClient());
        await timelineResolverSettled();
        const personRecipesCarried = comparable(await readAllShapeRecipes(db));

        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        // Carried-page dry run reports ended_shapes (not removed_shapes) and "from this page on"
        const dryCarried = await runCommand(
            ungroupShapeCommand,
            {
                shape: Number(shapeId.replace("sh_", "")),
                when: { page: page3 },
            },
            { surface: "agent", db, dryRun: true },
        );
        expect(dryCarried.committed).toBe(false);
        expect(dryCarried.result).toMatchObject({
            ok: true,
            dryRun: true,
            changed: { ended_shapes: [Number(shapeId.replace("sh_", ""))] },
        });
        expect((dryCarried.result as { summary: string }).summary).toContain(
            "from this page on",
        );
        expect(
            "removed_shapes" in
                (dryCarried.result as { changed: Record<string, unknown> })
                    .changed,
        ).toBe(false);

        const ungroupedOn3 = await callAgent("ungroup_shape", {
            shape: shapeId,
            when: { page: `pg_${page3}` },
        });
        expect(ungroupedOn3).toMatchObject({
            ok: true,
            changed: { ended_shapes: [shapeId] },
        });
        expect(ungroupedOn3.summary as string).toContain("from this page on");
        expect(
            "removed_shapes" in
                (ungroupedOn3.changed as Record<string, unknown>),
        ).toBe(false);
        await timelineResolverSettled();
        expect(spotsAt(IDS, 25)).toEqual(spotsBefore);
        expect(comparable(await readAllShapeRecipes(db))).toEqual(
            personRecipesCarried,
        );
        expect(
            (
                (await callAgent("list_shapes", { page: `pg_${page2}` }, false))
                    .shapes as unknown[]
            ).length,
        ).toBe(1);
        expect(
            (await callAgent("list_shapes", { page: `pg_${page3}` }, false))
                .shapes,
        ).toEqual([]);

        // Basic lock refusal on carried-onto page preserves m_ ids under param: "shape"
        await performUndo(db);
        await timelineResolverSettled();
        useEditorModeStore.setState({ mode: "basic" });
        useBasicLocksStore.setState({
            boxes: [{ start: 17, end: 25 } as PageBox],
            locked: new Map([[0, new Map([[1, "shape" as never]])]]),
        });
        expect(
            await callAgent("ungroup_shape", {
                shape: shapeId,
                when: { page: `pg_${page3}` },
            }),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "shape",
            ids: ["m_1"],
        });
    });

    it("edit_shape covers multi-point/closed line, arc radius/stretch/negative sweep, group scaling/flip, and Basic partial locks", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        await registerField(db, 17);

        // Multi-point curved line + close + open
        const placedLine = await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4", "m_5", "m_6"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: -10, y_steps: 20 },
                end: { x_steps: 10, y_steps: 20 },
            },
        });
        const lineId = (placedLine.changed as { shapes: string[] }).shapes[0]!;
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                points: [
                    { x_steps: -10, y_steps: 20 },
                    { x_steps: 0, y_steps: 30, smooth: true },
                    { x_steps: 10, y_steps: 20 },
                ],
                closed: true,
            }),
        ).toMatchObject({ ok: true });
        const lineListed = (
            (await callAgent("list_shapes", { page: `pg_${page2}` }, false))
                .shapes as Array<{
                id: string;
                params: Record<string, unknown>;
            }>
        ).find((s) => s.id === lineId)!;
        expect(lineListed.params.closed).toBe(true);
        expect((lineListed.params.points as unknown[]).length).toBe(3);

        // Arc radius, stretch, negative sweep, and circle ends
        const placedArc = await callAgent("place_shape", {
            performers: ["m_7", "m_8", "m_9", "m_10", "m_11", "m_12"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "arc",
                start: { x_steps: -8, y_steps: 30 },
                end: { x_steps: 8, y_steps: 30 },
                sweep_degrees: 90,
            },
        });
        const arcId = (placedArc.changed as { shapes: string[] }).shapes[0]!;
        expect(
            await callAgent("edit_shape", {
                shape: arcId,
                when: { page: `pg_${page2}` },
                sweep_degrees: -120,
                stretch: 1.5,
                ends: "circle",
            }),
        ).toMatchObject({ ok: true });
        expect(
            await callAgent("edit_shape", {
                shape: arcId,
                when: { page: `pg_${page2}` },
                radius_steps: 12,
            }),
        ).toMatchObject({ ok: true });
        const arcListed = (
            (await callAgent("list_shapes", { page: `pg_${page2}` }, false))
                .shapes as Array<{
                id: string;
                params: Record<string, unknown>;
            }>
        ).find((s) => s.id === arcId)!;
        expect(arcListed.params).toMatchObject({
            sweep_degrees: -120,
            stretch: 1.5,
            radius_steps: 12,
            ends: "circle",
        });

        // Group scaling, flip and rotation
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await groupMarchers([13, 14, 15], new QueryClient());
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();
        const groupShape = (
            (await callAgent("list_shapes", { page: `pg_${page2}` }, false))
                .shapes as Array<{
                id: string;
                kind: string;
                params: Record<string, unknown>;
            }>
        ).find((s) => s.kind === "group")!;
        expect(
            await callAgent("edit_shape", {
                shape: groupShape.id,
                when: { page: `pg_${page2}` },
                spacing_steps: 3,
                rotation_degrees: 45,
                flip: "horizontal",
            }),
        ).toMatchObject({ ok: true });
        const groupAfter = (
            (await callAgent("list_shapes", { page: `pg_${page2}` }, false))
                .shapes as Array<{
                id: string;
                params: Record<string, unknown>;
            }>
        ).find((s) => s.id === groupShape.id)!;
        expect(groupAfter.params).toMatchObject({
            spacing_steps: 3,
            rotation_degrees: 45,
        });

        // Basic partial lock emits expert_moves_here warning with m_ ids
        useEditorModeStore.setState({ mode: "basic" });
        useBasicLocksStore.setState({
            boxes: [{ start: 9, end: 17 } as PageBox],
            locked: new Map([[0, new Map([[7, "shape" as never]])]]),
        });
        const partial = await callAgent("edit_shape", {
            shape: arcId,
            when: { page: `pg_${page2}` },
            rotation_degrees: 30,
        });
        expect(partial).toMatchObject({ ok: true });
        expect(
            (partial.warnings as Array<{ code: string; ids: string[] }>)[0],
        ).toMatchObject({
            code: "expert_moves_here",
            ids: ["m_7"],
        });

        // list_shapes at Home and with changed context
        const home = pageFlags((await readShowTiming(db)).pages).find(
            (f) => !f.range,
        )!.page.id;
        expect(
            await callAgent("list_shapes", { page: `pg_${home}` }, false),
        ).toMatchObject({
            ok: true,
            at: { beat: 0, page_id: `pg_${home}`, count: 0 },
            shapes: [],
        });

        useTimelineSelectionStore.getState().selectRange(9, 17);
        const token = issueContextToken(currentContextSnapshot());
        useTimelineSelectionStore.getState().selectHome();
        expect(
            await callAgent("list_shapes", { context: token }, false),
        ).toMatchObject({
            ok: false,
            code: "context_changed",
            param: "context",
        });
    });

    it("arc center agrees across place_shape, list_shapes and edit_shape, and round-tripping list_shapes into edit_shape moves nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const field = await registerField(db, 17);
        const everyone = useTimelineResolverStore
            .getState()
            .resolver!.marcherIds();
        const env = exactToolEnv(field);

        // Place all 5 kinds, including a 90° arc and an irrational-center 120° arc
        await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "arc",
                start: { x_steps: -8, y_steps: 20 },
                end: { x_steps: 8, y_steps: 20 },
                sweep_degrees: 90,
            },
        });
        await callAgent("place_shape", {
            performers: ["m_5", "m_6", "m_7", "m_8"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "arc",
                start: { x_steps: -28, y_steps: 20 },
                end: { x_steps: -12, y_steps: 20 },
                sweep_degrees: 120,
            },
        });
        await callAgent("place_shape", {
            performers: ["m_9", "m_10", "m_11", "m_12", "m_13", "m_14"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "box",
                center: { x_steps: 20, y_steps: 30 },
                columns: 3,
                rotation_degrees: 30,
            },
        });
        await callAgent("place_shape", {
            performers: ["m_15", "m_16", "m_17", "m_18"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "circle",
                center: { x_steps: -20, y_steps: 40 },
                radius_steps: 4,
                rotation_degrees: 45,
            },
        });
        await callAgent("place_shape", {
            performers: ["m_19", "m_20", "m_21", "m_22"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: 10, y_steps: 40 },
                end: { x_steps: 22, y_steps: 44 },
            },
        });
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await groupMarchers([23, 24, 25], new QueryClient());
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        const listed = await callAgent(
            "list_shapes",
            { page: `pg_${page2}` },
            false,
        );
        const shapes = listed.shapes as Array<{
            id: string;
            kind: string;
            params: Record<string, unknown>;
        }>;
        expect(shapes).toHaveLength(6);

        const groupBefore = await getCurrentUndoGroup(db);
        const spotsBefore = spotsAt(everyone, 17);

        // Pass every shape's listed params back unchanged: expect unchanged and 0 undo steps
        for (const s of shapes) {
            const p = s.params;
            let echo: Record<string, unknown>;
            if (s.kind === "arc") {
                echo = {
                    center: p.center,
                    sweep_degrees: p.sweep_degrees,
                    ends: p.ends,
                    radius_steps: p.radius_steps,
                    width_steps: p.width_steps,
                    depth_steps: p.depth_steps,
                    stretch: p.stretch,
                    spacing_steps: p.spacing_steps,
                    spacing_mode: p.spacing_mode,
                    rotation_degrees: p.rotation_degrees,
                };
            } else if (s.kind === "box") {
                echo = {
                    center: p.center,
                    columns: p.columns,
                    rows: p.rows,
                    spacing_steps: p.spacing_steps,
                    depth_steps: p.depth_steps,
                    rotation_degrees: p.rotation_degrees,
                    mode: p.mode,
                };
            } else if (s.kind === "circle") {
                echo = {
                    center: p.center,
                    radius_steps: p.radius_steps,
                    rotation_degrees: p.rotation_degrees,
                    mode: p.mode,
                };
            } else if (s.kind === "line") {
                echo = {
                    start: p.start,
                    end: p.end,
                    spacing_steps: p.spacing_steps,
                    spacing_mode: p.spacing_mode,
                    closed: p.closed,
                    rotation_degrees: p.rotation_degrees,
                };
            } else {
                echo = {
                    center: p.center,
                    spacing_steps: p.spacing_steps,
                    rotation_degrees: p.rotation_degrees,
                };
            }
            const res = await callAgent("edit_shape", {
                shape: s.id,
                when: { page: `pg_${page2}` },
                ...echo,
            });
            expect(res).toMatchObject({
                ok: true,
                summary:
                    "That shape already has those settings here, so nothing changed.",
                changed: { marchers: [], shapes: [] },
            });
        }
        expect(await getCurrentUndoGroup(db)).toBe(groupBefore);
        expect(spotsAt(everyone, 17)).toEqual(spotsBefore);

        // Moving the 90° arc by an offset from its listed center moves it by that exact offset
        // and matches the person's move gesture
        const arc90 = shapes.find(
            (s) => s.kind === "arc" && s.params.sweep_degrees === 90,
        )!;
        const origCenter = arc90.params.center as {
            x_steps: number;
            y_steps: number;
        };
        const movedCenter = {
            x_steps: origCenter.x_steps + 4,
            y_steps: origCenter.y_steps + 3,
        };
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const liveArc = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((b) => `sh_${b.recipe.id}` === arc90.id)!;
        const grab = { x: 100, y: 100 };
        const movedByPerson = dragShape(
            arcTool,
            liveArc.spots,
            { type: "move", base: liveArc.params, grab },
            {
                x: grab.x + 4 * field.pixelsPerStep,
                y: grab.y - 3 * field.pixelsPerStep,
            },
            env,
        );
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await commitBox(liveArc, movedByPerson, new QueryClient());
        await timelineResolverSettled();
        const personSpots = spotsAt(everyone, 17);
        const personRecipe = comparable(await readAllShapeRecipes(db));
        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        expect(
            await callAgent("edit_shape", {
                shape: arc90.id,
                when: { page: `pg_${page2}` },
                center: movedCenter,
            }),
        ).toMatchObject({ ok: true });
        await timelineResolverSettled();
        spotsAt(everyone, 17).forEach(([x, y], i) => {
            expect(x).toBeCloseTo(personSpots[i]![0], 6);
            expect(y).toBeCloseTo(personSpots[i]![1], 6);
        });
        expect(comparable(await readAllShapeRecipes(db))).toEqual(personRecipe);
        const afterMove = (
            (await callAgent("list_shapes", { page: `pg_${page2}` }, false))
                .shapes as Array<{
                id: string;
                params: Record<string, unknown>;
            }>
        ).find((s) => s.id === arc90.id)!;
        expect(afterMove.params.center).toEqual(movedCenter);
    });

    it("line and arc end edits match the person's handle drags for fit, keep, narrow and wide arcs, and keep line points", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const field = await registerField(db, 17);
        const everyone = useTimelineResolverStore
            .getState()
            .resolver!.marcherIds();
        const env = exactToolEnv(field);

        const assertHandleParity = async (
            shapeId: string,
            key: string,
            toStep: { x_steps: number; y_steps: number },
            agentEdit: Record<string, unknown>,
        ) => {
            invalidatePlacedBoxes();
            await placedBoxesRead();
            const live = (
                await readPlacedShapesAt(
                    db,
                    17,
                    useTimelineResolverStore.getState().resolver!,
                )
            ).find((b) => `sh_${b.recipe.id}` === shapeId)!;
            const toPx = toFieldPoint(field, toStep);
            const personNext = dragShape(
                live.kind,
                live.spots,
                { type: "handle", key, base: live.params },
                toPx,
                env,
            );
            useTimelineSelectionStore.getState().selectRange(9, 17);
            await commitBox(live, personNext, new QueryClient());
            await timelineResolverSettled();
            const personSpots = spotsAt(everyone, 17);
            const personRecipe = comparable(await readAllShapeRecipes(db));
            await performUndo(db);
            await timelineResolverSettled();
            useTimelineSelectionStore.getState().reset();

            const res = await callAgent("edit_shape", {
                shape: shapeId,
                when: { page: `pg_${page2}` },
                ...agentEdit,
            });
            expect(res).toMatchObject({ ok: true });
            await timelineResolverSettled();
            spotsAt(everyone, 17).forEach(([x, y], i) => {
                expect(x).toBeCloseTo(personSpots[i]![0], 6);
                expect(y).toBeCloseTo(personSpots[i]![1], 6);
            });
            expect(comparable(await readAllShapeRecipes(db))).toEqual(
                personRecipe,
            );
            return (
                await readPlacedShapesAt(
                    db,
                    17,
                    useTimelineResolverStore.getState().resolver!,
                )
            ).find((b) => `sh_${b.recipe.id}` === shapeId)!;
        };

        // 1. Line fit end drag
        const placedLine = await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4", "m_5"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: -10, y_steps: 20 },
                end: { x_steps: 6, y_steps: 20 },
            },
        });
        const lineId = (placedLine.changed as { shapes: string[] }).shapes[0]!;
        await assertHandleParity(
            lineId,
            "p1",
            { x_steps: 10, y_steps: 26 },
            { end: { x_steps: 10, y_steps: 26 } },
        );

        // 2. Line keep end drag: swings around start, keeps locked length/interval
        await callAgent("edit_shape", {
            shape: lineId,
            when: { page: `pg_${page2}` },
            spacing_mode: "keep",
        });
        const keepLineBefore = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((b) => `sh_${b.recipe.id}` === lineId)!;
        const keepLenBefore = Math.hypot(
            (keepLineBefore.params as LineParams).points[1]!.x -
                (keepLineBefore.params as LineParams).points[0]!.x,
            (keepLineBefore.params as LineParams).points[1]!.y -
                (keepLineBefore.params as LineParams).points[0]!.y,
        );
        const keepLineAfter = await assertHandleParity(
            lineId,
            "p1",
            { x_steps: 30, y_steps: 35 },
            { end: { x_steps: 30, y_steps: 35 } },
        );
        const keepLenAfter = Math.hypot(
            (keepLineAfter.params as LineParams).points[1]!.x -
                (keepLineAfter.params as LineParams).points[0]!.x,
            (keepLineAfter.params as LineParams).points[1]!.y -
                (keepLineAfter.params as LineParams).points[0]!.y,
        );
        expect(keepLenAfter).toBeCloseTo(keepLenBefore, 6);

        // 3. Replacing `points` on a keep line keeps its locked interval (via keptInterval)
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const newPtsSteps = [
            { x_steps: -10, y_steps: 20 },
            { x_steps: 0, y_steps: 28, smooth: true },
            { x_steps: 14, y_steps: 20 },
        ];
        const liveKeepLine = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((b) => `sh_${b.recipe.id}` === lineId)!;
        const lockedIntervalBefore = lineInterval(
            liveKeepLine.params as LineParams,
            liveKeepLine.spots,
        );
        const personPts = carryPivot(
            liveKeepLine.params,
            keptInterval(
                {
                    ...(liveKeepLine.params as LineParams),
                    points: newPtsSteps.map((q) => ({
                        ...toFieldPoint(field, q),
                        tension: q.smooth ? SMOOTH : 0,
                    })),
                },
                liveKeepLine.spots,
                env,
            ),
        );
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await commitBox(liveKeepLine, personPts, new QueryClient());
        await timelineResolverSettled();
        const personPtsSpots = spotsAt(everyone, 17);
        const personPtsRecipe = comparable(await readAllShapeRecipes(db));
        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                points: newPtsSteps,
            }),
        ).toMatchObject({ ok: true });
        await timelineResolverSettled();
        spotsAt(everyone, 17).forEach(([x, y], i) => {
            expect(x).toBeCloseTo(personPtsSpots[i]![0], 6);
            expect(y).toBeCloseTo(personPtsSpots[i]![1], 6);
        });
        expect(comparable(await readAllShapeRecipes(db))).toEqual(
            personPtsRecipe,
        );
        const keepPtsAfter = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((b) => `sh_${b.recipe.id}` === lineId)!;
        expect(
            lineInterval(keepPtsAfter.params as LineParams, keepPtsAfter.spots),
        ).toBeCloseTo(lockedIntervalBefore, 6);

        // 4. Narrow arc (90°), fit end drag
        const placedArc = await callAgent("place_shape", {
            performers: ["m_6", "m_7", "m_8", "m_9", "m_10"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "arc",
                start: { x_steps: -8, y_steps: 30 },
                end: { x_steps: 8, y_steps: 30 },
                sweep_degrees: 90,
            },
        });
        const arcId = (placedArc.changed as { shapes: string[] }).shapes[0]!;
        await assertHandleParity(
            arcId,
            END_KEYS[1],
            { x_steps: 12, y_steps: 34 },
            { end: { x_steps: 12, y_steps: 34 } },
        );

        // 5. Narrow arc with spacing_mode: "keep": start stays put via heldBy
        await callAgent("edit_shape", {
            shape: arcId,
            when: { page: `pg_${page2}` },
            spacing_mode: "keep",
        });
        const keepArcBefore = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((b) => `sh_${b.recipe.id}` === arcId)!;
        const startBefore = (keepArcBefore.params as LineParams).points[0]!;
        const keepArcAfter = await assertHandleParity(
            arcId,
            END_KEYS[1],
            { x_steps: 20, y_steps: 38 },
            { end: { x_steps: 20, y_steps: 38 } },
        );
        expect((keepArcAfter.params as LineParams).points[0]!.x).toBeCloseTo(
            startBefore.x,
            6,
        );
        expect((keepArcAfter.params as LineParams).points[0]!.y).toBeCloseTo(
            startBefore.y,
            6,
        );

        // 6. Wide arc (270°, past a half turn), fit end drag: slides round existing circle
        const placedWide = await callAgent("place_shape", {
            performers: ["m_11", "m_12", "m_13", "m_14", "m_15"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "arc",
                start: { x_steps: -8, y_steps: 45 },
                end: { x_steps: 8, y_steps: 45 },
                sweep_degrees: 270,
            },
        });
        const wideId = (placedWide.changed as { shapes: string[] }).shapes[0]!;
        const wideBefore = (
            await readPlacedShapesAt(
                db,
                17,
                useTimelineResolverStore.getState().resolver!,
            )
        ).find((b) => `sh_${b.recipe.id}` === wideId)!;
        const guideBefore = arcGuide(wideBefore.params as LineParams)!;
        const wideAfter = await assertHandleParity(
            wideId,
            END_KEYS[1],
            { x_steps: 14, y_steps: 52 },
            { end: { x_steps: 14, y_steps: 52 } },
        );
        const guideAfter = arcGuide(wideAfter.params as LineParams)!;
        expect(guideAfter.center.x).toBeCloseTo(guideBefore.center.x, 6);
        expect(guideAfter.center.y).toBeCloseTo(guideBefore.center.y, 6);
        expect(guideAfter.rx).toBeCloseTo(guideBefore.rx, 6);

        // 7. Wide arc with spacing_mode: "keep"
        await callAgent("edit_shape", {
            shape: wideId,
            when: { page: `pg_${page2}` },
            spacing_mode: "keep",
        });
        await assertHandleParity(
            wideId,
            END_KEYS[0],
            { x_steps: -14, y_steps: 50 },
            { start: { x_steps: -14, y_steps: 50 } },
        );

        // Refusal when only `start` is given too close to `end` names `param: "start"`
        const startTooClose = await callAgent("edit_shape", {
            shape: arcId,
            when: { page: `pg_${page2}` },
            spacing_mode: "fit",
            start: {
                x_steps:
                    ((keepArcAfter.params as LineParams).points[1]!.x -
                        field.centerFrontPoint.xPixels) /
                    field.pixelsPerStep,
                y_steps:
                    (field.centerFrontPoint.yPixels -
                        (keepArcAfter.params as LineParams).points[1]!.y) /
                    field.pixelsPerStep,
            },
        });
        expect(startTooClose).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "start",
        });
    });

    it("edit_shape matches the person's editor functions for center, rotation, flip, circle radius and group spacing", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const field = await registerField(db, 17);
        const everyone = useTimelineResolverStore
            .getState()
            .resolver!.marcherIds();
        const env = exactToolEnv(field);

        const assertEditorParity = async (
            shapeId: string,
            personBuild: (
                live: Awaited<ReturnType<typeof readPlacedShapesAt>>[number],
            ) => unknown,
            agentEdit: Record<string, unknown>,
        ) => {
            invalidatePlacedBoxes();
            await placedBoxesRead();
            const live = (
                await readPlacedShapesAt(
                    db,
                    17,
                    useTimelineResolverStore.getState().resolver!,
                )
            ).find((b) => `sh_${b.recipe.id}` === shapeId)!;
            const personNext = personBuild(live);
            useTimelineSelectionStore.getState().selectRange(9, 17);
            await commitBox(live, personNext, new QueryClient());
            await timelineResolverSettled();
            const personSpots = spotsAt(everyone, 17);
            const personRecipe = comparable(await readAllShapeRecipes(db));
            await performUndo(db);
            await timelineResolverSettled();
            useTimelineSelectionStore.getState().reset();

            expect(
                await callAgent("edit_shape", {
                    shape: shapeId,
                    when: { page: `pg_${page2}` },
                    ...agentEdit,
                }),
            ).toMatchObject({ ok: true });
            await timelineResolverSettled();
            spotsAt(everyone, 17).forEach(([x, y], i) => {
                expect(x).toBeCloseTo(personSpots[i]![0], 6);
                expect(y).toBeCloseTo(personSpots[i]![1], 6);
            });
            expect(comparable(await readAllShapeRecipes(db))).toEqual(
                personRecipe,
            );
        };

        // Box: center move, rotation, flip
        const placedBox = await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4", "m_5", "m_6"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "box",
                center: { x_steps: 0, y_steps: 25 },
                columns: 3,
            },
        });
        const boxId = (placedBox.changed as { shapes: string[] }).shapes[0]!;
        await assertEditorParity(
            boxId,
            (live) => {
                const grab = { x: 100, y: 100 };
                let p = flipShape(
                    boxTool,
                    live.params,
                    live.spots,
                    "across",
                    pivotOf(live.params),
                    env,
                );
                p = turnShape(
                    boxTool,
                    p,
                    live.spots,
                    30 * DEGREE,
                    pivotOf(p),
                    env,
                );
                const cur = boxTool.frameOf(p as never, live.spots).center;
                const want = toFieldPoint(field, { x_steps: 6, y_steps: 32 });
                return dragShape(
                    boxTool,
                    live.spots,
                    { type: "move", base: p, grab },
                    { x: grab.x + want.x - cur.x, y: grab.y + want.y - cur.y },
                    env,
                );
            },
            {
                flip: "horizontal",
                rotation_degrees: 30,
                center: { x_steps: 6, y_steps: 32 },
            },
        );

        // Circle: radius_steps via dragHandle(RADIUS_HANDLE)
        const placedCircle = await callAgent("place_shape", {
            performers: ["m_7", "m_8", "m_9", "m_10", "m_11", "m_12"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "circle",
                center: { x_steps: -16, y_steps: 30 },
                radius_steps: 4,
            },
        });
        const circleId = (placedCircle.changed as { shapes: string[] })
            .shapes[0]!;
        await assertEditorParity(
            circleId,
            (live) => {
                const frame = circleTool.frameOf(
                    live.params as never,
                    live.spots,
                );
                return dragShape(
                    circleTool,
                    live.spots,
                    { type: "handle", key: RADIUS_HANDLE, base: live.params },
                    {
                        x: frame.center.x + 7 * field.pixelsPerStep,
                        y: frame.center.y,
                    },
                    env,
                );
            },
            { radius_steps: 7 },
        );

        // Group: spacing_steps via groupTool.params[0].set
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await groupMarchers([13, 14, 15], new QueryClient());
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();
        const groupId = (
            (await callAgent("list_shapes", { page: `pg_${page2}` }, false))
                .shapes as Array<{ id: string; kind: string }>
        ).find((s) => s.kind === "group")!.id;
        await assertEditorParity(
            groupId,
            (live) =>
                carryPivot(
                    live.params,
                    groupTool.params.find((p) => p.key === "interval")!.set!(
                        live.params as never,
                        live.spots,
                        4,
                        env,
                    )!,
                ),
            { spacing_steps: 4 },
        );
    });

    it("refuses partly Held shapes (including recipe-only edits and dry runs) and preserves m_ ids on member refusals", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const page3 = await page3Of(db);
        await registerField(db, 25);

        const placed = await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4"],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: -6, y_steps: 20 },
                end: { x_steps: 6, y_steps: 20 },
            },
        });
        const lineId = (placed.changed as { shapes: string[] }).shapes[0]!;
        const lineNum = Number(lineId.replace("sh_", ""));
        await timelineResolverSettled();

        // Clear page 3 so the line carries onto page 3, then Hold m_1 and m_2 through page 3
        await callAgent("clear_positions", {
            performers: ["m_1", "m_2", "m_3", "m_4"],
            page: `pg_${page3}`,
        });
        await holdFromPreviousPage({
            db,
            pageBox: { start: 17, end: 25 },
            marcherIds: [1, 2],
        });
        await timelineResolverSettled();
        await refreshHeldMarks(db);
        invalidatePlacedBoxes();
        await placedBoxesRead();

        // Person's commitBox refuses up front and opens no undo step
        const groupBefore = await getCurrentUndoGroup(db);
        const [liveOn3] = await readPlacedShapesAt(
            db,
            25,
            useTimelineResolverStore.getState().resolver!,
        );
        useTimelineSelectionStore.getState().selectRange(17, 25);
        await commitBox(
            liveOn3!,
            {
                ...(liveOn3!.params as LineParams),
                spacing: { mode: "keep", groups: [{ interval: 40 }] },
            },
            new QueryClient(),
        );
        expect(await getCurrentUndoGroup(db)).toBe(groupBefore);
        useTimelineSelectionStore.getState().reset();

        const expectedHeldRefusal = {
            ok: false,
            code: "edit_refused",
            param: "shape",
            ids: ["m_1", "m_2", "m_3", "m_4"],
        };

        // Recipe-only edit (nobody moves): refused, matching person's commitBox
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page3}` },
                spacing_mode: "keep",
            }),
        ).toMatchObject(expectedHeldRefusal);
        expect(await getCurrentUndoGroup(db)).toBe(groupBefore);

        // Dry runs of both recipe-only and moving edits agree and refuse with the same m_ ids
        for (const edit of [
            { spacing_mode: "keep" as const },
            { spacing_steps: 5 },
        ]) {
            const dry = await runCommand(
                editShapeCommand,
                { shape: lineNum, when: { page: page3 }, ...edit },
                { surface: "agent", db, dryRun: true },
            );
            expect(dry.committed).toBe(false);
            expect(dry.result).toMatchObject({
                ok: false,
                code: "edit_refused",
                param: "shape",
                ids: [1, 2, 3, 4],
                idsKind: "m",
            });
        }

        // Moving edit also refuses with m_ ids
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page3}` },
                spacing_steps: 5,
            }),
        ).toMatchObject(expectedHeldRefusal);

        // Ungroup on carried page when partly Held: both dry run and real call refuse with m_ ids
        const dryUngroup = await runCommand(
            ungroupShapeCommand,
            { shape: lineNum, when: { page: page3 } },
            { surface: "agent", db, dryRun: true },
        );
        expect(dryUngroup.committed).toBe(false);
        expect(dryUngroup.result).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "shape",
            ids: [1, 2, 3, 4],
            idsKind: "m",
        });
        expect(
            await callAgent("ungroup_shape", {
                shape: lineId,
                when: { page: `pg_${page3}` },
            }),
        ).toMatchObject(expectedHeldRefusal);
        expect(await getCurrentUndoGroup(db)).toBe(groupBefore);

        // Locked item in a shape: edit refuses with m_ id, while an unchanged edit returns unchanged
        const firstBeat = await db
            .select({ id: schema.beats.id })
            .from(schema.beats)
            .orderBy(schema.beats.position)
            .get();
        const [item] = await createItems({
            db,
            newItems: [
                {
                    kind: "equipment",
                    home: [100, 100],
                    beatId: firstBeat!.id,
                    geometry: { outlineType: "rectangle", width: 2, depth: 1 },
                },
            ],
        });
        await db
            .update(schema.items)
            .set({ locked: 0 })
            .where(eq(schema.items.marcher_id, item!.marcher_id));
        await timelineResolverSettled();

        const itemShape = await callAgent("place_shape", {
            performers: ["m_5", `m_${item!.marcher_id}`],
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: 0, y_steps: 35 },
                end: { x_steps: 4, y_steps: 35 },
            },
        });
        expect(itemShape).toMatchObject({ ok: true });
        const itemShapeId = (itemShape.changed as { shapes: string[] })
            .shapes[0]!;

        // Now lock the item
        await db
            .update(schema.items)
            .set({ locked: 1 })
            .where(eq(schema.items.marcher_id, item!.marcher_id));

        // Unchanged edit returns unchanged even with a locked member
        expect(
            await callAgent("edit_shape", {
                shape: itemShapeId,
                when: { page: `pg_${page2}` },
                spacing_mode: "fit",
            }),
        ).toMatchObject({
            ok: true,
            summary:
                "That shape already has those settings here, so nothing changed.",
        });

        // Real edit refuses with `locked`, `param: "shape"`, and the item's `m_` id
        expect(
            await callAgent("edit_shape", {
                shape: itemShapeId,
                when: { page: `pg_${page2}` },
                rotation_degrees: 45,
            }),
        ).toMatchObject({
            ok: false,
            code: "locked",
            param: "shape",
            ids: [`m_${item!.marcher_id}`],
        });
    });

    it("edit_shape reports where moved ends landed and warns when they landed away from what was asked", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const field = await registerField(db, 17);
        const when = { page: `pg_${page2}` };
        const resolver = () => useTimelineResolverStore.getState().resolver!;
        const liveParams = async (shapeId: string) => {
            invalidatePlacedBoxes();
            await placedBoxesRead();
            return (await readPlacedShapesAt(db, 17, resolver())).find(
                (b) => `sh_${b.recipe.id}` === shapeId,
            )!.params as LineParams;
        };
        const inSteps = (p: { x: number; y: number }) => ({
            x_steps:
                (p.x - field.centerFrontPoint.xPixels) / field.pixelsPerStep,
            y_steps:
                (field.centerFrontPoint.yPixels - p.y) / field.pixelsPerStep,
        });
        const expectEnds = (
            res: Record<string, unknown>,
            params: LineParams,
        ) => {
            const ends = res.ends as {
                start: { x_steps: number; y_steps: number };
                end: { x_steps: number; y_steps: number };
            };
            const want = [
                inSteps(params.points[0]!),
                inSteps(params.points[params.points.length - 1]!),
            ];
            [ends.start, ends.end].forEach((got, i) => {
                expect(got.x_steps).toBeCloseTo(want[i]!.x_steps, 3);
                expect(got.y_steps).toBeCloseTo(want[i]!.y_steps, 3);
            });
        };
        const codes = (res: Record<string, unknown>) =>
            ((res.warnings ?? []) as Array<{ code: string }>).map(
                (w) => w.code,
            );

        // A fit line's end lands where asked: ends reported, no warning
        const placedLine = await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4", "m_5"],
            when,
            shape: {
                kind: "line",
                start: { x_steps: -10, y_steps: 20 },
                end: { x_steps: 6, y_steps: 20 },
            },
        });
        const lineId = (placedLine.changed as { shapes: string[] }).shapes[0]!;
        const fitMove = await callAgent("edit_shape", {
            shape: lineId,
            when,
            end: { x_steps: 10, y_steps: 26 },
        });
        expect(fitMove).toMatchObject({
            ok: true,
            ends: {
                start: { x_steps: -10, y_steps: 20 },
                end: { x_steps: 10, y_steps: 26 },
            },
        });
        expect(codes(fitMove)).not.toContain("end_moved");

        // A keep line's end swings round its start, its length kept: it lands away from the
        // asked point, and the result says where and warns
        await callAgent("edit_shape", {
            shape: lineId,
            when,
            spacing_mode: "keep",
        });
        const keepAsked = { x_steps: 30, y_steps: 35 };
        const keepDry = await runCommand(
            editShapeCommand,
            {
                shape: Number(lineId.replace("sh_", "")),
                when: { page: page2 },
                end: keepAsked,
            },
            { surface: "agent", db, dryRun: true },
        );
        expect(keepDry.committed).toBe(false);
        expect(keepDry.result).toMatchObject({ ok: true, dryRun: true });
        expect(
            codes(keepDry.result as unknown as Record<string, unknown>),
        ).toContain("end_moved");
        const keepMove = await callAgent("edit_shape", {
            shape: lineId,
            when,
            end: keepAsked,
        });
        expect(keepMove).toMatchObject({ ok: true });
        const keepLine = await liveParams(lineId);
        expectEnds(keepMove, keepLine);
        expect((keepMove.ends as { end: { x_steps: number } }).end).not.toEqual(
            keepAsked,
        );
        expect(codes(keepMove)).toContain("end_moved");
        expect(
            (
                keepMove.warnings as Array<{ code: string; message: string }>
            ).find((w) => w.code === "end_moved")!.message,
        ).toMatch(/end/);

        // A wide arc's end slides round its circle: lands off the asked point, reported and warned
        const placedWide = await callAgent("place_shape", {
            performers: ["m_11", "m_12", "m_13", "m_14", "m_15"],
            when,
            shape: {
                kind: "arc",
                start: { x_steps: -8, y_steps: 45 },
                end: { x_steps: 8, y_steps: 45 },
                sweep_degrees: 270,
            },
        });
        const wideId = (placedWide.changed as { shapes: string[] }).shapes[0]!;
        const wideAsked = { x_steps: 20, y_steps: 60 };
        const wideMove = await callAgent("edit_shape", {
            shape: wideId,
            when,
            end: wideAsked,
        });
        expect(wideMove).toMatchObject({ ok: true });
        expectEnds(wideMove, await liveParams(wideId));
        expect(codes(wideMove)).toContain("end_moved");

        // Edits that don't move an end report no ends
        const turned = await callAgent("edit_shape", {
            shape: wideId,
            when,
            rotation_degrees: 10,
        });
        expect(turned).toMatchObject({ ok: true });
        expect(turned.ends).toBeUndefined();
    });

    it("edit_shape closes a line of four points when an end is dropped on its other end, as the person's drag does", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        const field = await registerField(db, 17);
        const env = exactToolEnv(field);
        const everyone = useTimelineResolverStore
            .getState()
            .resolver!.marcherIds();
        const when = { page: `pg_${page2}` };
        const live = async (shapeId: string) => {
            invalidatePlacedBoxes();
            await placedBoxesRead();
            return (
                await readPlacedShapesAt(
                    db,
                    17,
                    useTimelineResolverStore.getState().resolver!,
                )
            ).find((b) => `sh_${b.recipe.id}` === shapeId)!;
        };

        const placedLine = await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4", "m_5", "m_6"],
            when,
            shape: {
                kind: "line",
                start: { x_steps: -10, y_steps: 20 },
                end: { x_steps: 10, y_steps: 20 },
            },
        });
        const lineId = (placedLine.changed as { shapes: string[] }).shapes[0]!;
        const start = { x_steps: -10, y_steps: 20 };
        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when,
                points: [
                    start,
                    { x_steps: -10, y_steps: 32 },
                    { x_steps: 10, y_steps: 32 },
                    { x_steps: 10, y_steps: 20 },
                ],
            }),
        ).toMatchObject({ ok: true });

        // The person drops the last end on the first
        const before = await live(lineId);
        const personNext = dragShape(
            before.kind,
            before.spots,
            { type: "handle", key: "p3", base: before.params },
            toFieldPoint(field, start),
            env,
        );
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await commitBox(before, personNext, new QueryClient());
        await timelineResolverSettled();
        const personSpots = spotsAt(everyone, 17);
        const personRecipe = comparable(await readAllShapeRecipes(db));
        expect((await live(lineId)).params).toMatchObject({ closed: true });
        await performUndo(db);
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();

        const res = await callAgent("edit_shape", {
            shape: lineId,
            when,
            end: start,
        });
        expect(res).toMatchObject({ ok: true });
        expect(
            ((res.warnings ?? []) as Array<{ code: string }>).map(
                (w) => w.code,
            ),
        ).toContain("line_closed");
        await timelineResolverSettled();
        spotsAt(everyone, 17).forEach(([x, y], i) => {
            expect(x).toBeCloseTo(personSpots[i]![0], 6);
            expect(y).toBeCloseTo(personSpots[i]![1], 6);
        });
        expect(comparable(await readAllShapeRecipes(db))).toEqual(personRecipe);

        // Nobody shares a spot, and list_shapes says it's closed
        const members = spotsAt([1, 2, 3, 4, 5, 6], 17).map(
            ([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`,
        );
        expect(new Set(members).size).toBe(6);
        const listed = (
            (await callAgent("list_shapes", when, false)).shapes as Array<{
                id: string;
                params: Record<string, unknown>;
            }>
        ).find((s) => s.id === lineId)!;
        expect(listed.params.closed).toBe(true);
    });

    it("edit_shape refuses a new sweep_degrees with center or a size, which would undo it", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await page2Of(db);
        await registerField(db, 17);
        const when = { page: `pg_${page2}` };
        const placedArc = await callAgent("place_shape", {
            performers: ["m_1", "m_2", "m_3", "m_4", "m_5"],
            when,
            shape: {
                kind: "arc",
                start: { x_steps: -8, y_steps: 30 },
                end: { x_steps: 8, y_steps: 30 },
                sweep_degrees: 90,
            },
        });
        const arcId = (placedArc.changed as { shapes: string[] }).shapes[0]!;
        const listArc = async () =>
            (
                (await callAgent("list_shapes", when, false)).shapes as Array<{
                    id: string;
                    params: Record<string, unknown>;
                }>
            ).find((s) => s.id === arcId)!.params;
        const old = await listArc();
        const groupBefore = await getCurrentUndoGroup(db);

        // A new sweep with the old size and center passed back: refused, nothing written
        for (const extra of [
            { center: old.center },
            { radius_steps: old.radius_steps },
            { width_steps: old.width_steps },
            { depth_steps: old.depth_steps },
            {
                center: old.center,
                radius_steps: old.radius_steps,
                width_steps: old.width_steps,
                depth_steps: old.depth_steps,
            },
        ])
            expect(
                await callAgent("edit_shape", {
                    shape: arcId,
                    when,
                    sweep_degrees: 120,
                    ...extra,
                }),
            ).toMatchObject({
                ok: false,
                code: "invalid_params",
                param: "sweep_degrees",
            });

        expect(await getCurrentUndoGroup(db)).toBe(groupBefore);
        expect(await listArc()).toEqual(old);

        // The new sweep alone sticks, with the ends and the other settings passed back
        expect(
            await callAgent("edit_shape", {
                shape: arcId,
                when,
                sweep_degrees: 120,
                start: old.start,
                end: old.end,
                ends: old.ends,
                stretch: old.stretch,
                spacing_mode: old.spacing_mode,
            }),
        ).toMatchObject({ ok: true });
        const after = await listArc();
        expect(after.sweep_degrees).toBe(120);
        expect(after.start).toEqual(old.start);
        expect(after.end).toEqual(old.end);

        // An unchanged sweep passed back with a new size is no sweep change, so it isn't refused
        const after120 = await listArc();
        expect(
            await callAgent("edit_shape", {
                shape: arcId,
                when,
                sweep_degrees: 120,
                center: after120.center,
                radius_steps: after120.radius_steps,
                width_steps: (after120.width_steps as number) + 4,
            }),
        ).toMatchObject({ ok: true });
    });
});
