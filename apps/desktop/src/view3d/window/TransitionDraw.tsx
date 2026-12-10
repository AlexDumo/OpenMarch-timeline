// cspell:ignore hfov
/**
 * Draws the picture part of a transition between two cuts (fork #1524) over the scene: a
 * crossfade's incoming camera, blended in, or a dip's black. Mounted while one runs
 * (`pictureTransition.ts`), or the lane has one to come.
 *
 * A crossfade draws the show a second time, from the incoming camera, so it is the one costly
 * transition. To keep it smooth live:
 * - the second picture is drawn at reduced resolution (`INCOMING_SCALE`): half see-through while
 *   it fades in, it doesn't look soft, and it is drawn sharp by the cut's count;
 * - it reuses this frame's shadow map instead of drawing the shadows again, and the performers'
 *   animation, which every frame does once;
 * - it goes straight to the screen, without bloom or focus. A Human eye camera fades in through
 *   its own lens (a second post pass, `drawThroughEye`), so nothing changes when the fade ends.
 * Video export draws offline and can draw both pictures in full.
 *
 * Its frame runs after the post pass's (`PostFx.tsx`, priority 1); while none is mounted it draws
 * the scene itself first, as a frame with a priority takes drawing over from the canvas.
 *
 * Drawing into a picture rather than the screen makes the GPU build what it draws with afresh,
 * which froze the view for a second or two at the first crossfade. So while the lane has a fade
 * this stays mounted: it draws each crossfade's incoming camera once, small, ahead of time, and
 * draws the overlay see-through between fades.
 */
import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
    SRGBColorSpace,
    type Object3D,
    type Texture,
    type WebGLRenderer,
    HalfFloatType,
    Mesh,
    MeshBasicMaterial,
    OrthographicCamera,
    PerspectiveCamera,
    PlaneGeometry,
    Scene,
    WebGLRenderTarget,
} from "three";
import { activePostPipeline, NO_BLOOM } from "./PostFx";
import { createPostPipeline, type PostPipeline } from "@/view3d/core/post";
import {
    createSeatViewSource,
    SEAT_VIEW_DEFAULTS,
    seatViewLook,
    type SeatViewLook,
    type SeatViewSource,
} from "@/view3d/core/post/seatViewSource";
import { seatViewSharpness } from "./SeatView";
import { useDirectorStore } from "./cinema/directorStore";
import { useCameraStore } from "./camera/cameraStore";
import { cameraLens, clampEyeWidth } from "@/view3d/core/cameraList";
import { transitionPose } from "./cinema/transitionPose";
import { useView3dSceneStore } from "./sceneStore";
import {
    pictureTransition,
    usePictureTransitionStore,
} from "./cinema/pictureTransition";

/** Nothing fading: the overlay draws fully see-through. */
const IDLE = { kind: "dip", amount: 0 } as const;

/** The incoming camera's picture size, as a share of the canvas: high, then low quality. */
const INCOMING_SCALE = { high: 0.75, low: 0.5 } as const;

declare global {
    interface Window {
        /**
         * Set by a test to arrays: each crossfade frame's draw times are pushed, in ms, the
         * incoming camera's and the scene's own (with no post pass mounted)
         */
        __view3dCrossfadeMs?: number[];
        __view3dSceneMs?: number[];
    }
}

export default function TransitionDraw() {
    const running = usePictureTransitionStore((s) => s.running);
    // Mounted while the lane has a fade, so its first one doesn't wait on the GPU
    const fades = useDirectorStore(
        (s) =>
            s.mode &&
            s.cuts.some(
                (cut) =>
                    cut.transition === "crossfade" || cut.transition === "dip",
            ),
    );
    return running || fades ? <Draw /> : null;
}

/** How long after the lane's crossfades or the scene change the warm-up waits (ms). */
const WARM_DELAY_MS = 1500;

/**
 * What draws a crossfade's incoming Human eye camera through its lens: a post pass of its own
 * (`core/post/pipeline.ts`), its lens source, and the picture it finishes into, display colors.
 */
interface EyeDraw {
    readonly pipeline: PostPipeline;
    readonly source: SeatViewSource;
    readonly picture: WebGLRenderTarget;
    readonly look: SeatViewLook;
    dispose(): void;
}

function createEyeDraw(gl: WebGLRenderer): EyeDraw {
    const pipeline = createPostPipeline(gl, { ...NO_BLOOM });
    const source = createSeatViewSource(gl, { ...SEAT_VIEW_DEFAULTS });
    const picture = new WebGLRenderTarget(1, 1);
    picture.texture.colorSpace = SRGBColorSpace;
    return {
        pipeline,
        source,
        picture,
        look: seatViewLook(),
        dispose() {
            pipeline.dispose();
            source.dispose();
            picture.dispose();
        },
    };
}

