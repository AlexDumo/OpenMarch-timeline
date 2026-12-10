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
 * - it goes straight to the screen, without bloom, focus or the Human eye lens.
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
    HalfFloatType,
    Mesh,
    MeshBasicMaterial,
    OrthographicCamera,
    PerspectiveCamera,
    PlaneGeometry,
    Scene,
    WebGLRenderTarget,
} from "three";
import { activePostPipeline } from "./PostFx";
import { useDirectorStore } from "./cinema/directorStore";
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
        };
    }, []);
    // Draws each crossfade's incoming camera once, small, ahead of the first crossfade: the GPU
    // builds what it draws with into that kind of picture then, not mid-show
    const scene = useThree((s) => s.scene);
    const kit = useView3dSceneStore((s) => s.kit);
    const cameras = useView3dSceneStore((s) => s.cameras);
    const incomingIds = useDirectorStore((s) =>
        s.cuts
            .filter((cut) => cut.transition === "crossfade")
            .map((cut) => cut.cameraId ?? "")
            .join("|"),
    );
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
                camera.fov = pose.fovDeg;
                camera.position.set(...pose.position);
                camera.lookAt(...pose.target);
                camera.updateProjectionMatrix();
                camera.updateMatrixWorld();
                gl.clear();
                gl.render(scene, camera);
            }
            gl.setRenderTarget(drawingTo);
            gl.shadowMap.autoUpdate = shadows;
            target.dispose();
        }, WARM_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [gl, scene, kit, cameras, incomingIds]);

    useEffect(
        () => () => {
            parts.target.dispose();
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
            const quality = useView3dSceneStore.getState().quality;
            const scale = INCOMING_SCALE[quality === "low" ? "low" : "high"];
            const width = Math.max(1, Math.round(gl.domElement.width * scale));
            const height = Math.max(
                1,
                Math.round(gl.domElement.height * scale),
            );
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
            gl.setRenderTarget(target);
            gl.clear();
            gl.render(scene, incoming);
            gl.shadowMap.autoUpdate = shadows;
            if (probe && context) {
                context.finish();
                probe.push(performance.now() - began);
            }
            gl.setRenderTarget(null);
            material.map = target.texture;
            material.color.set(0xffffff);
            material.toneMapped = true;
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
