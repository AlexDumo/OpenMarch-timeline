/**
 * Whether the camera lane is offered (fork #1519): the timeline's Cameras lane in the editor and
 * "Play Cameras lane" in the 3D View's camera menu. Both windows ask the same question.
 */
import { webChannel } from "@/utilities/webBuild";

/** The setting that shows the camera lane outside dev and lab builds: "1" is on. */
export const CAMERA_LANE_STORAGE_KEY = "view3d.director";

/**
 * True in dev builds and lab test builds, or when the {@link CAMERA_LANE_STORAGE_KEY} setting is
 * "1". The flag goes away when the camera lane ships.
 */
export function cameraLaneAvailable(): boolean {
    if (import.meta.env.DEV || webChannel === "lab") return true;
    try {
        return localStorage.getItem(CAMERA_LANE_STORAGE_KEY) === "1";
    } catch {
        return false;
    }
}
