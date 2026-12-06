/**
 * TEMPORARY (see ../host.ts). Puts the embed's camera on its first view
 * (`openingView.ts`) as soon as the venue is built, in place of the 3D
 * View's fly-in to the press box, and fits it again when the frame changes
 * shape (a phone turned, fullscreen) until the viewer moves the camera.
 *
 * It leaves the view alone when the show has its own cameras (the designer
 * chose where it opens) or the embed link asks for a camera.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fieldFootprint } from "@openmarch/core";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { useView3dSceneStore } from "@/view3d/window/sceneStore";
import { useCameraStore } from "@/view3d/window/camera/cameraStore";
import { openingCamera } from "@/view3d/window/camera/rigMath";
import { requestDraw } from "@/view3d/window/drawWake";
import { openingPose } from "./openingView";

/**
 * @param scene the element the scene fills
 * @param controls the controls bar over its bottom
 * @param enabled false when the link names a camera
 * @returns true once the first view is placed (or left to the 3D View)
 */
export function useOpeningView(
    scene: HTMLElement | null,
    controls: HTMLElement | null,
    enabled: boolean,
): boolean {
    const { data: fieldProperties } = useQuery(fieldPropertiesQueryOptions());
    const [placed, setPlaced] = useState(false);

    useEffect(() => {
        if (!scene || !fieldProperties) return;
        let moved = !enabled;
        let timer = 0;
        const place = () => {
            const { kit, cameras, camerasCustomized } =
                useView3dSceneStore.getState();
            if (!kit) return;
            if (moved || camerasCustomized) {
                setPlaced(true);
                return;
            }
            const width = scene.clientWidth;
            const height = scene.clientHeight;
            if (width === 0 || height === 0) return;
            const controlsTop = controls?.getBoundingClientRect().top ?? height;
            const top = scene.getBoundingClientRect().top;
            const footprint = fieldFootprint(fieldProperties);
            const seat = openingCamera(
                cameras,
                camerasCustomized,
                kit.cameras,
            )?.seat;
            const pose = openingPose(
                {
                    center: kit.focus,
                    width: footprint.maxX - footprint.minX,
                    depth: footprint.maxZ - footprint.minZ,
                },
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
            moved = true;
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
    }, [scene, controls, fieldProperties, enabled]);

    return placed;
}
