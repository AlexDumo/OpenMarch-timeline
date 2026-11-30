/**
 * Mounts the post pass (`core/post/pipeline.ts`) on the canvas: bloom and
 * lens ghosts for a venue whose lighting asks for them, at high quality,
 * depth of field while the view focuses (`cameraStore.focus`), and ambient
 * occlusion once the view holds still, at high quality (`idleAo.ts`).
 *
 * While this is mounted it draws every frame itself (a `useFrame` with a
 * priority takes rendering over from the canvas), so the scene is drawn
 * once, into the pipeline. It only draws when the canvas would have: the
 * draw-when-needed policy (`DrawWhenNeeded.tsx`) is unchanged, except that
 * occlusion asks for its few settling frames after the view stops.
 *
 * Mounted for occlusion alone (no bloom, no focus), a frame without
 * occlusion (the camera moving, the show playing) draws straight to the
 * canvas, as without the post pass: moving costs nothing extra. A still one
 * draws through the pipeline's display-value path, which matches the canvas
 * pixel for pixel but for the occlusion (`core/post/pipeline.ts`).
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { PerspectiveCamera, type WebGLRenderTarget } from "three";
import { focalLengthFromFov } from "@/view3d/core/cameraSettings";
import { useCameraStore } from "./camera/cameraStore";
import {
    createPostPipeline,
    type BloomSettings,
    type PostPipeline,
} from "@/view3d/core/post";
import { castersSettling, requestDraw } from "./drawWake";
import { useView3dSceneStore } from "./sceneStore";
import { useView3dSyncStore } from "@/view3d/sync/view3dSyncStore";
import {
    AO_FRAMES,
    createIdleAoState,
    stepIdleAo,
    viewsDiffer,
} from "./idleAo";

/** The widest focus blur in low quality, px: a narrower blur gathers fewer samples. */
const LOW_QUALITY_MAX_BLUR_PX = 16;

let active: PostPipeline | null = null;

/** What the occlusion is doing, for checks and the bench. */
export interface IdleAoStatus {
    enabled: boolean;
    /** Frames averaged since the view last changed. */
    samples: number;
    frames: number;
    converged: boolean;
}

const aoStatus: IdleAoStatus = {
    enabled: false,
    samples: 0,
    frames: AO_FRAMES,
    converged: false,
};

export function idleAoStatus(): IdleAoStatus {
    return { ...aoStatus };
}

/**
 * The target the scene is drawn into while the post pass is on, or null.
 * Shaders compiled ahead of time (`warmLighting.ts`) must be compiled with
 * it bound: a material compiles differently for a target than for the canvas.
 */
export function postSceneTarget(): WebGLRenderTarget | null {
    return active?.sceneTarget ?? null;
}

/** The mounted pipeline, for checks and tuning. */
export function activePostPipeline(): PostPipeline | null {
    return active;
}

/** Camera world matrix, projection and drawing buffer size. */
const VIEW_KEY_LENGTH = 34;

export default function PostFx({
    settings,
    ambientOcclusion = false,
}: {
    settings: BloomSettings;
    /** Occlusion once the view holds still (`idleAoAllowed`). */
    ambientOcclusion?: boolean;
}) {
    const gl = useThree((s) => s.gl);
    const pipeline = useMemo(
        () => createPostPipeline(gl, { ...settings }),
        // The settings are applied live below; only a new renderer rebuilds.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [gl],
    );
    useEffect(() => {
        Object.assign(pipeline.settings, settings);
        requestDraw(500);
    }, [pipeline, settings]);
    useEffect(() => {
        pipeline.aoView =
            new URLSearchParams(window.location.search).get("view3dAo") ===
            "view";
        active = pipeline;
        requestDraw(1000);
        return () => {
            if (active === pipeline) active = null;
            pipeline.dispose();
            gl.setRenderTarget(null);
            requestDraw(1000);
        };
    }, [gl, pipeline]);
    // A new focus draws once to show it.
    useEffect(
        () =>
            useCameraStore.subscribe((state, prev) => {
                if (state.focus !== prev.focus) requestDraw(300);
            }),
        [],
    );
    const ao = useRef(createIdleAoState());
    const view = useRef({
        last: new Float64Array(VIEW_KEY_LENGTH),
        next: new Float64Array(VIEW_KEY_LENGTH),
    });
    // Turned on, it needs a frame to start; off, a frame without it.
    useEffect(() => {
        aoStatus.enabled = ambientOcclusion;
        requestDraw(0);
        return () => {
            Object.assign(aoStatus, {
                enabled: false,
                samples: 0,
                converged: false,
            });
            requestDraw(0);
        };
    }, [ambientOcclusion]);
    useFrame(({ scene, camera, size }) => {
        const store = useCameraStore.getState();
        const focusM = store.focus ? store.focusDistance() : null;
        const focus =
            store.focus &&
            focusM !== null &&
            camera instanceof PerspectiveCamera
                ? {
                      focusM,
                      fStop: store.focus.fStop,
                      focalMm: focalLengthFromFov(camera.fov),
                      // Low quality keeps the blur narrower, so cheaper
                      maxRadiusPx:
                          useView3dSceneStore.getState().tier === "high"
                              ? undefined
                              : LOW_QUALITY_MAX_BLUR_PX,
                  }
                : null;

        // Has the view moved since the last frame?
        camera.updateMatrixWorld();
        const v = view.current;
        v.next.set(camera.matrixWorld.elements, 0);
        v.next.set(camera.projectionMatrix.elements, 16);
        v.next[32] = size.width * gl.getPixelRatio();
        v.next[33] = size.height * gl.getPixelRatio();
        const viewChanged = viewsDiffer(v.next, v.last);
        [v.last, v.next] = [v.next, v.last];
        const step = stepIdleAo(ao.current, {
            enabled:
                ambientOcclusion &&
                !focus &&
                camera instanceof PerspectiveCamera,
            viewChanged,
            sceneMoving:
                !!useView3dSyncStore.getState().clock?.playing ||
                castersSettling(performance.now()),
        });
        aoStatus.samples = ao.current.samples;
        aoStatus.converged = step.converged;
        // Its settling frames: one at a time, so it stops the frame it converges.
        if (step.wantsFrame) requestDraw(0);

        const aoFrame = step.strength > 0 ? step : null;
        if (!pipeline.needed(focus, aoFrame)) {
            // Nothing for the post pass to do: draw as the canvas would.
            gl.setRenderTarget(null);
            gl.render(scene, camera);
            return;
        }
        pipeline.render(scene, camera, focus, aoFrame);
    }, 1);
    return null;
}
