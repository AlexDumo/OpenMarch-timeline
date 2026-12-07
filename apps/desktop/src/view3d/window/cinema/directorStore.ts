/**
 * "Play Cameras lane" (fork #1519): while it is on, the 3D View cuts between its own cameras as the
 * timeline's camera lane says, locked to show time. The camera at show time t is the camera of the
 * last cut at or before t (`cutAt`), so playing and scrubbing agree. `CameraRig.tsx` reads
 * {@link laneCutAt} every drawn frame and puts the view on that camera at once, following a
 * performer as the camera does when chosen. A cut whose camera the venue no longer has plays
 * {@link wideShotPose}.
 *
 * The viewer always wins: choosing a camera, saving the view, or any drag, scroll or pick turns it
 * off, and the camera stays where it was. The lane's own camera changes don't count
 * ({@link whileLaneCuts}).
 */
import { create } from "zustand";
import {
    cameraAt,
    cutAt,
    UNRESOLVED_CAMERA_SHOT,
    type CameraPose,
    type CinemaContext,
    type CinemaShot,
} from "@openmarch/core";
import { cameraLaneAvailable } from "@/cameraLane/available";
import type { TimedCut } from "@/cameraLane/cameraLaneModel";
import { useCameraStore } from "../camera/cameraStore";

export interface DirectorState {
    /** Whether the camera lane has the camera. */
    directing: boolean;
    /** The lane's cuts in show time, in order. */
    cuts: readonly TimedCut[];
    /** Turning it on leaves no camera selected and ends pick-a-seat. Off while there are no cuts. */
    setDirecting(on: boolean): void;
    setCuts(cuts: readonly TimedCut[]): void;
}

export const useDirectorStore = create<DirectorState>()((set, get) => ({
    directing: false,
    cuts: [],
    setDirecting: (on) => {
        if (on && get().cuts.length === 0) return;
        if (get().directing === on) return;
        if (on) {
            const camera = useCameraStore.getState();
            if (camera.activeCameraId !== null) camera._setActive(null);
            if (camera.pickMode) camera.setPickMode(false);
        }
        set({ directing: on });
    },
    // The last cut deleted turns it off
    setCuts: (cuts) =>
        set(cuts.length === 0 ? { cuts, directing: false } : { cuts }),
}));

let laneCutting = 0;

/**
 * Runs `cut`, the lane putting the view on a camera: the camera store and the follow see it as the
 * viewer's choice would be, but it doesn't turn the lane off, and a follow starts at once.
 */
export function whileLaneCuts(cut: () => void): void {
    laneCutting++;
    try {
        cut();
    } finally {
        laneCutting--;
    }
}

/** True while the lane is putting the view on a camera ({@link whileLaneCuts}). */
export const isLaneCutting = (): boolean => laneCutting > 0;

// Choosing a camera (the menu, keys 1–9) or saving the view as one takes the
// camera back from the lane.
useCameraStore.subscribe((state, prev) => {
    if (!useDirectorStore.getState().directing || isLaneCutting()) return;
    const chose = state._request !== null && state._request !== prev._request;
    const marked =
        state.activeCameraId !== null &&
        state.activeCameraId !== prev.activeCameraId;
    if (chose || marked) useDirectorStore.getState().setDirecting(false);
});

/** Whether "Play Cameras lane" is offered: where the camera lane is (dev and lab builds). */
export const directorAvailable = cameraLaneAvailable;

/** Turns "Play Cameras lane" on or off, where it is offered and the lane has cuts. */
export function toggleDirector(): void {
    if (!directorAvailable()) return;
    const { directing, setDirecting } = useDirectorStore.getState();
    setDirecting(!directing);
}

/** The cut the lane plays at show time `ms`, or null while it is off. */
export function laneCutAt(ms: number): TimedCut | null {
    const { directing, cuts } = useDirectorStore.getState();
    if (!directing) return null;
    return cutAt(ms, cuts);
}

const WIDE_SHOT: CinemaShot = {
    id: "missing-camera",
    startMs: 0,
    ...UNRESOLVED_CAMERA_SHOT,
    move: "hold",
    transition: "cut",
};

/**
 * What a cut on a missing camera shows at show time `ms`: the whole band, wide, from the press box
 * (ADR 0021 D-8). It follows the band as it moves.
 */
export function wideShotPose(ms: number, ctx: CinemaContext): CameraPose {
    return cameraAt(ms, [WIDE_SHOT], ctx).pose;
}
