/**
 * TEMPORARY (see ../host.ts). The embed's window: the 3D View's own scene
 * and camera rig (`src/view3d/window/Scene.tsx`), set up as `View3dRoot`
 * sets them up, with the embed's controls (`EmbedControls.tsx`) in place of
 * the editor's title bar and overlay. Nothing here writes to the show.
 */
import { Component, useEffect, useState, type ReactNode } from "react";
import {
    QueryCache,
    QueryClient,
    QueryClientProvider,
} from "@tanstack/react-query";
import { TolgeeProvider } from "@tolgee/react";
import { _roots } from "@react-three/fiber";
import { probeWebGL } from "@/field/fieldQuality";
import tolgee from "@/global/singletons/Tolgee";
import { composeChecksUniformPacks } from "@/hooks/queries/useUniformPack";
import { startView3dSync } from "@/view3d/sync/view3dSyncStore";
import Scene from "@/view3d/window/Scene";
import { useView3dSceneStore } from "@/view3d/window/sceneStore";
import { useCameraStore } from "@/view3d/window/camera/cameraStore";
import { useKitShowCredits } from "@/view3d/window/useKitShowCredits";
import { requestDraw } from "@/view3d/window/drawWake";
import { host } from "../host";
import { watchContextLoss } from "./contextLoss";
import EmbedControls from "./EmbedControls";
import { EmbedError, type EmbedParams } from "./params";
import { useOpeningView } from "./useOpeningView";
import { useRedrawOnReveal } from "./useRedrawOnReveal";
import { useThumbnailControls } from "./useThumbnailControls";

// As View3dRoot: this window composes the uniforms it draws.
composeChecksUniformPacks();

// Same defaults as the editor's client in App.tsx.
const queryClient = new QueryClient({
    defaultOptions: { queries: { networkMode: "always" } },
    queryCache: new QueryCache({
        onError: (_error, query) => {
            if (query?.meta?.errorMessage)
                console.error(query.meta.errorMessage);
        },
    }),
});

export interface EmbedRootProps {
    params: EmbedParams;
    /** The file's name, for the venue's video boards when the show has none. */
    fileName: string;
    /** How many performers the show has: the first frame waits for them. */
    marchers: number;
    onReady: () => void;
    onError: (error: unknown) => void;
}

export default function EmbedRoot(props: EmbedRootProps) {
    useEffect(() => {
        const stopSync = startView3dSync(window.view3d, queryClient);
        return stopSync;
    }, []);

    return (
        <QueryClientProvider client={queryClient}>
            <TolgeeProvider tolgee={tolgee} fallback={null}>
                <EmbedWindow {...props} />
            </TolgeeProvider>
        </QueryClientProvider>
    );
}

function EmbedWindow({
    params,
    fileName,
    marchers,
    onReady,
    onError,
}: EmbedRootProps) {
    useKitShowCredits(fileName);
    // Probed once before the scene makes its own context, as View3dRoot does:
    // software WebGL builds at low quality from the start.
    const [glKind] = useState(() => {
        const kind = probeWebGL().kind;
        useView3dSceneStore.getState()._setSoftwareGl(kind === "software");
        return kind;
    });
    useEffect(() => {
        if (glKind === "none")
            onError(
                new EmbedError(
                    "This browser can't show 3D graphics (WebGL is off or unavailable).",
                ),
            );
    }, [glKind, onError]);
    const [scene, setScene] = useState<HTMLDivElement | null>(null);
    const [controls, setControls] = useState<HTMLDivElement | null>(null);
    // A thumbnail picker's picture is the whole frame (`om-viewer:capture`
    // draws no controls), so its view centers in the frame, not above them.
    const placed = useOpeningView(
        scene,
        params.thumbnail ? null : controls,
        params.camera,
    );
    useRedrawOnReveal(scene);
    useEffect(() => {
        if (!scene) return;
        return watchContextLoss({
            scene,
            // As DrawWhenNeeded's wake for a resize or focus change
            onRestored: () => requestDraw(600),
            onGiveUp: () =>
                onError(
                    new EmbedError(
                        "The 3D view stopped because the browser reset its graphics.",
                    ),
                ),
        });
    }, [scene, onError]);
    const ready = useFirstFrame(glKind !== "none" && placed, marchers);
    useThumbnailControls();

    useEffect(() => {
        if (!ready) return;
        onReady();
        if (params.camera)
            useCameraStore.getState().selectCamera(params.camera);
        if (params.autoplay && !host.playing) host.togglePlaying();
        // Once, for the first frame.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ready]);

    if (glKind === "none") return null;
    return (
        <main
            className="bg-bg-1 text-text fixed inset-0 overflow-hidden font-sans"
            data-testid="embed"
            data-ready={ready}
        >
            <div
                ref={setScene}
                className="absolute inset-0 touch-none select-none"
                data-testid="embed-scene"
            >
                <SceneErrorBoundary onError={onError}>
                    <Scene />
                </SceneErrorBoundary>
            </div>
            <EmbedControls containerRef={setControls} />
        </main>
    );
}

/** How long to wait for performers before calling the first frame drawn anyway (ms). */
const PERFORMER_WAIT_MS = 8000;

/**
 * True once the scene has drawn a frame with the venue, its lighting and
 * (when the show has any) the performers in it.
 */
function useFirstFrame(enabled: boolean, marchers: number): boolean {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        if (!enabled || ready) return;
        let builtAt: number | null = null;
        let builtFrame: number | null = null;
        let frame = 0;
        const check = () => {
            const root = _roots.values().next().value?.store.getState();
            const { kit, lighting } = useView3dSceneStore.getState();
            if (!root || !kit || !lighting) {
                frame = requestAnimationFrame(check);
                return;
            }
            builtAt ??= performance.now();
            const performers =
                marchers === 0 ||
                !!root.scene.getObjectByName("view3d-marchers") ||
                performance.now() - builtAt > PERFORMER_WAIT_MS;
            const drawn = root.gl.info.render.frame;
            if (performers && builtFrame === null) builtFrame = drawn;
            // A frame drawn after everything was in the scene
            if (builtFrame !== null && drawn > builtFrame) {
                setReady(true);
                return;
            }
            frame = requestAnimationFrame(check);
        };
        frame = requestAnimationFrame(check);
        return () => cancelAnimationFrame(frame);
    }, [enabled, ready, marchers]);
    return ready;
}

/** Reports a scene that can't render (no WebGL context, say) instead of a blank frame. */
class SceneErrorBoundary extends Component<
    { children: ReactNode; onError: (error: unknown) => void },
    { failed: boolean }
> {
    state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    componentDidCatch(error: unknown) {
        console.error("3D View failed to render:", error);
        this.props.onError(
            new EmbedError("The 3D view couldn't start in this browser.", {
                cause: error,
            }),
        );
    }

    render() {
        return this.state.failed ? null : this.props.children;
    }
}
