/* eslint-disable max-lines-per-function */
import { useEffect } from "react";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { TolgeeProvider } from "@tolgee/react";
import { asc, eq } from "drizzle-orm";
import { FieldProperties } from "@openmarch/core";
import tolgee from "@/global/singletons/Tolgee";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { harnessQueryClient, setUpFeature } from "@/test/featureHarness";
import {
    getCurrentUndoGroup,
    performRedo,
    performUndo,
} from "@/db-functions/history";
import {
    listHistorySteps,
    resetHistorySteps,
} from "@/db-functions/historySteps";
import { getCues } from "@/db-functions/cues";
import {
    createItems,
    getItemGeometry,
    getItems,
    updateItems,
} from "@/db-functions/items";
import { applyPitPreset } from "@/db-functions/pitPreset";
import { readAllShapeRecipes } from "@/db-functions/shapeRecipes";
import { addShowAssetInTransaction } from "@/db-functions/showAssets";
import { readHeldMarks } from "@/db-functions/timelineHeldArrival";
import {
    ITEM_OUTLINES,
    PIXELS_PER_METER,
    type DrawnOutline,
} from "@/items/itemOutlines";
import { newImportedProp } from "@/items/newImportedProp";
import { newPropFromDrawing } from "@/items/newPropFromDrawing";
import { pitPresetApplyArgs } from "@/components/frontEnsemble/pitPresetArgs";
import FrontEnsemblePicker from "@/components/frontEnsemble/FrontEnsemblePicker";
import { usePropDrawn } from "@/field/fieldPropTool";
import { showAssetRefValue } from "@/showAssets/ref";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { useItemDrawingStore } from "@/stores/ItemDrawingStore";
import { usePreviewModeStore } from "@/stores/PreviewModeStore";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { AgentRequestCardBody } from "@/agents/AgentRequestCard";
import {
    CLICK_GUARD_MS,
    resetAgentRequests,
    useAgentRequestStore,
} from "@/agents/agentRequestStore";
import { allAgentTools } from "@/agents/agentTools";
import { showClosed, showOpened } from "@/agents/openShow";
import type { AgentCall } from "@/agents/protocol";
import { runAgentCall } from "@/agents/runAgentCall";
import { placePerformersCommand } from "../arrange";
import { setFacingCommand, setVisibleCommand } from "../cues";
import { editPropsCommand } from "../editProps";
import { setHoldCommand } from "../holds";
import { placeShapeCommand } from "../placeShape";
import { removePropsCommand } from "../props";
import { agentCommandResultSchema } from "../result";
import { runCommand } from "../runCommand";
import { toFieldPoint } from "../shapeHelpers";

/**
 * Agent tools for adding and removing props and front ensemble equipment (fork #1505 / #357):
 * `add_props`, `add_pit_equipment`, `apply_pit_preset`, and `remove_props` (destructive card),
 * plus `list_props` and `get_show_summary`.
 */

const app = vi.hoisted(() => ({ client: (): unknown => null }));
vi.mock("@/global/queryClient", () => ({
    get queryClient() {
        return app.client();
    },
}));
const fallbackQueryClient = new QueryClient();
app.client = () => {
    try {
        return harnessQueryClient() ?? fallbackQueryClient;
    } catch {
        return fallbackQueryClient;
    }
};

beforeAll(async () => {
    await tolgee.run();
});

beforeEach(() => {
    resetHistorySteps();
    resetAgentRequests();
});

afterEach(() => {
    cleanup();
    stopTimelineResolver();
    showClosed();
    resetAgentRequests();
    useItemDrawingStore.getState().resetDrawingState();
    useEditorModeStore.setState({ mode: "expert" });
    useIsPlayingStore.setState({ isPlaying: false });
    usePreviewModeStore.setState({ isPreview: false });
    vi.restoreAllMocks();
});

const tools = () =>
    new Map(allAgentTools().map((tool) => [tool.listing.name, tool]));

let callSeq = 0;
const makeCall = (
    tool: string,
    args: unknown,
    client = "Claude Desktop",
    requester = `socket:${client}`,
): AgentCall => ({
    callId: `pr_${++callSeq}`,
    tool,
    args,
    client,
    requester,
});

