import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3, type Vector3Tuple } from "three";
import {
    MIN_WIDTH,
    PERFORMER_MARGIN,
    framedPose,
    framing,
    openingBox,
    openingPose,
    performerRect,
    type FieldBox,
    type GroundRect,
} from "../openingView";
import type { ViewPose } from "@/view3d/core/cameraList";

const YARD = 0.9144;
/** A football field between the goal lines, front sideline at z = 0. */
const FIELD_RECT: GroundRect = {
    minX: -45.72,
    maxX: 45.72,
    minZ: -48.77,
    maxZ: 0,
};
const FIELD: FieldBox = openingBox(FIELD_RECT, null);
/** The press box 70 m in front of the front sideline and 22 m up. */
const PRESS_BOX: Vector3Tuple = [0, 22, 70];

/** Where `points` land in the picture `pose` draws. */
function extent(pose: ViewPose, aspect: number, points: Vector3[]) {
    const camera = new PerspectiveCamera(pose.fovDeg, aspect, 0.1, 5000);
    camera.position.set(...pose.position);
    camera.lookAt(...pose.target);
    camera.updateMatrixWorld();
    const ndc = points.map((p) => p.clone().project(camera));
    return {
        minX: Math.min(...ndc.map((v) => v.x)),
        maxX: Math.max(...ndc.map((v) => v.x)),
        minY: Math.min(...ndc.map((v) => v.y)),
        maxY: Math.max(...ndc.map((v) => v.y)),
    };
}

function corners(box: FieldBox, width = box.width) {
    const [cx, , cz] = box.center;
    const hx = width / 2;
    const hz = box.depth / 2;
    return [-hx, hx].flatMap((x) =>
        [-hz, hz].map((z) => new Vector3(cx + x, 0, cz + z)),
    );
}

describe("openingBox", () => {
    it("frames the whole field without performers", () => {
        expect(FIELD.width).toBeCloseTo(91.44);
        expect(FIELD.depth).toBeCloseTo(48.77);
        expect(FIELD.center[2]).toBeCloseTo(-24.385);
    });

    it("narrows to the performers plus a margin, sideline to sideline", () => {
        const box = openingBox(FIELD_RECT, {
            minX: -30,
            maxX: 20,
            minZ: -30,
            maxZ: -10,
        });
        expect(box.width).toBeCloseTo(50 + 2 * PERFORMER_MARGIN);
        expect(box.center[0]).toBeCloseTo(-5);
        expect(box.depth).toBeCloseTo(48.77);
    });

    it("never frames less than 40 yards, kept on the field", () => {
        const middle = openingBox(FIELD_RECT, {
            minX: -2,
            maxX: 2,
            minZ: -20,
            maxZ: -18,
        });
        expect(middle.width).toBeCloseTo(MIN_WIDTH);
        expect(middle.width).toBeCloseTo(40 * YARD);
        expect(middle.center[0]).toBeCloseTo(0);
        // A block on the goal line slides back over the field
        const end = openingBox(FIELD_RECT, {
            minX: 40,
            maxX: 45,
            minZ: -20,
            maxZ: -18,
        });
        expect(end.width).toBeCloseTo(MIN_WIDTH);
        expect(end.center[0] + end.width / 2).toBeCloseTo(FIELD_RECT.maxX);
    });

    it("reaches past a sideline for performers beyond it", () => {
        const box = openingBox(FIELD_RECT, {
            minX: -10,
            maxX: 10,
            minZ: -20,
            maxZ: 5,
        });
        expect(box.center[2] + box.depth / 2).toBeCloseTo(5 + PERFORMER_MARGIN);
    });
});

describe("performerRect", () => {
    it("holds where performers stand over every time sampled", () => {
        const at: Record<number, [number, number][]> = {
            0: [
                [0, -10],
                [5, -12],
            ],
            1000: [
                [-20, -30],
                [8, -5],
            ],
        };
        const rect = performerRect([0, 1000], (ms, visit) =>
            at[ms].forEach(([x, z]) => visit(x, z)),
        );
        expect(rect).toEqual({ minX: -20, maxX: 8, minZ: -30, maxZ: -5 });
    });

    it("leaves out a rare stray", () => {
        const times = Array.from({ length: 100 }, (_, i) => i);
        const rect = performerRect(times, (ms, visit) => {
            visit(ms === 50 ? 80 : 0, -10);
            visit(10, -10);
        });
        expect(rect?.maxX).toBe(10);
    });

    it("is null without positions", () => {
        expect(performerRect([0, 1], () => {})).toBeNull();
        expect(performerRect([0], (_, visit) => visit(NaN, 0))).toBeNull();
    });
});

