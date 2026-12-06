import { describe, expect, it } from "vitest";
import {
    buildLightingSegmentShow,
    getLightingSegmentSampleTimes,
    type LightingSegmentShowSource,
} from "../exportSegments";
import { buildLightingScenePlan } from "../playback";

const effect = (
    id: number,
    sceneId: number,
    type: "solid" | "wipe" | "flicker" | "fade",
    args: Record<string, unknown>,
    startOffsetBeats: number,
    durationBeats: number,
) => ({
    id,
    scene_id: sceneId,
    type,
    args: JSON.stringify(args),
    name: null,
    start_offset_beats: startOffsetBeats,
    duration_beats: durationBeats,
});

/** Eight half-second beats: scene 1 on beats 1–4, scene 2 on beats 5–8. */
const makeSource = (
    lighting: Partial<LightingSegmentShowSource["lightingData"]> = {},
): LightingSegmentShowSource => ({
    showData: {
        fps: 30,
        beats: Array.from({ length: 8 }, (_, i) => ({
            id: i + 1,
            duration: 0.5,
            position: i,
        })),
        pages: [
            { id: 0, start_beat: 1 },
            { id: 1, start_beat: 5 },
        ],
        marchers: [
            { id: 1, drill_prefix: "T", drill_order: 1 },
            { id: 2, drill_prefix: "B", drill_order: 4 },
        ],
        marcherPages: [
            { marcher_id: 1, page_id: 0, x: 0, y: 100 },
            { marcher_id: 2, page_id: 0, x: 0, y: 100 },
            { marcher_id: 1, page_id: 1, x: 1000, y: 100 },
            { marcher_id: 2, page_id: 1, x: 0, y: 100 },
        ],
    },
    lightingData: {
        scenes: [{ id: 1, start_page_id: 0, name: null }],
        groups: [{ id: 10, scene_id: 1, name: null }],
        group_marchers: [
            { id: 1, group_id: 10, marcher_id: 1, scene_id: 1 },
            { id: 2, group_id: 10, marcher_id: 2, scene_id: 1 },
        ],
        effects: [],
        effect_groups: [],
        effect_layers: [],
        ...lighting,
    },
});

