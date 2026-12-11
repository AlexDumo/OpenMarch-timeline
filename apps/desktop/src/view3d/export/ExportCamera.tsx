// cspell:words hfov
/**
 * The camera of a 3D video export (fork #1522): what the 3D View's `CameraRig` does for the
 * Director cameras lane, as a pure function of show time, with no input, easing or wall clock.
 * Each frame puts the camera on the lane's cut at that time (or one camera throughout), and plays
 * its transition: a smooth move blends the two poses, a crossfade draws the incoming camera over
 * the outgoing one (`TransitionDraw`), a dip goes through black. Before the first cut the first
 * cut's camera shows; a cut whose camera is missing shows the wide shot.
 */
import { useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import type { PerspectiveCamera } from "three";
import { cutAt } from "@openmarch/core";
import { transitionAt, type TimedCut } from "@/cameraLane/cameraLaneModel";
import { cameraLens } from "@/view3d/core/cameraList";
import type { CameraSeat } from "@/view3d/core/types";
import { useView3dSyncStore } from "@/view3d/sync/view3dSyncStore";
import { useView3dSceneStore } from "../window/sceneStore";
import { useCameraStore } from "../window/camera/cameraStore";
import { seatLens } from "../window/camera/seatLens";
import { easeInOutCubic } from "../window/camera/rigMath";
import { clearCrowdAround, sitOptions } from "../window/camera/CameraRig";
import {
    blendPoses,
    transitionPose,
    type TransitionPose,
} from "../window/cinema/transitionPose";
import { setPictureTransition } from "../window/cinema/pictureTransition";
import { useCinemaContext } from "../window/cinema/subjectPoints";

/** What the export films: the lane's cuts, or one camera throughout. */
export type ExportShot =
    | { readonly kind: "cuts"; readonly cuts: readonly TimedCut[] }
    | { readonly kind: "camera"; readonly cameraId: string };

/** Puts `camera` at `pose`: position, aim, field of view and roll. */
export function placeAtPose(camera: PerspectiveCamera, pose: TransitionPose) {
    camera.position.set(...pose.position);
    camera.up.set(0, 1, 0);
    camera.lookAt(...pose.target);
    if (pose.rollDeg !== 0) camera.rotateZ((-pose.rollDeg * Math.PI) / 180);
    if (camera.fov !== pose.fovDeg) {
        camera.fov = pose.fovDeg;
        camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
}

/** The cut the lane shows at `ms`: before the first cut, the first. */
function shownCut(cuts: readonly TimedCut[], ms: number): TimedCut | null {
    return cutAt(ms, cuts) ?? cuts[0] ?? null;
}

export default function ExportCamera({ shot }: { shot: ExportShot }) {
    const camera = useThree((s) => s.camera) as PerspectiveCamera;
    const size = useThree((s) => s.size);
    const ctx = useCinemaContext(size.width / Math.max(1, size.height));
    // The camera whose lens is on: changes once per cut, as the lane's does
    const lensFor = useRef<string | null | undefined>(undefined);

    /** Puts the lens and focus on `seat`'s, at once, as a cut does in the 3D View. */
    const lensOn = (seat: CameraSeat | undefined, key: string | null) => {
        if (lensFor.current === key) return;
        lensFor.current = key;
        const store = useCameraStore.getState();
        const eye = !!seat && cameraLens(seat) === "eye";
        if (eye !== store.eyeLens) seatLens.snap = true;
        store._setEyeLens(eye);
        if (seat) seatLens.hfovDeg = sitOptions(seat).widthDeg;
        store._setFocus(seat?.focus ?? null);
        // A camera in the stands sees past the people around its seat, as it does when chosen
        if (seat && !seat.follow) clearCrowdAround(seatPosition(seat));
    };

    // Before the scene's own frame work, so `kit.onFrame` (roof hiding) sees this frame's camera
    useFrame(() => {
        const ms = useView3dSyncStore.getState().showMs();
        const cameras = useView3dSceneStore.getState().cameras;
        const seatOf = (id: string | null) => cameras.find((c) => c.id === id);
        const poseOf = (id: string | null) =>
            transitionPose(id, cameras, ms, ctx);

        if (shot.kind === "camera") {
            setPictureTransition(null);
            lensOn(seatOf(shot.cameraId), shot.cameraId);
            const pose = poseOf(shot.cameraId);
            if (pose) placeAtPose(camera, pose);
            return;
        }

        const transition = transitionAt(shot.cuts, ms);
        if (transition?.transition === "smooth") {
            const from = poseOf(transition.from.cameraId);
            const to = poseOf(transition.to.cameraId);
            if (from && to) {
                setPictureTransition(null);
                lensOn(
                    seatOf(transition.to.cameraId),
                    `cut:${transition.to.cutId}`,
                );
                placeAtPose(
                    camera,
                    blendPoses(from, to, easeInOutCubic(transition.t)),
                );
                return;
            }
        }
        let onCut: TimedCut | null = null;
        if (transition?.transition === "dip") {
            const t = transition.t;
            onCut = t >= 0.5 ? transition.to : transition.from;
            setPictureTransition({
                kind: "dip",
                amount: 1 - Math.abs(2 * t - 1),
            });
        } else if (transition?.transition === "crossfade") {
            onCut = transition.from;
            const pose = poseOf(transition.to.cameraId);
            const incoming = seatOf(transition.to.cameraId);
            setPictureTransition(
                pose && {
                    kind: "crossfade",
                    amount: transition.t,
                    pose,
                    eyeWidthDeg:
                        incoming &&
                        cameraLens(incoming) === "eye" &&
                        useCameraStore.getState().eyeLensDrawable
                            ? sitOptions(incoming).widthDeg
                            : null,
                },
            );
        } else setPictureTransition(null);

        const cut = onCut ?? shownCut(shot.cuts, ms);
        if (!cut) return;
        lensOn(seatOf(cut.cameraId), `cut:${cut.cutId}`);
        // A missing camera's cut is the wide shot (`transitionPose` gives it)
        const pose = poseOf(cut.cameraId);
        if (pose) placeAtPose(camera, pose);
    }, -1);

    return null;
}

/** Where a seated camera stands. */
function seatPosition(seat: CameraSeat): [number, number, number] {
    return [...seat.position] as [number, number, number];
}