const callAgent = (tool: string, args: unknown, client = "Claude Desktop") =>
    runAgentCall(
        makeCall(tool, args, client),
        tools(),
        new AbortController().signal,
    ).then((r) => r.result);

const readField = async (db: DbConnection) => {
    const row = await db
        .select({ json_data: schema.field_properties.json_data })
        .from(schema.field_properties)
        .get();
    return new FieldProperties(JSON.parse(row!.json_data));
};

const firstBeatId = async (db: DbConnection) =>
    (await db
        .select({ id: schema.beats.id })
        .from(schema.beats)
        .orderBy(asc(schema.beats.position))
        .get())!.id;

/** Comparable snapshot of items + outlines + item marchers (ignores auto-increment ids & timestamps) */
async function itemsSnapshot(db: DbConnection) {
    const [items, outlines] = await Promise.all([
        getItems({ db }),
        getItemGeometry({ db }),
    ]);
    const geomByItem = new Map<number, typeof outlines>();
    for (const g of outlines) {
        const list = geomByItem.get(g.item_id) ?? [];
        list.push(g);
        geomByItem.set(g.item_id, list);
    }
    return items.map((i) => ({
        kind: i.kind,
        surface: i.surface_type,
        color: i.color,
        model: i.model,
        locked: i.locked,
        fromPreset: i.from_preset,
        name: i.marcher.name,
        section: i.marcher.section,
        prefix: i.marcher.drill_prefix,
        order: i.marcher.drill_order,
        homeX: Math.round(i.marcher.home_x * 1000) / 1000,
        homeY: Math.round(i.marcher.home_y * 1000) / 1000,
        geometry: (geomByItem.get(i.id) ?? []).map((g) => ({
            beat: g.beat_id,
            outline: g.outline_type,
            width: Math.round(g.width * 1000) / 1000,
            depth: Math.round(g.depth * 1000) / 1000,
            height: Math.round(g.height * 1000) / 1000,
            rotation: g.rotation,
            custom: g.custom_outline,
            rollsOut: g.rolls_out,
            edge: g.leading_edge,
        })),
    }));
}

async function addTestModelAsset(db: DbConnection, name = "Crate") {
    const sizeM = { width: 1.5, depth: 1.0, height: 1.2 };
    const { ref } = await db.transaction((tx) =>
        addShowAssetInTransaction({
            tx,
            asset: {
                kind: "model",
                name,
                parts: {
                    model: new Uint8Array([1, 2, 3]),
                    distant: new Uint8Array([4, 5, 6]),
                },
                sidecar: { sizeM, plan: {} },
            },
        }),
    );
    return { sizeM, ref: showAssetRefValue(ref) };
}

/** Field `propDrawn` port used to drive the person's real UI placement path */
const fieldPort: { drawn: ((outline: DrawnOutline) => void) | null } = {
    drawn: null,
};
function FieldPort() {
    const drawn = usePropDrawn();
    useEffect(() => {
        fieldPort.drawn = drawn;
    }, [drawn]);
    return null;
}

