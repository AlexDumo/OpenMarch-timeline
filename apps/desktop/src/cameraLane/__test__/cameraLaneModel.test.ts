// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    cameraLaneBars,
    cutsLosingCamera,
    cutsPerCamera,
    timedCuts,
    withCutMoved,
} from "../cameraLaneModel";

const cuts = [
    { id: 1, beatId: 30, cameraId: "pressBox" },
    { id: 2, beatId: 10, cameraId: "view-1" },
    { id: 3, beatId: 50, cameraId: "gone" },
];
const specOf = new Map([
    [10, 2],
    [30, 6],
    [50, 9],
]);
const cameras = [
    { id: "pressBox", name: "Press box" },
    { id: "view-1", name: "Drum major" },
];

describe("cameraLaneBars", () => {
    it("runs each cut to the next one, the last to the show's end, named for its camera", () => {
        expect(
            cameraLaneBars({ cuts, specOf, beatCount: 12, cameras }).map(
                (b) => [b.cutId, b.from, b.to, b.name, b.missing],
            ),
        ).toEqual([
            [2, 2, 6, "Drum major", false],
            [1, 6, 9, "Press box", false],
            [3, 9, 12, null, true],
        ]);
    });

    it("marks nothing missing while the venue's cameras load", () => {
        expect(
            cameraLaneBars({ cuts, specOf, beatCount: 12, cameras: null }).some(
                (b) => b.missing,
            ),
        ).toBe(false);
    });
});

describe("withCutMoved", () => {
    it("moves a cut, and the one moved wins where it lands", () => {
        expect(withCutMoved(cuts, 2, 30)).toEqual([
            { id: 2, beatId: 30, cameraId: "view-1" },
            { id: 3, beatId: 50, cameraId: "gone" },
        ]);
    });
});

describe("timedCuts", () => {
    it("puts the cuts in show time, in order, and drops unknown beats", () => {
        expect(
            timedCuts(
                [...cuts, { id: 4, beatId: 99, cameraId: "x" }],
                [
                    { id: 10, timestamp: 1 },
                    { id: 30, timestamp: 3 },
                    { id: 50, timestamp: 5.5 },
                ],
            ),
        ).toEqual([
            { cutId: 2, startMs: 1000, cameraId: "view-1" },
            { cutId: 1, startMs: 3000, cameraId: "pressBox" },
            { cutId: 3, startMs: 5500, cameraId: "gone" },
        ]);
    });
});

describe("the Cameras panel's guard", () => {
    it("counts cuts per camera", () => {
        expect(
            cutsPerCamera([...cuts, { id: 4, beatId: 70, cameraId: "view-1" }]),
        ).toEqual(
            new Map([
                ["pressBox", 1],
                ["view-1", 2],
                ["gone", 1],
            ]),
        );
    });

    it("counts only cuts on cameras a change takes away, not ones already missing", () => {
        expect(cutsLosingCamera(cuts, cameras, [cameras[0]!])).toBe(1);
        expect(cutsLosingCamera(cuts, cameras, cameras)).toBe(0);
    });
});
