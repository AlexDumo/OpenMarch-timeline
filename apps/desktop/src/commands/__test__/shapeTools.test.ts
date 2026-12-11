/* eslint-disable max-lines-per-function */
import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { describeDbTests, type DbConnection } from "@/test/base";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { getMarcherRowsIncludingItems } from "@/db-functions/marcher";
import {
    readAllShapeRecipes,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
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
import type { PageBox } from "@/stores/TimelineSelectionStore";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { usePreviewModeStore } from "@/stores/PreviewModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { withDegrees, withEnds } from "@/shapes/arc/arcGeometry";
import type { BoxParams } from "@/shapes/box/boxGeometry";
import { withFiles } from "@/shapes/editor/boxEdits";
import { setShapeField } from "@/shapes/field/shapeField";
import type { LineParams } from "@/shapes/line/lineGeometry";
import { LINE_ROWS } from "@/shapes/line/lineRows";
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
import { exactToolEnv, readPlacedShapesAt } from "../shapeHelpers";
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
        const personBoxParams = withFiles(
            liveBox!.params as BoxParams,
            liveBox!.spots,
            2,
            env,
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
        const personArcParams = withEnds(
            withDegrees(liveArc.params as LineParams, 150),
            "chord",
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
        personLine = LINE_ROWS.go.pick(personLine, liveLine.spots, "back", env);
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

        expect(
            await callAgent("edit_shape", {
                shape: lineId,
                when: { page: `pg_${page2}` },
                row_counts: [4, 2],
            }),
        ).toMatchObject({ ok: true });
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

        const ungroupedOn3 = await callAgent("ungroup_shape", {
            shape: shapeId,
            when: { page: `pg_${page3}` },
        });
        expect(ungroupedOn3).toMatchObject({
            ok: true,
            changed: { removed_shapes: [shapeId] },
        });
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

        // Basic lock refusal on carried-onto page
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
        ).toMatchObject({ ok: false, code: "edit_refused", param: "shape" });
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
                radius_steps: 12,
                ends: "circle",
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
});
