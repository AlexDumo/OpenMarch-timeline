// cspell:ignore hfov
/**
 * The current venue's stage cameras (ADR 0021, fork #1518) for the Cameras
 * panel, and the edits it offers. Edits go to the editor, which writes each
 * one with history (`requestStageCameraEdit`): the editor's Undo steps back
 * through them. The window never writes the tables itself.
 */
import { useTranslate } from "@tolgee/react";
import type { StageCameraRig, StageCameraStart } from "@openmarch/core";
import {
    useStageCameraUses,
    useStageCameras,
} from "@/hooks/queries/useStageCameras";
import {
    freeName,
    MAX_STAGE_CAMERAS,
    uniqueName,
    type StageCamera,
    type StageCameraEdit,
} from "@/view3d/core/stageCameraEdits";
import { useCameraStore } from "../camera/cameraStore";
import { stageCameraFromView } from "../camera/lookThrough";
import { seatLens } from "../camera/seatLens";
import { useView3dSceneStore } from "../sceneStore";

export interface StageCameraList {
    /** This venue's stage cameras, in list order. */
    cameras: StageCamera[];
    /** The current venue, once built. */
    kitId: string | null;
    /** False until the cameras and the venue have loaded. */
    ready: boolean;
    /** How many more cameras this venue has room for. */
    room: number;
    /** The camera sequences whose shots use a camera; empty when none do. */
    usedBy: (id: number) => string[];
    /** Other venues with stage cameras, and how many each has. */
    otherVenues: { venue: string; count: number }[];
    /** Saves the view as a new stage camera; false when it couldn't. */
    newFromView: () => boolean;
    addStart: (start: StageCameraStart) => void;
    copyFrom: (venue: string) => void;
    lookThrough: (camera: StageCamera) => void;
    /** "Update camera to this view": the camera moves to the view, with its zoom, roll, lens and focus. */
    updateToView: (id: number) => void;
    rename: (id: number, name: string) => void;
    remove: (id: number) => void;
}

/** The view as a stage camera, or null before the rig mounts. */
function cameraFromView(): StageCameraRig | null {
    const store = useCameraStore.getState();
    const pose = store.currentPose();
    if (!pose) return null;
    return stageCameraFromView(pose, {
        focus: store.focus,
        // It keeps the lens the view shows through
        eyeWidthDeg: store.eyeLensShown() ? seatLens.hfovDeg : undefined,
    });
}

const request = (edit: StageCameraEdit) =>
    window.view3d.requestStageCameraEdit(edit);

export function useStageCameraList(): StageCameraList {
    const { t } = useTranslate();
    const { data: all } = useStageCameras();
    const { data: uses } = useStageCameraUses();
    const kitId = useView3dSceneStore((s) => s.kitId);
    const ready = !!all && !!kitId;
    const cameras = all?.filter((camera) => camera.venue === kitId) ?? [];
    const names = cameras.map((camera) => camera.name);
    const room = Math.max(0, MAX_STAGE_CAMERAS - cameras.length);

    const counts = new Map<string, number>();
    for (const camera of all ?? [])
        if (camera.venue !== kitId)
            counts.set(camera.venue, (counts.get(camera.venue) ?? 0) + 1);
    const otherVenues = [...counts].map(([venue, count]) => ({
        venue,
        count,
    }));

    const create = (name: string, camera: StageCameraRig) => {
        if (!kitId || room === 0) return false;
        request({ kind: "create", venue: kitId, cameras: [{ name, camera }] });
        return true;
    };

    return {
        cameras,
        kitId,
        ready,
        room,
        usedBy: (id) => uses?.get(id) ?? [],
        otherVenues,
        newFromView: () => {
            const camera = cameraFromView();
            if (!camera) return false;
            return create(
                freeName(names, (n) => t("view3d.stageCameras.newName", { n })),
                camera,
            );
        },
        addStart: (start) => {
            create(
                uniqueName(
                    t(`view3d.stageCameras.start.${start.id}`),
                    names,
                    (name, n) =>
                        t("view3d.stageCameras.numberedName", { name, n }),
                ),
                start.camera,
            );
        },
        copyFrom: (venue) => {
            if (kitId) request({ kind: "copyVenue", from: venue, to: kitId });
        },
        lookThrough: (camera) =>
            useCameraStore.getState().lookThrough(camera.id, camera.camera),
        updateToView: (id) => {
            const camera = cameraFromView();
            if (!camera) return;
            request({ kind: "setRig", id, camera });
            // The view is where the camera now is
            useCameraStore.setState({ lookingThrough: id });
        },
        rename: (id, name) => request({ kind: "rename", id, name }),
        remove: (id) => request({ kind: "delete", id }),
    };
}
