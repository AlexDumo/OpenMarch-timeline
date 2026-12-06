/**
 * Stage cameras (ADR 0021) as the 3D View's camera rig sees them, and back:
 * looking through one flies to it as to a saved view, and "New stage camera
 * from this view" or "Update camera to this view" copies the view into one.
 */
import type { CameraPose, StageCameraRig } from "@openmarch/core";
import type { CameraSeat } from "@/view3d/core/types";
import {
    clampEyeWidth,
    normalizeRoll,
    type CameraFocus,
    type ViewPose,
} from "@/view3d/core/cameraList";

/** The id a looked-through stage camera has as a seat; no listed camera uses it. */
export const lookThroughSeatId = (id: number) => `stage:${id}`;

/** Stage camera `id`'s pose as a seat the rig can fly to, with its roll, lens and focus. */
export function lookThroughSeat(id: number, pose: CameraPose): CameraSeat {
    return {
        id: lookThroughSeatId(id),
        labelKey: "",
        kind: "saved",
        position: [...pose.position],
        target: [...pose.target],
        fovDeg: pose.fovDeg,
        ...(pose.rollDeg ? { rollDeg: pose.rollDeg } : {}),
        ...(pose.lens ? { lens: pose.lens } : {}),
        ...(pose.eyeWidthDeg ? { eyeWidthDeg: pose.eyeWidthDeg } : {}),
        ...(pose.focus ? { focus: structuredClone(pose.focus) } : {}),
    };
}

/** Millimeters and hundredths of a degree are plenty, and keep the stored JSON short. */
const mm = (v: number) => Math.round(v * 1000) / 1000;
const hundredths = (v: number) => Math.round(v * 100) / 100;

/**
 * The view as a stage camera: a fixed pose with its zoom, roll, lens and
 * focus, all kept (ADR 0021 D-9). Who the view follows isn't: a shot aims at
 * a performer instead.
 *
 * @param eyeWidthDeg - how wide the Human eye lens sees now, when the view is drawn through it
 */
export function stageCameraFromView(
    pose: ViewPose,
    { focus, eyeWidthDeg }: { focus: CameraFocus | null; eyeWidthDeg?: number },
): StageCameraRig {
    const roll = normalizeRoll(pose.rollDeg ?? 0);
    const out: CameraPose = {
        position: [
            mm(pose.position[0]),
            mm(pose.position[1]),
            mm(pose.position[2]),
        ],
        target: [mm(pose.target[0]), mm(pose.target[1]), mm(pose.target[2])],
        fovDeg: hundredths(pose.fovDeg),
    };
    if (roll !== 0) out.rollDeg = roll;
    if (eyeWidthDeg !== undefined) {
        out.lens = "eye";
        out.eyeWidthDeg = clampEyeWidth(eyeWidthDeg);
    }
    if (focus) out.focus = structuredClone(focus);
    return { rig: { kind: "pose", pose: out } };
}
