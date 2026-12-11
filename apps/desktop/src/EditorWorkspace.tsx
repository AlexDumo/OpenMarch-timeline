import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import clsx from "clsx";
import Canvas from "@/components/canvas/Canvas";
import CanvasZoomControls from "@/components/canvas/CanvasZoomControls";
import Toolbar from "@/components/toolbar/Toolbar";
import Inspector from "@/components/inspector/Inspector";
import InspectorDock from "@/components/layout/InspectorDock";
import Sidebar from "@/components/sidebar/Sidebar";
import SidebarModal from "@/components/sidebar/SidebarModal";
import TimelineContainer from "@/components/timeline/TimelineContainer";
import TitleBar from "@/components/titlebar/TitleBar";
import FocusNotice from "@/components/FocusNotice";
import Toaster from "@/components/ui/Toaster";
import StateInitializer from "@/components/singletons/StateInitializer";
import ExportCoordinatesModal from "@/components/exporting/ExportCoordinatesModal";
import SvgPreviewHandler from "@/utilities/SvgPreviewHandler";
import { SelectedPageProvider } from "@/context/SelectedPageContext";
import { SelectedMarchersProvider } from "@/context/SelectedMarchersContext";
import { IsPlayingProvider } from "@/context/IsPlayingContext";
import { SelectedAudioFileProvider } from "@/context/SelectedAudioFileContext";
import { EditorActionHandlers } from "@/shortcuts/ActionHandlers";
import { FileActionHandlers } from "@/shortcuts/FileActionHandlers";
import OpenMarchCanvas from "@/global/classes/canvasObjects/OpenMarchCanvas";
import { attachCodegenListeners } from "@/components/canvas/listeners/CodegenListeners";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import { useFullscreenStore } from "@/stores/FullscreenStore";
import { useIsTouchMode } from "@/stores/InputModeStore";
import { createAllUndoTriggers } from "@/db-functions";
import { db } from "@/global/database/db";
import { historyKeys } from "@/hooks/queries/useHistory";
import { queryClient } from "@/queryClient";
import { startAudioUnlock } from "@/utilities/audioUnlock";
import { audioContextRef } from "@/components/timeline/audio/AudioPlayer";
import {
    inspectorLayout,
    type InspectorChoices,
} from "@/utilities/inspectorLayout";
import { ensureIcuFormatter } from "@/global/singletons/Tolgee";

const ReactQueryDevtools = import.meta.env.DEV
    ? lazy(() =>
          import("@tanstack/react-query-devtools").then((m) => ({
              default: m.ReactQueryDevtools,
          })),
      )
    : null;

/** The window's size, kept current. */
function useWindowSize() {
    const read = () => ({
        width: window.innerWidth,
        height: window.innerHeight,
    });
    const [size, setSize] = useState(read);
    useEffect(() => {
        const onResize = () => setSize(read());
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    return size;
}

export default function EditorWorkspace({ isCodegen }: { isCodegen: boolean }) {
    const [appCanvas, setAppCanvas] = useState<OpenMarchCanvas | undefined>(
        undefined,
    );
    const {
        uiSettings: { focussedComponent },
    } = useUiSettingsStore();
    const { isFullscreen } = useFullscreenStore();
    const isTouchMode = useIsTouchMode();
    const windowSize = useWindowSize();
    const [inspectorChoices, setInspectorChoices] = useState<InspectorChoices>({
        side: null,
        drawer: false,
    });
    const inspector = inspectorLayout(
        windowSize.width,
        windowSize.height,
        isTouchMode,
        inspectorChoices,
    );
    const drawerShown = inspector.presentation === "drawer";
    const setInspectorOpen = useCallback(
        (open: boolean) =>
            setInspectorChoices((choices) =>
                drawerShown
                    ? { ...choices, drawer: open }
                    : { ...choices, side: open },
            ),
        [drawerShown],
    );

    useEffect(() => {
        void ensureIcuFormatter();
    }, []);

    // iPads and phones: audio may only start during a press.
    useEffect(() => startAudioUnlock(() => [audioContextRef]), []);

    /**
     * Invalidate history queries when a mutation is added.
     * This is to keep the UI fresh for when an undo/redo is available.
     */
    useEffect(() => {
        const unsubscribe = queryClient
            .getMutationCache()
            .subscribe((event) => {
                if (event?.type === "updated") {
                    void queryClient.invalidateQueries({
                        queryKey: historyKeys.all(),
                    });
                }
            });
        return () => unsubscribe();
    }, []);

    useEffect(() => {
        if (appCanvas && isCodegen) {
            void window.electron.codegen.clearMouseActions();
            const cleanup = attachCodegenListeners(appCanvas);
            return cleanup;
        }
    }, [appCanvas, isCodegen]);

    useEffect(() => {
        createAllUndoTriggers(db).catch((error) => {
            console.error("Error creating undo triggers:", error);
        });
    }, []);

    const timelineFocussedClass = clsx({
        "opacity-30": focussedComponent === "timeline",
    });

    return (
        <QueryClientProvider client={queryClient}>
            {ReactQueryDevtools && (
                <Suspense fallback={null}>
                    <ReactQueryDevtools initialIsOpen={false} />
                </Suspense>
            )}
            <TooltipProvider delayDuration={500} skipDelayDuration={500}>
                <IsPlayingProvider>
                    <SelectedPageProvider>
                        <SelectedMarchersProvider>
                            <SelectedAudioFileProvider>
                                <StateInitializer />
                                <FileActionHandlers />
                                <EditorActionHandlers />
                                <ExportCoordinatesModal />
                                <SvgPreviewHandler />
                                <TitleBar showControls />
                                <FocusNotice />
                                <div
                                    id="app"
                                    className="relative flex h-full min-h-0 w-full gap-8 px-8 pb-8"
                                >
                                    <div
                                        id="workspace"
                                        className="relative flex h-full min-h-0 w-full min-w-0 flex-col gap-8"
                                    >
                                        <div className={timelineFocussedClass}>
                                            <Toolbar />
                                        </div>
                                        <div
                                            className={clsx(
                                                "relative flex h-full min-h-0 min-w-0 gap-8",
                                                timelineFocussedClass,
                                            )}
                                        >
                                            {!isFullscreen && (
                                                <>
                                                    <Sidebar />
                                                    <SidebarModal />
                                                </>
                                            )}
                                            <Canvas
                                                onCanvasReady={setAppCanvas}
                                            />
                                            <CanvasZoomControls
                                                canvas={appCanvas}
                                            />
                                        </div>
                                        <TimelineContainer />
                                    </div>
                                    {!isFullscreen && (
                                        <InspectorDock
                                            layout={inspector}
                                            onOpenChange={setInspectorOpen}
                                            className={timelineFocussedClass}
                                        >
                                            <Inspector />
                                        </InspectorDock>
                                    )}
                                </div>
                                <Toaster />
                            </SelectedAudioFileProvider>
                        </SelectedMarchersProvider>
                    </SelectedPageProvider>
                </IsPlayingProvider>
            </TooltipProvider>
        </QueryClientProvider>
    );
}
