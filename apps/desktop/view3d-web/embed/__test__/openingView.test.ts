import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3, type Vector3Tuple } from "three";
import {
    MAX_SEAT_FOV_DEG,
    framedPose,
    openingPose,
    type FieldBox,
} from "../openingView";
import type { ViewPose } from "@/view3d/core/cameraList";

/** A football field in front of the origin, the press box 70 m back and 22 m up. */
const FIELD: FieldBox = { center: [0, 0, -21], width: 110, depth: 42 };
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

function corners(box: FieldBox, share = 1) {
    const [cx, , cz] = box.center;
    const hx = (box.width * share) / 2;
    const hz = box.depth / 2;
    return [-hx, hx].flatMap((x) =>
        [-hz, hz].map((z) => new Vector3(cx + x, 0, cz + z)),
    );
}

describe("openingPose", () => {
    it("aims from the press box in a wide frame, field above the controls", () => {
        const aspect = 16 / 9;
        const pose = openingPose(FIELD, PRESS_BOX, {
            aspect,
            bottomInset: 0.1,
        });
        expect(pose.position).toEqual(PRESS_BOX);
        expect(pose.fovDeg).toBeGreaterThanOrEqual(45);
        expect(pose.fovDeg).toBeLessThanOrEqual(MAX_SEAT_FOV_DEG);
        const e = extent(pose, aspect, corners(FIELD));
        expect(e.minX).toBeGreaterThan(-1);
        expect(e.maxX).toBeLessThan(1);
        // Above the controls, which cover the bottom 10%
        expect(e.minY).toBeGreaterThan(-0.8);
        expect(e.maxY).toBeLessThan(1);
    });

    it("looks down from high over the press box side in an upright frame", () => {
        const aspect = 390 / 844;
        const pose = openingPose(FIELD, PRESS_BOX, {
            aspect,
            bottomInset: 0.12,
        });
        expect(pose.position).not.toEqual(PRESS_BOX);
        // Over the press box side, well above it
        expect(pose.position[2]).toBeGreaterThan(FIELD.center[2]);
        expect(pose.position[1]).toBeGreaterThan(PRESS_BOX[1]);
        // The middle of the field fits across
        const e = extent(pose, aspect, corners(FIELD, 0.6));
        expect(e.minX).toBeGreaterThan(-1);
        expect(e.maxX).toBeLessThan(1);
        expect(e.minY).toBeGreaterThan(-0.76);
    });

    it("frames from the front without a seat", () => {
        const pose = openingPose(FIELD, null, {
            aspect: 16 / 9,
            bottomInset: 0,
        });
        expect(pose.position[2]).toBeGreaterThan(FIELD.center[2]);
        const e = extent(pose, 16 / 9, corners(FIELD));
        expect(e.minX).toBeGreaterThan(-1);
        expect(e.maxX).toBeLessThan(1);
        expect(e.minY).toBeGreaterThan(-1);
        expect(e.maxY).toBeLessThan(1);
    });
});

describe("framedPose", () => {
    it("frames from the side it is asked to", () => {
        const pose = framedPose(FIELD, {
            aspect: 1,
            bottomInset: 0,
            toward: [1, 0, 0],
        });
        expect(pose.position[0]).toBeGreaterThan(50);
        expect(Math.abs(pose.position[2] - FIELD.center[2])).toBeLessThan(1);
    });
});