describeDbTests(
    "add_props, add_pit_equipment, apply_pit_preset, remove_props",
    (it) => {
        it("add_props matches the person's draw paths (rectangle, circle, polygon, arc, freehand) and imported models, in one undo step", async ({
            db,
            marchersAndPages: _,
        }) => {
            const show = showOpened("Show");
            const field = await readField(db);
            const beat0 = await firstBeatId(db);
            const { sizeM, ref: modelRef } = await addTestModelAsset(
                db,
                "Crate",
            );

            const rectPos = { x_steps: 4, y_steps: 20 };
            const circlePos = { x_steps: -4, y_steps: 20 };
            const polyPts = [
                { x_steps: -2, y_steps: 10 },
                { x_steps: 2, y_steps: 10 },
                { x_steps: 0, y_steps: 14 },
            ];
            const arcPts = [
                { x_steps: -6, y_steps: 8 },
                { x_steps: 0, y_steps: 12 },
                { x_steps: 6, y_steps: 8 },
            ];
            const freePts = [
                { x_steps: 6, y_steps: 10 },
                { x_steps: 8, y_steps: 12 },
                { x_steps: 10, y_steps: 10 },
                { x_steps: 9, y_steps: 14 },
            ];
            const modelPos = { x_steps: 0, y_steps: 30 };

            // Agent adds all 6 in one undo step
            const g0 = await getCurrentUndoGroup(db);
            const res = await callAgent("add_props", {
                show: show.id,
                props: [
                    {
                        outline: "rectangle",
                        position: rectPos,
                        width_m: 3,
                        depth_m: 1.5,
                    },
                    { outline: "circle", position: circlePos, width_m: 2 },
                    { outline: "polygon", points: polyPts },
                    { outline: "arc", points: arcPts },
                    { outline: "freehand", points: freePts },
                    { model: modelRef, position: modelPos },
                ],
            });
            expect(agentCommandResultSchema.safeParse(res).success).toBe(true);
            expect(res).toMatchObject({
                ok: true,
                changed: {
                    props: expect.arrayContaining([
                        expect.stringMatching(/^m_/),
                    ]),
                },
            });
            expect((res as { new_props: unknown[] }).new_props).toHaveLength(6);
            expect(await getCurrentUndoGroup(db)).toBe(g0 + 1);
            const agentSnap = await itemsSnapshot(db);

            // Undo brings back empty items, then drive the person's real helpers
            await performUndo(db);
            expect(await getItems({ db })).toEqual([]);

            const toPt = (pt: { x_steps: number; y_steps: number }) =>
                toFieldPoint(field, pt);
            const rectCenter = toPt(rectPos);
            const circleCenter = toPt(circlePos);
            const modelCenter = toPt(modelPos);
            const arcField = arcPts.map(toPt);
            await createItems({
                db,
                newItems: [
                    newPropFromDrawing(
                        {
                            outlineType: "rectangle",
                            centerX: rectCenter.x,
                            centerY: rectCenter.y,
                            widthPixels: 3 * PIXELS_PER_METER,
                            depthPixels: 1.5 * PIXELS_PER_METER,
                        },
                        beat0,
                    ),
                    newPropFromDrawing(
                        {
                            outlineType: "circle",
                            centerX: circleCenter.x,
                            centerY: circleCenter.y,
                            widthPixels: 2 * PIXELS_PER_METER,
                            depthPixels: 2 * PIXELS_PER_METER,
                        },
                        beat0,
                    ),
                    newPropFromDrawing(
                        ITEM_OUTLINES.polygon.finalize({
                            startPoint: null,
                            points: polyPts.map(toPt),
                        })!,
                        beat0,
                    ),
                    newPropFromDrawing(
                        ITEM_OUTLINES.arc.finalize({
                            startPoint: null,
                            // Person clicks end, end, control
                            points: [arcField[0]!, arcField[2]!, arcField[1]!],
                        })!,
                        beat0,
                    ),
                    newPropFromDrawing(
                        ITEM_OUTLINES.freehand.finalize({
                            startPoint: null,
                            points: freePts.map(toPt),
                        })!,
                        beat0,
                    ),
                    newImportedProp({
                        modelValue: modelRef,
                        footprint: sizeM,
                        name: "Crate 1",
                        home: [modelCenter.x, modelCenter.y],
                        beatId: beat0,
                        rotation: 0,
                    }),
                ],
            });
            expect(agentSnap).toEqual(await itemsSnapshot(db));
        });

        it("add_props supports color, surface, height, facing_degrees, rolls_out_from, at, list_props imported_models, and guards", async ({
            db,
            marchersAndPages: _,
        }) => {
            const show = showOpened("Show");
            const { ref: modelRef } = await addTestModelAsset(db, "Stage Wall");
            const { pages } = await readShowTiming(db);
            const page2Id = pageFlags(pages)[2]!.page.id;

            const listed0 = (await callAgent("list_props", {})) as {
                props: unknown[];
                imported_models: { model: string; name: string }[];
            };
            expect(listed0.imported_models).toEqual([
                expect.objectContaining({
                    model: modelRef,
                    name: "Stage Wall",
                    width_m: 1.5,
                    depth_m: 1,
                    height_m: 1.2,
                }),
            ]);

            const res = await callAgent("add_props", {
                show: show.id,
                at: { page: `pg_${page2Id}`, count: 2 },
                props: [
                    {
                        position: { x_steps: 0, y_steps: 16 },
                        width_m: 4,
                        depth_m: 2,
                        surface: "floor",
                        color: "#ff8000",
                        name: "Tarp",
                        facing_degrees: 90,
                        rolls_out_from: "front",
                    },
                    {
                        position: { x_steps: 6, y_steps: 16 },
                        width_m: 2,
                        depth_m: 1,
                        height_m: 0.6,
                        name: "Riser",
                    },
                ],
            });
            expect(res).toMatchObject({
                ok: true,
                target: { page: `pg_${page2Id}`, count: 2 },
            });
            const items = await getItems({ db });
            expect(items[0]).toMatchObject({
                kind: "prop",
                surface_type: "floor",
                color: "rgba(255, 128, 0, 1)",
                marcher: { name: "Tarp" },
            });
            // Taller prop without explicit surface defaults to obstacle
            expect(items[1]).toMatchObject({ surface_type: "obstacle" });
            // Facing angle stored as Facing cue, Outline rotation stays 0
            const cues = await getCues({ db });
            expect(cues).toContainEqual(
                expect.objectContaining({
                    type: "facing",
                    value: "builtin:facing.angle",
                    settings: { degrees: 90 },
                    marcherIds: [items[0]!.marcher_id],
                }),
            );
            expect((await getItemGeometry({ db }))[0]!.rotation).toBe(0);

            // list_props and get_show_summary reflect new fields
            const listed = (await callAgent("list_props", {})) as {
                props: Record<string, unknown>[];
            };
            expect(listed.props[0]).toMatchObject({
                drill_number: "PROP1",
                name: "Tarp",
                kind: "prop",
                outline_type: "rectangle",
                model: null,
                from_preset: false,
                color: "rgba(255, 128, 0, 1)",
            });
            const summary = (await callAgent("get_show_summary", {})) as {
                prop_count: number;
                equipment_count: number;
                show: { revision: number };
            };
            expect(summary.prop_count).toBe(2);
            expect(summary.equipment_count).toBe(0);

            // Refusals: roll-out on obstacle, unknown model, playing, Preview, stale_revision
            expect(
                await callAgent("add_props", {
                    show: show.id,
                    props: [
                        {
                            position: { x_steps: 0, y_steps: 10 },
                            width_m: 2,
                            depth_m: 1,
                            surface: "obstacle",
                            rolls_out_from: "back",
                        },
                    ],
                }),
            ).toMatchObject({
                ok: false,
                code: "edit_refused",
                param: "props.0.rolls_out_from",
            });

            expect(
                await callAgent("add_props", {
                    show: show.id,
                    props: [
                        {
                            model: "library:missing@abc",
                            position: { x_steps: 0, y_steps: 10 },
                        },
                    ],
                }),
            ).toMatchObject({
                ok: false,
                code: "not_found",
                param: "props.0.model",
            });

            useIsPlayingStore.setState({ isPlaying: true });
            expect(
                await callAgent("add_props", {
                    show: show.id,
                    props: [
                        {
                            position: { x_steps: 0, y_steps: 10 },
                            width_m: 1,
                            depth_m: 1,
                        },
                    ],
                }),
            ).toMatchObject({ ok: false, code: "playing" });
            useIsPlayingStore.setState({ isPlaying: false });

            usePreviewModeStore.setState({ isPreview: true });
            expect(
                await callAgent("add_props", {
                    show: show.id,
                    props: [
                        {
                            position: { x_steps: 0, y_steps: 10 },
                            width_m: 1,
                            depth_m: 1,
                        },
                    ],
                }),
            ).toMatchObject({ ok: false, code: "read_only_view" });
            usePreviewModeStore.setState({ isPreview: false });

            expect(
                await callAgent("add_props", {
                    show: show.id,
                    expect_revision: summary.show.revision - 1,
                    props: [
                        {
                            position: { x_steps: 0, y_steps: 10 },
                            width_m: 1,
                            depth_m: 1,
                        },
                    ],
                }),
            ).toMatchObject({ ok: false, code: "stale_revision" });
        });

        it("add_pit_equipment matches FrontEnsemblePicker + usePropDrawn parity, auto-numbering, and back-half podium rotation", async ({
            db,
            marchersAndPages: _,
        }) => {
            const show = showOpened("Show");
            const field = await readField(db);
            const frontPos = { x_steps: 0, y_steps: -4 };
            const backPodiumPos = { x_steps: 0, y_steps: 90 };

            const g0 = await getCurrentUndoGroup(db);
            const res = await callAgent("add_pit_equipment", {
                show: show.id,
                equipment: [
                    { model: "pit/marimba-4.3", position: frontPos },
                    { model: "pit/conductor-podium", position: backPodiumPos },
                ],
            });
            expect(agentCommandResultSchema.safeParse(res).success).toBe(true);
            expect(res).toMatchObject({
                ok: true,
                new_props: [
                    {
                        id: expect.stringMatching(/^m_/),
                        drill_number: "EQUIP1",
                        name: "Marimba 1",
                        kind: "equipment",
                        model: "pit/marimba-4.3",
                    },
                    {
                        id: expect.stringMatching(/^m_/),
                        drill_number: "EQUIP2",
                        name: "Podium 1",
                        kind: "equipment",
                        model: "pit/conductor-podium",
                    },
                ],
            });
            expect(await getCurrentUndoGroup(db)).toBe(g0 + 1);
            const agentSnap = await itemsSnapshot(db);
            // Podium behind center line turned 180°, locked by default
            expect(agentSnap[1]!.geometry[0]!.rotation).toBe(180);
            expect(agentSnap[0]!.locked).toBe(true);

            const summary = (await callAgent("get_show_summary", {})) as {
                prop_count: number;
                equipment_count: number;
            };
            expect(summary).toMatchObject({
                prop_count: 0,
                equipment_count: 2,
            });

            // Undo and drive the person's real FrontEnsemblePicker + FieldPort (`usePropDrawn`) path
            await performUndo(db);
            expect(await getItems({ db })).toEqual([]);

            await setUpFeature(
                <>
                    <FrontEnsemblePicker />
                    <FieldPort />
                </>,
                0,
                [],
            );
            const picker = screen.getByRole("region", {
                name: "Add equipment",
            });
            fireEvent.click(
                within(picker).getByRole("button", {
                    name: "Marimba · 4.3 octaves · Rosewood Default",
                }),
            );
            const marimbaPx = toFieldPoint(field, frontPos);
            act(() =>
                fieldPort.drawn!({
                    outlineType: "rectangle",
                    centerX: marimbaPx.x,
                    centerY: marimbaPx.y,
                    widthPixels: 1,
                    depthPixels: 1,
                    rotation: 0,
                }),
            );
            await waitFor(async () =>
                expect(await getItems({ db })).toHaveLength(1),
            );
            fireEvent.click(
                within(picker).getByRole("button", {
                    name: "Podium · Low Default",
                }),
            );
            const podiumPx = toFieldPoint(field, backPodiumPos);
            act(() =>
                fieldPort.drawn!({
                    outlineType: "rectangle",
                    centerX: podiumPx.x,
                    centerY: podiumPx.y,
                    widthPixels: 1,
                    depthPixels: 1,
                    rotation: 180,
                }),
            );
            await waitFor(async () =>
                expect(await getItems({ db })).toHaveLength(2),
            );
            expect(agentSnap).toEqual(await itemsSnapshot(db));
        });

        it("apply_pit_preset matches pitPresetApplyArgs + applyPitPreset parity and replaces previous preset without touching hand-added equipment", async ({
            db,
            marchersAndPages: _,
        }) => {
            const show = showOpened("Show");
            const field = await readField(db);
            const beat0 = await firstBeatId(db);

            const g0 = await getCurrentUndoGroup(db);
            const res = await callAgent("apply_pit_preset", {
                show: show.id,
                size: "small",
                add_performers: true,
            });
            expect(agentCommandResultSchema.safeParse(res).success).toBe(true);
            expect(res).toMatchObject({ ok: true });
            expect(await getCurrentUndoGroup(db)).toBe(g0 + 1);
            const agentItems = await itemsSnapshot(db);
            const agentPerformerCount = (
                await db
                    .select()
                    .from(schema.marchers)
                    .where(eq(schema.marchers.type, "marcher"))
                    .all()
            ).length;

            // Undo and drive the person's real PitPresets helper (`pitPresetApplyArgs` + `applyPitPreset`)
            await performUndo(db);
            expect(await getItems({ db })).toEqual([]);
            await applyPitPreset({
                db,
                ...pitPresetApplyArgs({
                    size: "small",
                    field,
                    beatId: beat0,
                    addPerformers: true,
                    familyName: (f) => tolgee.t(`pit.family.${f}`),
                }),
            });
            expect(agentItems).toEqual(await itemsSnapshot(db));
            expect(
                (
                    await db
                        .select()
                        .from(schema.marchers)
                        .where(eq(schema.marchers.type, "marcher"))
                        .all()
                ).length,
            ).toBe(agentPerformerCount);

            // Add one hand-added piece of equipment, then re-apply Medium preset:
            // previous preset items replaced, hand-added kept, undo restores all!
            const handRes = (await callAgent("add_pit_equipment", {
                show: show.id,
                equipment: [
                    {
                        model: "pit/chimes",
                        position: { x_steps: -12, y_steps: -4 },
                        name: "Hand Chimes",
                    },
                ],
            })) as { changed: { props: string[] } };
            const handId = handRes.changed.props[0]!;

            const medRes = (await callAgent("apply_pit_preset", {
                show: show.id,
                size: "medium",
                add_performers: false,
            })) as {
                ok: true;
                changed: { props: string[]; removed_props?: string[] };
            };
            expect(medRes.ok).toBe(true);
            expect(medRes.changed.removed_props?.length).toBeGreaterThan(0);
            const afterMed = await getItems({ db });
            expect(afterMed.some((i) => `m_${i.marcher_id}` === handId)).toBe(
                true,
            );
            expect(afterMed.filter((i) => i.from_preset).length).toBe(
                medRes.changed.props.length,
            );
        });

        it("remove_props uses a destructive card with no default focus, re-checks on approve, enforces snapshot refine, and one undo/redo restores everything including holds, cues, and shapes", async ({
            db,
            marchersAndPages: _,
        }) => {
            const show = showOpened("Show");
            await startTimelineResolver(db);
            const { pages } = await readShowTiming(db);
            const page1Id = pageFlags(pages)[1]!.page.id;
            const page2Id = pageFlags(pages)[2]!.page.id;

            // Add one unlocked prop and one locked pit marimba
            const propAdd = (await callAgent("add_props", {
                show: show.id,
                props: [
                    {
                        position: { x_steps: 0, y_steps: 10 },
                        width_m: 3,
                        depth_m: 1.5,
                        height_m: 0.5,
                        surface: "platform",
                        name: "Riser",
                    },
                ],
            })) as { new_props: { id: string }[] };
            const equipAdd = (await callAgent("add_pit_equipment", {
                show: show.id,
                equipment: [
                    {
                        model: "pit/marimba-4.3",
                        position: { x_steps: 0, y_steps: -4 },
                    },
                ],
            })) as { new_props: { id: string }[] };
            const propIdStr = propAdd.new_props[0]!.id;
            const equipIdStr = equipAdd.new_props[0]!.id;
            const propId = Number(propIdStr.slice(2));
            const equipId = Number(equipIdStr.slice(2));

            // Give the prop a second Outline change, a move, a hold (held mark), Facing + Visible cues, and shape membership
            await runCommand(
                editPropsCommand,
                {
                    props: [propId],
                    outline: { at: { page: page1Id, count: 2 }, width_m: 5 },
                },
                { surface: "agent", db },
            );
            await runCommand(
                placePerformersCommand,
                {
                    when: { page: page1Id },
                    positions: [{ performer: propId, x_steps: 4, y_steps: 18 }],
                },
                { surface: "agent", db },
            );
            await runCommand(
                setHoldCommand,
                { performers: [propId], when: { page: page2Id } },
                { surface: "agent", db },
            );
            await runCommand(
                setFacingCommand,
                {
                    performers: [propId],
                    facing: 135,
                    at: { page: page1Id, count: 1 },
                },
                { surface: "agent", db },
            );
            await runCommand(
                setVisibleCommand,
                {
                    performers: [propId],
                    visible: false,
                    at: { page: page2Id, count: 1 },
                },
                { surface: "agent", db },
            );
            const firstTwoPerformers = useTimelineResolverStore
                .getState()
                .resolver!.marcherIds()
                .filter((id) => id !== propId && id !== equipId)
                .slice(0, 2);
            await runCommand(
                placeShapeCommand,
                {
                    performers: [...firstTwoPerformers, propId],
                    when: { page: page1Id },
                    shape: {
                        kind: "line",
                        start: { x_steps: -4, y_steps: 20 },
                        end: { x_steps: 4, y_steps: 20 },
                    },
                },
                { surface: "agent", db },
            );
            await timelineResolverSettled();

            const beforeState = async () => ({
                items: await itemsSnapshot(db),
                cues: (await getCues({ db })).map((c) => ({
                    type: c.type,
                    beatId: c.beatId,
                    value: c.value,
                    marcherIds: c.marcherIds,
                })),
                held: await readHeldMarks(db),
                shapes: (await readAllShapeRecipes(db)).map((r) => ({
                    kind: r.kind,
                    members: r.members.map((m) => m.marcherId),
                })),
            });
            const snapshotBefore = await beforeState();
            expect(snapshotBefore.items).toHaveLength(2);
            expect(
                snapshotBefore.held.some((h) => h.marcherId === propId),
            ).toBe(true);
            expect(
                snapshotBefore.cues.some((c) => c.marcherIds.includes(propId)),
            ).toBe(true);
            expect(
                snapshotBefore.shapes.some((s) => s.members.includes(propId)),
            ).toBe(true);

            // Zod refine rejects removing an id not in `expected`
            const refineCheck = await runCommand(
                removePropsCommand,
                {
                    props: [propId, equipId],
                    expected: [
                        {
                            id: propId,
                            drill_prefix: "PROP",
                            drill_order: 1,
                            name: "Riser",
                            kind: "prop",
                            surface_type: "platform",
                            model: null,
                        },
                    ],
                },
                { surface: "agent", db },
            );
            expect(refineCheck.result).toMatchObject({
                ok: false,
                code: "invalid_params",
                param: "props",
            });

            // Passing a performer id (not a prop/equipment) refuses with not_found
            expect(
                await callAgent("remove_props", {
                    show: show.id,
                    props: [`m_${firstTwoPerformers[0]}`],
                }),
            ).toMatchObject({
                ok: false,
                code: "not_found",
                param: "props",
                ids: [`m_${firstTwoPerformers[0]}`],
            });

            // Request removal of both prop and locked equipment
            const asked = (await callAgent("remove_props", {
                show: show.id,
                props: [propIdStr, equipIdStr],
            })) as { ok: true; status: string; request_id: string };
            expect(asked).toMatchObject({
                ok: true,
                status: "waiting_for_person",
            });
            expect(await getItems({ db })).toHaveLength(2);

            const pending = useAgentRequestStore.getState().active!;
            expect(pending.destructive).toBe(true);
            render(
                <TolgeeProvider tolgee={tolgee}>
                    <AgentRequestCardBody request={pending} />
                </TolgeeProvider>,
            );
            const approveBtn = screen.getByTestId("agent-request-approve");
            // Destructive style and no default focus
            expect(approveBtn.className).toMatch(/red/);
            expect(document.activeElement).not.toBe(approveBtn);
            expect(
                screen.getByTestId("agent-request-detail").textContent,
            ).toMatch(/cues.*every page/i);
            const listedLines = within(
                screen.getByTestId("agent-request-items"),
            )
                .getAllByRole("listitem")
                .map((li) => li.textContent);
            expect(listedLines).toEqual(
                expect.arrayContaining([
                    "PROP1 · Riser (Platform)",
                    "EQUIP1 · Marimba 1 (Marimba)",
                ]),
            );

            // Untrusted DOM click and too-early click (< 400 ms) are ignored
            fireEvent.click(approveBtn);
            expect(
                await useAgentRequestStore
                    .getState()
                    .approve(asked.request_id, {
                        trusted: false,
                        now: pending.createdAt + CLICK_GUARD_MS + 10,
                    }),
            ).toEqual({ acted: false, ignored: "untrusted" });
            expect(
                await useAgentRequestStore
                    .getState()
                    .approve(asked.request_id, {
                        trusted: true,
                        now: pending.createdAt + CLICK_GUARD_MS - 50,
                    }),
            ).toEqual({ acted: false, ignored: "too_early" });
            expect(await getItems({ db })).toHaveLength(2);

            // Approve after click guard -> one undo step
            const gBeforeRemove = await getCurrentUndoGroup(db);
            const waitPromise = callAgent("wait_for_request", {
                request_id: asked.request_id,
                timeout_ms: 5000,
            });
            await useAgentRequestStore.getState().approve(asked.request_id, {
                trusted: true,
                now: Date.now() + CLICK_GUARD_MS + 50,
            });
            const waited = (await waitPromise) as {
                ok: true;
                status: string;
                result: { ok: true; changed: { removed_props: string[] } };
            };
            expect(waited).toMatchObject({
                ok: true,
                status: "done",
                result: {
                    ok: true,
                    changed: {
                        removed_props: expect.arrayContaining([
                            propIdStr,
                            equipIdStr,
                        ]),
                    },
                },
            });
            expect(await getCurrentUndoGroup(db)).toBe(gBeforeRemove + 1);
            expect(listHistorySteps().undo[0]).toMatchObject({
                actor: { kind: "agent", name: "Claude Desktop" },
                label: "Remove 2 props and equipment",
            });

            const afterRemove = await beforeState();
            expect(afterRemove.items).toEqual([]);
            expect(afterRemove.held.some((h) => h.marcherId === propId)).toBe(
                false,
            );
            expect(
                afterRemove.cues.some((c) => c.marcherIds.includes(propId)),
            ).toBe(false);
            expect(
                afterRemove.shapes.some((s) => s.members.includes(propId)),
            ).toBe(false);

            // ONE undo restores everything: items, outlines, holds, cues, shape membership!
            await performUndo(db);
            await timelineResolverSettled();
            expect(await beforeState()).toEqual(snapshotBefore);

            // Redo removes them cleanly again!
            await performRedo(db);
            await timelineResolverSettled();
            expect(await getItems({ db })).toEqual([]);
            expect(
                (await readHeldMarks(db)).some((h) => h.marcherId === propId),
            ).toBe(false);
            expect(
                (await getCues({ db })).some((c) =>
                    c.marcherIds.includes(propId),
                ),
            ).toBe(false);
        });

        it("remove_props blocks if a listed prop changed before approval, and handles Decline + cooldown", async ({
            db,
            marchersAndPages: _,
        }) => {
            const show = showOpened("Show");
            const added = (await callAgent("add_props", {
                show: show.id,
                props: [
                    {
                        position: { x_steps: 0, y_steps: 10 },
                        width_m: 2,
                        depth_m: 1,
                        name: "Box",
                    },
                ],
            })) as { new_props: { id: string }[] };
            const propIdStr = added.new_props[0]!.id;
            const [item] = await getItems({ db });

            const asked = (await callAgent("remove_props", {
                show: show.id,
                props: [propIdStr],
            })) as { ok: true; request_id: string };
            const pending = useAgentRequestStore.getState().active!;
            render(
                <TolgeeProvider tolgee={tolgee}>
                    <AgentRequestCardBody request={pending} />
                </TolgeeProvider>,
            );
            // Person renames the prop while the card is up
            await updateItems({
                db,
                modifiedItems: [{ itemId: item!.id, name: "Renamed Box" }],
            });
            const waitChanged = callAgent("wait_for_request", {
                request_id: asked.request_id,
                timeout_ms: 5000,
            });
            await useAgentRequestStore.getState().approve(asked.request_id, {
                trusted: true,
                now: Date.now() + CLICK_GUARD_MS + 50,
            });
            expect(await waitChanged).toMatchObject({
                ok: true,
                status: "failed",
                result: { ok: false, code: "stale_revision", param: "props" },
            });
            expect(await getItems({ db })).toHaveLength(1);
            cleanup();

            // Decline starts cooldown
            const asked2 = (await callAgent("remove_props", {
                show: show.id,
                props: [propIdStr],
            })) as { ok: true; request_id: string };
            const pending2 = useAgentRequestStore.getState().active!;
            render(
                <TolgeeProvider tolgee={tolgee}>
                    <AgentRequestCardBody request={pending2} />
                </TolgeeProvider>,
            );
            const waitDecline = callAgent("wait_for_request", {
                request_id: asked2.request_id,
                timeout_ms: 5000,
            });
            useAgentRequestStore.getState().decline(asked2.request_id, {
                trusted: true,
                now: Date.now() + CLICK_GUARD_MS + 50,
            });
            expect(await waitDecline).toMatchObject({
                ok: true,
                status: "declined",
            });
            expect(await getItems({ db })).toHaveLength(1);
            expect(
                await callAgent("remove_props", {
                    show: show.id,
                    props: [propIdStr],
                }),
            ).toMatchObject({ ok: false, code: "declined" });
        });
    },
);
