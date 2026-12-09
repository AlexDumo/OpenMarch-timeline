/**
 * What Director Mode's camera list and the cameras on the field share (fork #1519): the venue's
 * cameras, which is on air, which is looked through, and what a click does.
 *
 * - Paused, a click looks through the camera in the 3D View (or stops looking, clicked again).
 *   Nothing is written. **Cut here** adds the cut at the playhead.
 * - Playing, a click cuts to the camera on the count playing now, like a live TV switcher.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { useDatabaseReady } from "@/hooks/useDatabaseReady";
import {
    cameraCutsQueryOptions,
    editCameraCutsMutationOptions,
} from "@/hooks/queries/useCameraCuts";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { playheadCueBeat } from "@/cues/useCueCommands";
import { getLivePlaybackPosition } from "@/components/timeline/audio/AudioPlayer";
import {
    cameraOnAir,
    cutsPerCamera,
    liveCutBeat,
    timedCuts,
} from "./cameraLaneModel";
import { useVenueCameraNames, type LaneCamera } from "./useVenueCameraNames";
import { useDirectorModeStore } from "./directorModeStore";

export interface DirectorCameras {
    /** The venue's cameras, or null while they load */
    readonly cameras: readonly LaneCamera[] | null;
    /** The camera the lane has on air now (at the playhead, or playing) */
    readonly onAir: string | null;
    /** The camera looked through while paused */
    readonly look: string | null;
    readonly isPlaying: boolean;
    /** How many cuts show each camera */
    readonly cutCounts: ReadonlyMap<string, number>;
    /** Why Cut here can't add a cut now, or null */
    readonly cutHereReason: string | null;
    /** A click on a camera: look through it (paused) or cut to it (playing) */
    readonly pick: (cameraId: string) => void;
    /** Adds a cut to the camera at the playhead (paused) or the count playing */
    readonly cutTo: (cameraId: string) => void;
}

export function useDirectorCameras(): DirectorCameras {
    const { t } = useTranslate();
    const queryClient = useQueryClient();
    const { mutate: edit } = useMutation(
        editCameraCutsMutationOptions(queryClient),
    );
    const venue = useVenueCameraNames(true);
    const ready = useDatabaseReady();
    const { data: cuts } = useQuery({
        ...cameraCutsQueryOptions(),
        enabled: ready,
    });
    const beats = useTimingObjects()?.beats;
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    const playheadBeat = useTimelineSelectionStore((s) => s.playheadBeat);
    const look = useDirectorModeStore((s) => s.look);

    const timed = useMemo(
        () => timedCuts(cuts ?? [], beats ?? []),
        [cuts, beats],
    );
    const timedRef = useRef(timed);
    timedRef.current = timed;
    // While the show plays, the camera on air follows it; a frame's check sets state only on a change
    const [liveOnAir, setLiveOnAir] = useState<string | null>(null);
    useEffect(() => {
        if (!isPlaying) return;
        let frame = 0;
        const tick = () => {
            setLiveOnAir(
                cameraOnAir(timedRef.current, getLivePlaybackPosition() * 1000),
            );
            frame = requestAnimationFrame(tick);
        };
        tick();
        return () => cancelAnimationFrame(frame);
    }, [isPlaying]);
    const restingMs = beats?.length
        ? (beats[
              Math.min(beats.length - 1, Math.max(0, Math.round(playheadBeat)))
          ]?.timestamp ?? 0) * 1000
        : 0;
    const onAir = isPlaying ? liveOnAir : cameraOnAir(timed, restingMs);
    const cutCounts = useMemo(() => cutsPerCamera(cuts ?? []), [cuts]);
    const atPlayhead = beats ? playheadCueBeat(beats, playheadBeat) : null;
    const cutHereReason =
        !isPlaying && !atPlayhead ? t("cameraLane.reason.noCount") : null;

    const cutTo = (cameraId: string) => {
        if (!beats) return;
        const beat = useTimelineSelectionStore.getState();
        const at = isPlaying
            ? liveCutBeat(beats, getLivePlaybackPosition())
            : playheadCueBeat(beats, beat.playheadBeat);
        if (!at) return;
        // The cut puts the camera on air: no need to keep looking through it
        useDirectorModeStore.getState().setLook(null);
        const there = cuts?.find((cut) => cut.beatId === at.id);
        // Already showing it: nothing to cut
        if (there ? there.cameraId === cameraId : onAir === cameraId) return;
        edit({ kind: "add", beatId: at.id, cameraId });
    };

    const pick = (cameraId: string) => {
        if (isPlaying) {
            cutTo(cameraId);
            return;
        }
        const store = useDirectorModeStore.getState();
        store.setLook(store.look === cameraId ? null : cameraId);
    };

    return {
        cameras: venue.cameras,
        onAir,
        look: isPlaying ? null : look,
        isPlaying,
        cutCounts,
        cutHereReason,
        pick,
        cutTo,
    };
}

/**
 * Ends a look-through when the playhead moves or the show plays: the 3D View goes back to the
 * lane's camera there.
 */
export function useLookEndsOnMove() {
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    const playheadBeat = useTimelineSelectionStore((s) => s.playheadBeat);
    useEffect(() => {
        useDirectorModeStore.getState().setLook(null);
    }, [isPlaying, playheadBeat]);
}