describe("buildLightingSegmentShow", () => {
    it("is one off segment per performer when a scene has no effects", () => {
        const show = buildLightingSegmentShow(makeSource());

        expect(show).toEqual({
            scenes: [
                {
                    performers: [
                        {
                            performerId: 1,
                            lightingGroupId: 10,
                            drillNumber: "T1",
                            segments: [
                                {
                                    type: "solid",
                                    color: "#000000",
                                    durationMs: 4000,
                                },
                            ],
                        },
                        {
                            performerId: 2,
                            lightingGroupId: 10,
                            drillNumber: "B4",
                            segments: [
                                {
                                    type: "solid",
                                    color: "#000000",
                                    durationMs: 4000,
                                },
                            ],
                        },
                    ],
                },
            ],
        });
    });

    it("uses a null drill number when the roster has no entry", () => {
        const source = makeSource();
        source.showData.marchers = [];

        const [performer] =
            buildLightingSegmentShow(source).scenes[0]!.performers;
        expect(performer!.drillNumber).toBeNull();
    });

    it("turns solid, fade and flicker effects into one segment each", () => {
        const show = buildLightingSegmentShow(
            makeSource({
                effects: [
                    effect(1, 1, "solid", { color: "#FF0000" }, 0, 2),
                    effect(
                        2,
                        1,
                        "fade",
                        { startColor: "#ff0000", endColor: "#0000ff" },
                        2,
                        2,
                    ),
                    effect(
                        3,
                        1,
                        "flicker",
                        {
                            color: "#00ff00",
                            onMinMs: 50,
                            onMaxMs: 200,
                            offMinMs: 60,
                            offMaxMs: 180,
                        },
                        4,
                        2,
                    ),
                ],
                effect_groups: [1, 2, 3].map((id) => ({
                    id,
                    lighting_effect_id: id,
                    lighting_group_id: 10,
                })),
            }),
        );

        expect(show.scenes[0]!.performers[0]!.segments).toEqual([
            { type: "solid", color: "#ff0000", durationMs: 1000 },
            {
                type: "fade",
                fromColor: "#ff0000",
                toColor: "#0000ff",
                durationMs: 1000,
            },
            {
                type: "flicker",
                color: "#00ff00",
                onMinMs: 50,
                onMaxMs: 200,
                offMinMs: 60,
                offMaxMs: 180,
                durationMs: 1000,
            },
            { type: "solid", color: "#000000", durationMs: 1000 },
        ]);
    });

    it("resolves a wipe into a few solid stretches from the performer's position", () => {
        // Both performers are in the wipe's group, but only performer 1
        // walks through the wipe area (x 400–600).
        const show = buildLightingSegmentShow(
            makeSource({
                effects: [effect(1, 1, "wipe", { color: "#ffaa00" }, 0, 4)],
                effect_groups: [
                    { id: 1, lighting_effect_id: 1, lighting_group_id: 10 },
                ],
                effect_layers: [
                    {
                        id: 1,
                        lighting_effect_id: 1,
                        left: 400,
                        top: 0,
                        width: 200,
                        height: 200,
                    },
                ],
            }),
        );

        const [walker, stander] = show.scenes[0]!.performers;
        const lit = walker!.segments.filter((s) => s.type === "solid");

        expect(walker!.segments.length).toBeLessThanOrEqual(5);
        expect(lit.some((s) => s.color === "#ffaa00")).toBe(true);
        expect(lit.some((s) => s.color === "#000000")).toBe(true);
        expect(
            walker!.segments.reduce((total, s) => total + s.durationMs, 0),
        ).toBe(4000);
        expect(stander!.segments).toEqual([
            { type: "solid", color: "#000000", durationMs: 4000 },
        ]);
    });

    it("lights a wipe when the performer is in its area on the field", () => {
        // A page's coordinates are where performers are at the END of the
        // page. Four-second pages: the performer stands at x 0 through page
        // 1 (0–4 s), walks to x 1000 during page 2 (4–8 s), then stays. So
        // on the field they are inside the area (x 400–600) from 5.6 s.
        const source: LightingSegmentShowSource = {
            showData: {
                fps: 30,
                beats: [
                    { id: 0, duration: 0, position: 0 },
                    ...Array.from({ length: 12 }, (_, i) => ({
                        id: i + 1,
                        duration: 1,
                        position: i + 1,
                    })),
                ],
                pages: [
                    { id: 0, start_beat: 0 },
                    { id: 1, start_beat: 1 },
                    { id: 2, start_beat: 5 },
                    { id: 3, start_beat: 9 },
                ],
                marchers: [{ id: 1, drill_prefix: "T", drill_order: 1 }],
                marcherPages: [0, 0, 1000, 1000].map((x, pageId) => ({
                    marcher_id: 1,
                    page_id: pageId,
                    x,
                    y: 100,
                })),
            },
            lightingData: {
                scenes: [{ id: 1, start_page_id: 0, name: null }],
                groups: [{ id: 1, scene_id: 1, name: null }],
                group_marchers: [
                    { id: 1, group_id: 1, marcher_id: 1, scene_id: 1 },
                ],
                effects: [
                    effect(
                        1,
                        1,
                        "wipe",
                        { color: "#ff0000", directionDegrees: 0 },
                        1,
                        11,
                    ),
                ],
                effect_groups: [
                    { id: 1, lighting_effect_id: 1, lighting_group_id: 1 },
                ],
                effect_layers: [
                    {
                        id: 1,
                        lighting_effect_id: 1,
                        left: 400,
                        top: 0,
                        width: 200,
                        height: 200,
                    },
                ],
            },
        };

        const [first, lit] =
            buildLightingSegmentShow(source).scenes[0]!.performers[0]!.segments;

        expect(first).toMatchObject({ type: "solid", color: "#000000" });
        expect(lit).toMatchObject({ type: "solid", color: "#ff0000" });
        // Off until the performer walks into the area at 5.6 s.
        expect(first!.durationMs).toBeGreaterThan(5550);
        expect(first!.durationMs).toBeLessThan(5650);
    });

    it("orders scenes by where they start and ends each at the next one", () => {
        const show = buildLightingSegmentShow(
            makeSource({
                scenes: [
                    { id: 7, start_page_id: 1, name: null },
                    { id: 9, start_page_id: 0, name: null },
                ],
                groups: [
                    { id: 70, scene_id: 7, name: null },
                    { id: 90, scene_id: 9, name: null },
                ],
                group_marchers: [
                    { id: 1, group_id: 70, marcher_id: 2, scene_id: 7 },
                    { id: 2, group_id: 90, marcher_id: 1, scene_id: 9 },
                ],
            }),
        );

        expect(
            show.scenes.map((scene) => scene.performers[0]!.lightingGroupId),
        ).toEqual([90, 70]);
        expect(
            show.scenes.map(
                (scene) => scene.performers[0]!.segments[0]!.durationMs,
            ),
        ).toEqual([2000, 2000]);
    });

    it("throws when a scene points at a missing page", () => {
        expect(() =>
            buildLightingSegmentShow(
                makeSource({
                    scenes: [{ id: 1, start_page_id: 404, name: null }],
                }),
            ),
        ).toThrow("Lighting scene 1 references missing page 404");
    });
});

describe("getLightingSegmentSampleTimes", () => {
    it("includes every frame plus effect starts and ends, inside the scene", () => {
        const plan = buildLightingScenePlan([
            {
                type: "solid",
                argsJson: "{}",
                startMs: 45,
                durationMs: 5000,
                marcherIds: [1],
            },
        ]);

        expect(getLightingSegmentSampleTimes(100, 30, plan)).toEqual([
            0, 33, 45, 67, 100,
        ]);
    });
});