/**
 * Draws `camera` through the Human eye lens at `widthDeg` into `eye.picture`, `width` by `height`,
 * as the 3D View draws a Human eye camera all the way in (`SeatView.tsx`).
 */
function drawThroughEye(
    gl: WebGLRenderer,
    eye: EyeDraw,
    scene: Object3D,
    camera: PerspectiveCamera,
    widthDeg: number,
    width: number,
    height: number,
): Texture {
    if (eye.picture.width !== width || eye.picture.height !== height)
        eye.picture.setSize(width, height);
    const kit = useView3dSceneStore.getState().kit;
    const quality = useView3dSceneStore.getState().quality;
    const look = seatViewLook(kit?.seatView, eye.look);
    const settings = eye.source.settings;
    settings.hfovDeg = widthDeg;
    settings.d = look.d;
    settings.s = look.s;
    settings.lift = SEAT_VIEW_DEFAULTS.lift;
    settings.sharpness = seatViewSharpness(quality, 1);
    const lens = eye.source.update(camera, width, height);
    eye.pipeline.render(scene as Scene, camera, {
        lens,
        samples: quality === "low" ? 0 : 4,
        output: eye.picture,
    });
    return eye.picture.texture;
}

/** A crossfade's incoming picture size, in pixels: the canvas's, scaled by quality. */
function incomingSize(gl: WebGLRenderer): [width: number, height: number] {
    const quality = useView3dSceneStore.getState().quality;
    const scale = INCOMING_SCALE[quality === "low" ? "low" : "high"];
    return [
        Math.max(1, Math.round(gl.domElement.width * scale)),
        Math.max(1, Math.round(gl.domElement.height * scale)),
    ];
}

/** The picture a crossfade's incoming camera is drawn into. */
function incomingTarget(width: number, height: number): WebGLRenderTarget {
    return new WebGLRenderTarget(width, height, {
        type: HalfFloatType,
        samples: 4,
    });
}

