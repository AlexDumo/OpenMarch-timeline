import { describe, expect, it } from "vitest";
import { buildIlluminantSegmentScenes } from "../illuminantExport";
import {
    illuminantExportTooLargeMessage,
    MAX_ILLUMINANT_EXPORT_BYTES,
} from "../illuminantExportLimits";

describe("buildIlluminantSegmentScenes", () => {
    it("sends timed segments per performer, with no tables or positions", () => {
        const scenes = buildIlluminantSegmentScenes({
            beats: [
                { id: 1, duration: 0.5, position: 0 },
                { id: 2, duration: 0.5, position: 1 },
            ],
            pages: [{ id: 0, start_beat: 1 }],
            marchers: [{ id: 7, drill_prefix: "T", drill_order: 2 }],
            marcherPages: [{ marcher_id: 7, page_id: 0, x: 10, y: 20 }],
            pathways: [],
            lightingData: {
                scenes: [{ id: 1, start_page_id: 0, name: "Opener" }],
                groups: [{ id: 3, scene_id: 1, name: "Trumpets" }],
                group_marchers: [
                    { id: 1, group_id: 3, marcher_id: 7, scene_id: 1 },
                ],
                effects: [
                    {
                        id: 1,
                        scene_id: 1,
                        type: "solid",
                        args: JSON.stringify({ color: "#00ffff" }),
                        name: null,
                        start_offset_beats: 0,
                        duration_beats: 1,
                    },
                ],
                effect_groups: [
                    { id: 1, lighting_effect_id: 1, lighting_group_id: 3 },
                ],
                effect_layers: [],
            },
        });

        expect(scenes).toEqual([
            {
                performers: [
                    {
                        performerId: 7,
                        lightingGroupId: 3,
                        drillNumber: "T2",
                        segments: [
                            {
                                type: "solid",
                                color: "#00ffff",
                                durationMs: 500,
                            },
                            {
                                type: "solid",
                                color: "#000000",
                                durationMs: 500,
                            },
                        ],
                    },
                ],
            },
        ]);
    });
});

describe("illuminantExportTooLargeMessage", () => {
    it("allows an upload at the limit", () => {
        expect(
            illuminantExportTooLargeMessage(MAX_ILLUMINANT_EXPORT_BYTES),
        ).toBeNull();
    });

    it("says how big the upload is and what the limit is", () => {
        expect(illuminantExportTooLargeMessage(30 * 1024 * 1024)).toBe(
            "This show's lighting export is 30.0 MB, over the 25.0 MB limit. " +
                "Shorten or remove some lighting effects and try again.",
        );
    });
});
