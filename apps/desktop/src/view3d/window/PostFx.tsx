// cspell:ignore multisampling
/**
 * Mounts the post pass (`core/post/pipeline.ts`) on the canvas: bloom and
 * lens ghosts for a venue whose lighting asks for them, at high quality,
 * depth of field while the view focuses (`cameraStore.focus`), and the Human
 * eye lens (`SeatView.tsx`) at any venue, and ambient occlusion once the
 * view holds still, at high quality (`idleAo.ts`). They are one pipeline:
 * each takes the canvas's drawing over, so only one thing may draw.
 *
 * While this is mounted it draws every frame itself (a `useFrame` with a
 * priority takes rendering over from the canvas), so the scene is drawn
 * once, into the pipeline. It only draws when the canvas would have: the
 * draw-when-needed policy (`DrawWhenNeeded.tsx`) is unchanged, except that
 * occlusion asks for its few settling frames after the view stops. With no
 * bloom, no focus, no occlusion and the Human eye lens out, it isn't mounted
 * and the canvas draws as before.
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
import { useDirectorStore } from "./cinema/directorStore";
import { cameraLens } from "@/view3d/core/cameraList";
import {
    createPostPipeline,
    type BloomSettings,
    type FocusFrame,
    type PostLens,
    type PostPipeline,
} from "@/view3d/core/post";
import { castersSettling, requestDraw } from "./drawWake";
import { useView3dSceneStore } from "./sceneStore";
import { useSeatView, useSeatViewLens, type SeatViewState } from "./SeatView";
import { useView3dSyncStore } from "@/view3d/sync/view3dSyncStore";
import {
    AO_FRAMES,
    createIdleAoState,
    stepIdleAo,
    viewsDiffer,
} from "./idleAo";

/** The widest focus blur in low quality, px: a narrower blur gathers fewer samples. */
const LOW_QUALITY_MAX_BLUR_PX = 16;

/** The post pass without bloom: depth of field or the Human eye lens alone. */
export const NO_BLOOM: BloomSettings = Object.freeze({
    strength: 0,
    radius: 0,
    threshold: 1,
    knee: 0,
    ghost: 0,
    ghostThreshold: 8,
    ghostTint: 0,
}) as BloomSettings;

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
    bloom,
    focusing,
    ambientOcclusion = false,
}: {
    /** The venue's bloom, or none. */
    bloom?: BloomSettings;
    /** The view focuses (and the renderer can draw the pass). */
    focusing: boolean;
    /** Occlusion once the view holds still (`idleAoAllowed`). */
    ambientOcclusion?: boolean;
}) {
    const seat = useSeatView();
    const eyeCutAhead = useEyeCutAhead();
    if (
        !bloom &&
        !focusing &&
        !ambientOcclusion &&
        !seat.mounted &&
        !eyeCutAhead
    )
        return null;
    return (
        <PostDraw
            bloom={bloom}
            seat={seat}
            ambientOcclusion={ambientOcclusion}
        />
    );
}

/**
 * Whether Director Mode's lane cuts to a Human eye camera (fork #1524). The pass then stays
 * mounted, drawing the plain view, so a cut to that camera doesn't wait while it starts up.
 */
function useEyeCutAhead(): boolean {
    const cameras = useView3dSceneStore((s) => s.cameras);
    const drawable = useCameraStore((s) => s.eyeLensDrawable);
    // A video export may cut to one at any frame, with no React commit in between (#1522)
    const exporting = useView3dSceneStore((s) => s.exporting);
    const lane = useDirectorStore(
        (s) =>
            drawable &&
            s.mode &&
            s.cuts.some((cut) => {
                const camera = cameras.find((c) => c.id === cut.cameraId);
                return !!camera && cameraLens(camera) === "eye";
            }),
    );
    return lane || (drawable && exporting);
}

/**
 * This frame's depth of field, or null when the view doesn't focus. With the
 * Human eye lens the scene is drawn by the lens's wide source camera, so it
 * blurs as that camera's lens would.
 */
function focusFrame(camera: unknown, lens: PostLens | null): FocusFrame | null {
    const store = useCameraStore.getState();
    const focusM = store.focus ? store.focusDistance() : null;
    if (!store.focus || focusM === null) return null;
    if (!(camera instanceof PerspectiveCamera)) return null;
    return {
        focusM,
        fStop: store.focus.fStop,
        focalMm: lens ? lens.focalMm : focalLengthFromFov(camera.fov),
        // Low quality keeps the blur narrower, so cheaper
        maxRadiusPx:
            useView3dSceneStore.getState().tier === "high"
                ? undefined
                : LOW_QUALITY_MAX_BLUR_PX,
    };
}

function PostDraw({
    bloom,
    seat,
    ambientOcclusion,
}: {
    bloom: BloomSettings | undefined;
    seat: SeatViewState;
    ambientOcclusion: boolean;
}) {
    const gl = useThree((s) => s.gl);
    const settings = bloom ?? NO_BLOOM;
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

    const lens = useSeatViewLens(seat);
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
        const l = lens.step(camera);
        const focus = focusFrame(camera, l);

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
                !l &&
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
        if (!l && !pipeline.needed(focus, aoFrame)) {
            // Nothing for the post pass to do (no bloom, focus, occlusion or
            // lens, as when the Human eye lens blends out of a venue without
            // bloom): draw as the canvas would.
            gl.setRenderTarget(null);
            gl.render(scene, camera);
            return;
        }
        pipeline.render(scene, camera, {
            focus,
            lens: l,
            // Low quality draws the lens's big source without multisampling.
            samples: l && useView3dSceneStore.getState().tier === "low" ? 0 : 4,
            ao: aoFrame,
        });
    }, 1);
    return null;
}