describe("openingPose", () => {
    it("looks from the press box side at about its angle in a wide frame, the box above the controls", () => {
        const aspect = 16 / 9;
        const box = openingBox(FIELD_RECT, {
            minX: -25,
            maxX: 25,
            minZ: -35,
            maxZ: -10,
        });
        const pose = openingPose(box, PRESS_BOX, { aspect, bottomInset: 0.1 });
        // In front of the press box, above the field on its side
        expect(pose.position[2]).toBeGreaterThan(0);
        expect(pose.position[2]).toBeLessThan(PRESS_BOX[2]);
        const run = Math.hypot(
            pose.position[0] - box.center[0],
            pose.position[2] - box.center[2],
        );
        const elevation =
            (Math.atan2(pose.position[1] - pose.target[1], run) * 180) /
            Math.PI;
        expect(elevation).toBeGreaterThan(20);
        expect(elevation).toBeLessThan(40);
        const e = extent(pose, aspect, corners(box));
        expect(e.minX).toBeGreaterThan(-1);
        expect(e.maxX).toBeLessThan(1);
        // The box spans the picture: nearly edge to edge
        expect(e.maxX - e.minX).toBeGreaterThan(1.8);
        // Above the controls, which cover the bottom 10%
        expect(e.minY).toBeGreaterThan(-0.8);
        expect(e.maxY).toBeLessThan(1);
    });

    it("stays in front of the press box for a box as wide as the field", () => {
        const pose = openingPose(FIELD, PRESS_BOX, {
            aspect: 16 / 9,
            bottomInset: 0.1,
        });
        expect(pose.position[2]).toBeLessThanOrEqual(PRESS_BOX[2]);
        const e = extent(pose, 16 / 9, corners(FIELD));
        expect(e.minX).toBeGreaterThan(-1);
        expect(e.maxX).toBeLessThan(1);
    });

    it("looks down from high over the press box side in an upright frame", () => {
        const aspect = 390 / 844;
        const pose = openingPose(FIELD, PRESS_BOX, {
            aspect,
            bottomInset: 0.06,
        });
        expect(pose.position[2]).toBeGreaterThan(FIELD.center[2]);
        expect(pose.position[1]).toBeGreaterThan(PRESS_BOX[1]);
        // The middle of the field fits across
        const e = extent(pose, aspect, corners(FIELD, FIELD.width * 0.8));
        expect(e.minX).toBeGreaterThan(-1);
        expect(e.maxX).toBeLessThan(1);
        expect(e.minY).toBeGreaterThan(-0.88);
    });

    it("frames from the front without a seat", () => {
        const pose = openingPose(FIELD, null, {
            aspect: 4 / 3,
            bottomInset: 0,
        });
        expect(pose.position[2]).toBeGreaterThan(FIELD.center[2]);
        const e = extent(pose, 4 / 3, corners(FIELD));
        expect(e.minX).toBeGreaterThan(-1);
        expect(e.maxX).toBeLessThan(1);
        expect(e.minY).toBeGreaterThan(-1);
        expect(e.maxY).toBeLessThan(1);
    });
});

describe("framing", () => {
    it("looks down more steeply the narrower the frame", () => {
        const wide = framing(16 / 9).elevationDeg;
        const phone = framing(4 / 3).elevationDeg;
        const upright = framing(390 / 844).elevationDeg;
        expect(wide).toBeLessThan(phone);
        expect(phone).toBeLessThan(upright);
    });
});

describe("framedPose", () => {
    it("frames from the side it is asked to", () => {
        const pose = framedPose(FIELD, {
            aspect: 1,
            bottomInset: 0,
            toward: [1, 0, 0],
            elevationDeg: 40,
            fovDeg: 45,
        });
        expect(pose.position[0]).toBeGreaterThan(50);
        expect(Math.abs(pose.position[2] - FIELD.center[2])).toBeLessThan(1);
    });
});
