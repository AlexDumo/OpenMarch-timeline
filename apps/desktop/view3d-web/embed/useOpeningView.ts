/**
 * TEMPORARY (see ../host.ts). Puts the embed's camera on its first view
 * (`openingView.ts`) as soon as the venue is built and the performers'
 * positions are read, in place of the 3D View's fly-in to the press box,
 * and fits it again when the frame changes shape (a phone turned,
 * fullscreen) until the viewer moves the camera.
 *
 * It leaves the view alone when the show has its own cameras (the designer
 * chose where it opens) or the embed link names a camera the venue lists.
 * A name it doesn't list opens on this view, as if there were none.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fieldFootprint, type FieldProperties } from "@openmarch/core";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import {
    useShowPositions,
    view3dResolverQueryOptions,
    type ShowPositions,
} from "@/view3d/positions";
import { useView3dSceneStore } from "@/view3d/window/sceneStore";
import { useCameraStore } from "@/view3d/window/camera/cameraStore";
import { openingCamera } from "@/view3d/window/camera/rigMath";
import { requestDraw } from "@/view3d/window/drawWake";
import {
    openingBox,
    openingPose,
    performerRect,
    type GroundRect,
} from "./openingView";

/**
 * Where the performers go over the show, sampled at the start and at the
 * end of every set. Undefined while positions load; null when there are
 * none (or they fail to load), which frames the whole field.
 */
function usePerformerRect(
    fieldProperties: FieldProperties | undefined,
): GroundRect | null | undefined {
    const { pages } = useTimingObjects();
    const { positions, isLoading, hasError } = useShowPositions();
    const { data: resolver } = useQuery(view3dResolverQueryOptions());
    return useMemo(() => {
        if (hasError) return null;
        if (isLoading || !positions || !resolver || !fieldProperties)
            return undefined;
        return rectOf(positions, resolver.marcherIds(), pages, fieldProperties);
    }, [positions, resolver, pages, fieldProperties, isLoading, hasError]);
}

function rectOf(
    positions: ShowPositions,
    ids: readonly number[],
    pages: readonly { timestamp: number; duration: number }[],
    fieldProperties: FieldProperties,
): GroundRect | null {
    if (ids.length === 0) return null;
    const times = [
        0,
        ...pages.map((page) => (page.timestamp + page.duration) * 1000),
    ];
    const out = { x: 0, z: 0 };
    return performerRect(times, (ms, visit) => {
        for (const id of ids)
            if (positions.positionInto(id, ms, fieldProperties, out))
                visit(out.x, out.z);
    });
}

/**
 * @param scene the element the scene fills
 * @param controls the controls bar over its bottom
 * @param cameraId the camera the link names, or null
 * @returns true once the first view is placed (or left to the 3D View)
 */
export function useOpeningView(
    scene: HTMLElement | null,
    controls: HTMLElement | null,
    cameraId: string | null,
): boolean {
    const { data: fieldProperties } = useQuery(fieldPropertiesQueryOptions());
    const performers = usePerformerRect(fieldProperties);
    const [placed, setPlaced] = useState(false);
    // Kept across refits: once the viewer moves the camera, it stays theirs.
    const moved = useRef(false);

    useEffect(() => {
        if (!scene || !fieldProperties || performers === undefined) return;
        let timer = 0;
        const place = () => {
            const { kit, cameras, camerasCustomized } =
                useView3dSceneStore.getState();
            if (!kit) return;
            const named =
                cameraId !== null &&
                cameras.some((camera) => camera.id === cameraId);
            if (named || moved.current || camerasCustomized) {
                setPlaced(true);
                return;
            }
            const width = scene.clientWidth;
            const height = scene.clientHeight;
            if (width === 0 || height === 0) return;
            const controlsTop = controls?.getBoundingClientRect().top ?? height;
            const top = scene.getBoundingClientRect().top;
            const seat = openingCamera(
                cameras,
                camerasCustomized,
                kit.cameras,
            )?.seat;
            const pose = openingPose(
                openingBox(fieldFootprint(fieldProperties), performers ?? null),
                seat?.position ?? null,
                {
                    aspect: width / height,
                    bottomInset: Math.max(
                        0,
                        (top + height - controlsTop) / height,
                    ),
                },
            );
            useCameraStore.getState().showPose(pose, null);
            requestDraw(500);
            setPlaced(true);
        };
        // After the camera rig has started its own opening for the venue
        const placeSoon = () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(place, 30);
        };
        let kit = useView3dSceneStore.getState().kit;
        if (kit) placeSoon();
        const stopKit = useView3dSceneStore.subscribe((state) => {
            if (state.kit && state.kit !== kit) {
                kit = state.kit;
                placeSoon();
            }
        });
        const resize = new ResizeObserver(placeSoon);
        resize.observe(scene);
        // Any drag, pinch, scroll or key on the scene is the viewer's own view.
        const leave = () => {
            moved.current = true;
        };
        scene.addEventListener("pointerdown", leave, { capture: true });
        scene.addEventListener("wheel", leave, { capture: true });
        return () => {
            window.clearTimeout(timer);
            stopKit();
            resize.disconnect();
            scene.removeEventListener("pointerdown", leave, { capture: true });
            scene.removeEventListener("wheel", leave, { capture: true });
        };
    }, [scene, controls, fieldProperties, performers, cameraId]);

    return placed;
}
