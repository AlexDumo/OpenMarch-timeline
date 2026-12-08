import { useEffect, useMemo, useRef, useState } from "react";
import { VideoCameraIcon } from "@phosphor-icons/react";
import { useTranslate } from "@tolgee/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useShallow } from "zustand/react/shallow";
import { worldToPixels, type FieldProperties } from "@openmarch/core";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { useDatabaseReady } from "@/hooks/useDatabaseReady";
import {
    cameraCutsQueryOptions,
    editCameraCutsMutationOptions,
} from "@/hooks/queries/useCameraCuts";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { useIsPreviewMode } from "@/stores/PreviewModeStore";
import { cameraLaneAvailable } from "@/cameraLane/available";
import { playheadCueBeat } from "@/cues/useCueCommands";
import {
    useVenueCameraNames,
    type LaneCamera,
} from "@/cameraLane/useVenueCameraNames";
import {
    cameraOnAir,
    liveCutBeat,
    timedCuts,
} from "@/cameraLane/cameraLaneModel";
import { getLivePlaybackPosition } from "@/components/timeline/audio/AudioPlayer";
import { SEAT_FOV_DEG } from "@/view3d/window/camera/rigMath";
import { CHIP_CLASS, CHIP_PX } from "../HeldRolesChip";
import { fieldToElement, useFieldViewStore } from "../fieldView";
import { cameraWedge } from "./cameraWedge";

/** How far inside the field's edge a camera off the view is drawn, in CSS pixels. */
const INSET = 22;
/** The 3D View's usual picture shape, for how wide each camera's wedge is. */
const ASPECT = 16 / 9;

/**
 * Preview's camera switcher (fork #1519, step 1): every 3D View camera of the venue on the field,
 * where it stands, with a wedge over the ground it sees. Clicking one cuts to it on the Cameras
 * lane: at the playhead, or, while the show plays, on the count playing now, like a live TV
 * switcher. The camera on air at that moment is lit. A camera standing off the view (a press box
 * in the stands) is drawn at the view's edge, toward where it stands.
 */
export default function CameraSwitcher({
    fieldProperties,
}: {
    fieldProperties: FieldProperties;
}) {
    const preview = useIsPreviewMode();
    return preview && cameraLaneAvailable() ? (
        <Switcher fieldProperties={fieldProperties} />
    ) : null;
}

/** A camera as the field draws it. */
interface ShownCamera {
    readonly camera: LaneCamera;
    readonly wedge: string | null;
    readonly chip: { x: number; y: number };
}

function Switcher({ fieldProperties }: { fieldProperties: FieldProperties }) {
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
    const view = useFieldViewStore(
        useShallow((s) => ({
            panX: s.panX,
            panY: s.panY,
            zoom: s.zoom,
            width: s.width,
            height: s.height,
        })),
    );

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

    const shown = useMemo<ShownCamera[]>(() => {
        const inside = (v: number, size: number) =>
            Math.min(Math.max(v, INSET), Math.max(INSET, size - INSET));
        return (venue.cameras ?? []).map((camera) => {
            const [px, py, pz] = camera.position;
            const [tx, ty, tz] = camera.target;
            const length = Math.hypot(tx - px, ty - py, tz - pz) || 1;
            const w = cameraWedge(
                {
                    position: [px, py, pz],
                    direction: [
                        (tx - px) / length,
                        (ty - py) / length,
                        (tz - pz) / length,
                    ],
                    fov: camera.fovDeg ?? SEAT_FOV_DEG,
                    aspect: ASPECT,
                },
                fieldProperties,
            );
            // A camera looking straight down has no wedge: it stands where it is
            const ground = w
                ? w.apex
                : worldToPixels(fieldProperties, { x: px, z: pz });
            const standing = fieldToElement(view, ground.x, ground.y);
            const wedge = w
                ? [w.apex, w.left, w.right]
                      .map((p) => fieldToElement(view, p.x, p.y))
                      .map((p) => `${p.x},${p.y}`)
                      .join(" ")
                : null;
            return {
                camera,
                wedge,
                chip: {
                    x: inside(standing.x, view.width),
                    y: inside(standing.y, view.height),
                },
            };
        });
    }, [venue.cameras, fieldProperties, view]);

    if (!beats || shown.length === 0) return null;

    const cutTo = (cameraId: string) => {
        const beat = isPlaying
            ? liveCutBeat(beats, getLivePlaybackPosition())
            : playheadCueBeat(
                  beats,
                  useTimelineSelectionStore.getState().playheadBeat,
              );
        if (!beat) return;
        const there = cuts?.find((cut) => cut.beatId === beat.id);
        // Already showing it: nothing to cut
        if (there ? there.cameraId === cameraId : onAir === cameraId) return;
        edit({ kind: "add", beatId: beat.id, cameraId });
    };

    return (
        <div
            className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
            data-testid="fieldCameraSwitcher"
        >
            <svg className="absolute inset-0 h-full w-full">
                {shown.map(
                    ({ camera, wedge }) =>
                        wedge && (
                            <polygon
                                key={camera.id}
                                points={wedge}
                                className="fill-accent stroke-accent"
                                fillOpacity={camera.id === onAir ? 0.16 : 0.03}
                                strokeOpacity={camera.id === onAir ? 0.7 : 0.2}
                                strokeWidth={1}
                            />
                        ),
                )}
            </svg>
            {shown.map(({ camera, chip }) => {
                const on = camera.id === onAir;
                const label = on
                    ? t("cameraLane.field.onAir", { camera: camera.name })
                    : t("cameraLane.field.cutTo", { camera: camera.name });
                return (
                    <div
                        key={camera.id}
                        className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2"
                        style={{ left: chip.x, top: chip.y }}
                    >
                        <button
                            type="button"
                            aria-label={label}
                            title={label}
                            aria-pressed={on}
                            data-testid={`fieldCameraSwitcher-${camera.id}`}
                            data-state={on ? "on" : "off"}
                            // Keeps the field's keys where they were
                            onPointerDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                            }}
                            onClick={() => cutTo(camera.id)}
                            className={clsx(
                                "shadow-modal pointer-events-auto flex size-28 items-center justify-center rounded-full border-2",
                                on
                                    ? "bg-accent text-text-invert border-bg-1"
                                    : "bg-bg-1 text-accent border-accent hover:bg-accent/15",
                            )}
                        >
                            <VideoCameraIcon
                                size={16}
                                weight={on ? "fill" : "regular"}
                            />
                        </button>
                        <span
                            className={clsx(
                                CHIP_CLASS,
                                on && "text-text font-medium",
                            )}
                            style={{ fontSize: CHIP_PX }}
                        >
                            {camera.name}
                        </span>
                    </div>
                );
            })}
        </div>
    );
}