function Draw() {
    const gl = useThree((s) => s.gl);
    const parts = useMemo(() => {
        const target = incomingTarget(1, 1);
        const material = new MeshBasicMaterial({
            transparent: true,
            depthTest: false,
            depthWrite: false,
        });
        const quad = new Mesh(new PlaneGeometry(2, 2), material);
        quad.frustumCulled = false;
        const overlay = new Scene();
        overlay.add(quad);
        return {
            target,
            material,
            quad,
            overlay,
            flat: new OrthographicCamera(-1, 1, 1, -1, 0, 1),
            incoming: new PerspectiveCamera(),
            // Made at the first Human eye camera a crossfade brings in
            eye: null as EyeDraw | null,
        };
    }, []);
    // Draws each crossfade's incoming camera once, small, ahead of the first crossfade: the GPU
    // builds what it draws with into that kind of picture then, not mid-show
    const scene = useThree((s) => s.scene);
    const sceneCamera = useThree((s) => s.camera);
    const kit = useView3dSceneStore((s) => s.kit);
    const cameras = useView3dSceneStore((s) => s.cameras);
    const incomingIds = useDirectorStore((s) =>
        s.cuts
            .filter((cut) => cut.transition === "crossfade")
            .map((cut) => cut.cameraId ?? "")
            .join("|"),
    );
    const eyeDrawable = useCameraStore((s) => s.eyeLensDrawable);
    useEffect(() => {
        if (!incomingIds) return;
        const timer = window.setTimeout(() => {
            const target = incomingTarget(8, 8);
            const camera = new PerspectiveCamera();
            const drawingTo = gl.getRenderTarget();
            const shadows = gl.shadowMap.autoUpdate;
            gl.shadowMap.autoUpdate = false;
            gl.setRenderTarget(target);
            for (const id of new Set(incomingIds.split("|"))) {
                const pose = transitionPose(id || null, cameras, 0, null);
                if (!pose) continue;
                const [width, height] = incomingSize(gl);
                // Shaped as the real one: the lens sizes its source by it
                camera.aspect = width / height;
                camera.near = (sceneCamera as PerspectiveCamera).near;
                camera.far = (sceneCamera as PerspectiveCamera).far;
                camera.fov = pose.fovDeg;
                camera.position.set(...pose.position);
                camera.lookAt(...pose.target);
                camera.updateProjectionMatrix();
                camera.updateMatrixWorld();
                const seat = cameras.find((c) => c.id === id);
                if (seat && eyeDrawable && cameraLens(seat) === "eye") {
                    parts.eye ??= createEyeDraw(gl);
                    drawThroughEye(
                        gl,
                        parts.eye,
                        scene,
                        camera,
                        clampEyeWidth(
                            seat.eyeWidthDeg ??
                                seatViewLook(kit?.seatView).hfovDeg,
                        ),
                        // At its real size: the lens's big source is allocated now too
                        width,
                        height,
                    );
                    gl.setRenderTarget(target);
                    continue;
                }
                gl.clear();
                gl.render(scene, camera);
            }
            gl.setRenderTarget(drawingTo);
            gl.shadowMap.autoUpdate = shadows;
            target.dispose();
            // And the overlay as a crossfade draws it, see-through, plain and through the lens
            const { material } = parts;
            const kept = [material.map, material.toneMapped] as const;
            const clears = gl.autoClear;
            gl.autoClear = false;
            for (const [map, toneMapped] of [
                [parts.target.texture, true],
                [parts.eye?.picture.texture ?? null, false],
            ] as const) {
                if (!map) continue;
                material.map = map;
                material.toneMapped = toneMapped;
                material.opacity = 0;
                material.needsUpdate = true;
                gl.setRenderTarget(null);
                gl.render(parts.overlay, parts.flat);
            }
            gl.autoClear = clears;
            [material.map, material.toneMapped] = kept;
            material.needsUpdate = true;
            gl.setRenderTarget(drawingTo);
        }, WARM_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [gl, scene, sceneCamera, kit, cameras, incomingIds, eyeDrawable, parts]);

    useEffect(
        () => () => {
            parts.target.dispose();
            parts.eye?.dispose();
            parts.material.dispose();
            parts.quad.geometry.dispose();
            gl.setRenderTarget(null);
        },
        [gl, parts],
    );

    useFrame(({ scene, camera }) => {
        // With no post pass mounted, nothing else draws the scene this frame
        if (!activePostPipeline()) {
            const probe = window.__view3dSceneMs;
            probe && gl.getContext().finish();
            const began = probe ? performance.now() : 0;
            gl.setRenderTarget(null);
            gl.render(scene, camera);
            if (probe) {
                gl.getContext().finish();
                probe.push(performance.now() - began);
            }
        }
        // Between fades the overlay still draws, see-through, so it is ready for the first
        const now = pictureTransition() ?? IDLE;
        if (now.amount <= 0 && now !== IDLE) return;
        const { material, target, incoming } = parts;
        if (now.kind === "crossfade") {
            const [width, height] = incomingSize(gl);
            if (target.width !== width || target.height !== height)
                target.setSize(width, height);
            const main = camera as PerspectiveCamera;
            incoming.near = main.near;
            incoming.far = main.far;
            incoming.aspect = width / height;
            incoming.fov = now.pose.fovDeg;
            incoming.position.set(...now.pose.position);
            incoming.lookAt(...now.pose.target);
            incoming.updateProjectionMatrix();
            incoming.updateMatrixWorld();
            const probe = window.__view3dCrossfadeMs;
            const context = probe ? gl.getContext() : null;
            context?.finish();
            const began = probe ? performance.now() : 0;
            const shadows = gl.shadowMap.autoUpdate;
            gl.shadowMap.autoUpdate = false;
            if (now.eyeWidthDeg !== null) {
                // A Human eye camera fades in through its own lens, as it shows once in
                parts.eye ??= createEyeDraw(gl);
                material.map = drawThroughEye(
                    gl,
                    parts.eye,
                    scene,
                    incoming,
                    now.eyeWidthDeg,
                    width,
                    height,
                );
                material.toneMapped = false;
            } else {
                gl.setRenderTarget(target);
                gl.clear();
                gl.render(scene, incoming);
                material.map = target.texture;
                material.toneMapped = true;
            }
            gl.shadowMap.autoUpdate = shadows;
            if (probe && context) {
                context.finish();
                probe.push(performance.now() - began);
            }
            gl.setRenderTarget(null);
            material.color.set(0xffffff);
        } else {
            material.map = null;
            material.color.set(0x000000);
            material.toneMapped = false;
        }
        material.opacity = now.amount;
        material.needsUpdate = true;
        const clears = gl.autoClear;
        gl.autoClear = false;
        gl.render(parts.overlay, parts.flat);
        gl.autoClear = clears;
    }, 2);
    return null;
}
