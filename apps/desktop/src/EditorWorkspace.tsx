import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import clsx from "clsx";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import AddDrillDialog from "@/drillImport/AddDrillDialog";
import { threeZoomControls } from "@/field/three/fieldNavigation";
import { useRecordPathStore } from "@/pathways/recordPathStore";
import {
    reportExtras,
    takeDrillImportReportOnLoad,
} from "@/drillImport/importReport";
import {
    checkDrillImport,
    DrillImportCheckCard,
} from "@/drillImport/DrillImportNotices";
import Toolbar, { PreviewToolbar } from "@/components/toolbar/Toolbar";
import Inspector from "@/components/inspector/Inspector";
import SidebarModal from "@/components/sidebar/SidebarModal";
import { SelectedPageProvider } from "@/context/SelectedPageContext";
import { SelectedMarchersProvider } from "@/context/SelectedMarchersContext";
import { IsPlayingProvider } from "@/context/IsPlayingContext";
import StateInitializer from "@/components/singletons/StateInitializer";
import { View3dPublisher } from "@/view3d/sync/useView3dPublisher";
import TimelineResolverHost from "@/timeline/TimelineResolverHost";
import ExportCoordinatesModal from "@/components/exporting/ExportCoordinatesModal";
import ModelFileDrop from "@/components/items/modelImport/ModelFileDrop";
import { configureModelImportSession } from "@/showAssets/modelImport/review/modelImportSession";
import { appModelImportDeps } from "@/showAssets/modelImport/review/modelImportSessionApp";
import { EditorActionHandlers } from "@/shortcuts/ActionHandlers";
import { FileActionHandlers } from "@/shortcuts/FileActionHandlers";
import TimelineContainer from "@/components/timeline/TimelineContainer";
import { TimelineSplitter } from "@/components/timeline/TimelineSplitter";
import { useTempoModeStore } from "@/tempo/tempoModeStore";
import { SelectedAudioFileProvider } from "@/context/SelectedAudioFileContext";
import WorkingCopyConflictDialog from "@/components/workingCopy/WorkingCopyConflictDialog";
import TitleBar from "@/components/titlebar/TitleBar";
import { useSnapOnWhenFileOpens } from "./hooks/useSnapOnWhenFileOpens";
import CanvasZoomControls from "@/components/canvas/CanvasZoomControls";
import FieldDisplayBar from "@/components/canvas/display/FieldDisplayBar";
import Sidebar from "@/components/sidebar/Sidebar";
import SvgPreviewHandler from "./utilities/SvgPreviewHandler";
import { useIsPreviewMode } from "./stores/PreviewModeStore";
import { PreviewModeHost } from "./components/preview/PreviewMode";
import { useIsFieldEditMode } from "./field/editMode/fieldEditModeStore";
import { queryClient } from "./global/queryClient";
import { createAllUndoTriggers, resetTimelineChangeLog } from "./db-functions";
import { resetHistorySteps } from "./db-functions/historySteps";
import {
    historyKeys,
    refreshAfterStoredCounts,
} from "./hooks/queries/useHistory";
import tolgee from "./global/singletons/Tolgee";
import { useIsTouchMode } from "./stores/InputModeStore";
import { startAudioUnlock } from "./utilities/audioUnlock";
import { audioContextRef } from "@/components/timeline/audio/AudioPlayer";
import {
    inspectorLayout,
    type InspectorChoices,
} from "./utilities/inspectorLayout";
import InspectorDock from "@/components/layout/InspectorDock";
import { db } from "./global/database/db";

// The field's own chunk, so the launch page doesn't load three.js
const ThreeField = lazy(() => import("@/field/three/ThreeField"));

// The Props panel's model import (fork #999) runs in a worker and saves through this client
configureModelImportSession(appModelImportDeps(queryClient));

export interface EditorWorkspaceProps {
    showOpenAtLoad: boolean;
    windowSize: { width: number; height: number };
    onDrawerPresentationChange: (drawerShown: boolean) => void;
}

// eslint-disable-next-line max-lines-per-function
export default function EditorWorkspace({
    showOpenAtLoad,
    windowSize,
    onDrawerPresentationChange,
}: EditorWorkspaceProps) {
    // Preview watches the show: no toolbar, sidebar or inspector
    const preview = useIsPreviewMode();
    const isTouchMode = useIsTouchMode();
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

    useEffect(() => {
        onDrawerPresentationChange(drawerShown);
    }, [drawerShown, onDrawerPresentationChange]);

    const setInspectorOpen = useCallback(
        (open: boolean) =>
            setInspectorChoices((choices) =>
                drawerShown
                    ? { ...choices, drawer: open }
                    : { ...choices, side: open },
            ),
        [drawerShown],
    );

    // iPads and phones: audio may only start during a press.
    useEffect(() => startAudioUnlock(() => [audioContextRef]), []);

    // A show just made from another app's drill: say once which pages to check, in the window
    // the show loads in (the wizard's own window reloads once the show is saved)
    useEffect(() => {
        const report = takeDrillImportReportOnLoad(showOpenAtLoad);
        if (!report) return;
        const shown = report.pages.slice(0, 12);
        const lead =
            report.notices === 0
                ? tolgee.t("app.drillImportedClean")
                : // Every notice is about the whole show: no page to name
                  report.pages.length === 0
                  ? tolgee.t("app.drillImportedShow", { count: report.notices })
                  : tolgee.t("app.drillImported", {
                        count: report.notices,
                        pages:
                            shown.join(", ") +
                            (report.pages.length > shown.length ? ", …" : ""),
                    });
        const extras = reportExtras(report, (key, params) =>
            tolgee.t(key, params as Record<string, string | number>),
        );
        checkDrillImport({ lines: [lead, ...extras], source: "new show" });
    }, [showOpenAtLoad]);

    // A forgotten Snap toggle doesn't carry into the file just opened or made
    useSnapOnWhenFileOpens(true);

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

    useEffect(() => refreshAfterStoredCounts(queryClient), []);

    useEffect(() => {
        createAllUndoTriggers(db).catch((error) => {
            console.error("Error creating undo triggers:", error);
        });
    }, []);

    // Who made each undo step is kept for the open show only: steps from before an open count as
    // the person's, and an agent's step ids from another show are unknown (ADR 0022 §5)
    useEffect(() => resetHistorySteps(), []);

    useEffect(() => {
        // A file was just opened (the window reloads on every open): drop change-log rows left by
        // writes outside the wrapper, such as migrations or repair, and have listeners cold-build
        resetTimelineChangeLog(db).catch((error) => {
            console.error("Error clearing the timeline change log:", error);
        });
    }, []);

    // Tempo mode: the tempo lanes are the only thing in focus; the rest steps back and
    // takes no input until tempo mode is done
    const tempoMode = useTempoModeStore((s) => s.on);
    const fieldEditing = useIsFieldEditMode();
    const tempoModeClass = clsx(
        "transition-opacity duration-200",
        tempoMode && "pointer-events-none opacity-30 select-none",
    );
    // Record mode (Record path, owner 2026-12-03): only the field and its Record bar take input;
    // the rest is shaded and inert until Done, so it's plain takes are still being recorded. The
    // timeline is shaded less: its red band is where the takes record.
    const recordMode = useRecordPathStore((s) => s.phase !== "idle");
    const recordModeClass = clsx(
        "transition-opacity duration-200",
        recordMode && "pointer-events-none opacity-30 select-none",
    );

    return (
        <>
            <AddDrillDialog />
            <DrillImportCheckCard />
            <TooltipProvider delayDuration={500} skipDelayDuration={500}>
                <IsPlayingProvider>
                    <SelectedPageProvider>
                        <SelectedMarchersProvider>
                            <SelectedAudioFileProvider>
                                <StateInitializer />
                                <FileActionHandlers />
                                <EditorActionHandlers />
                                <ModelFileDrop />
                                <ExportCoordinatesModal />
                                {/* Below SelectedMarchersProvider: its page bridge moves the
                                    playhead to a page in the same commit before the provider
                                    drops hidden marchers (fork #1552) */}
                                <TimelineResolverHost />
                                <View3dPublisher />
                                <SvgPreviewHandler />
                                <PreviewModeHost />
                                <TitleBar showControls />
                                <WorkingCopyConflictDialog />
                                <div
                                    id="app"
                                    className="relative flex h-full min-h-0 w-full gap-8 px-8 pb-8"
                                >
                                    <div
                                        id="workspace"
                                        className="relative flex h-full min-h-0 w-full min-w-0 flex-col gap-8"
                                    >
                                        {preview ? (
                                            // Only the workspace switch, to go back, and the 3D View
                                            <PreviewToolbar />
                                        ) : (
                                            <div
                                                className={clsx(
                                                    tempoModeClass,
                                                    recordModeClass,
                                                )}
                                                inert={tempoMode || recordMode}
                                            >
                                                <Toolbar
                                                    tempoMode={tempoMode}
                                                    tempoModeClass={
                                                        tempoModeClass
                                                    }
                                                />
                                            </div>
                                        )}
                                        <div
                                            className={clsx(
                                                "relative flex h-full min-h-0 min-w-0 gap-8",
                                                tempoModeClass,
                                                // the taller tempo pane can leave the sidebar short
                                                tempoMode && "overflow-hidden",
                                            )}
                                            inert={tempoMode}
                                        >
                                            {!preview && (
                                                <div
                                                    className={clsx(
                                                        "flex h-full min-h-0 shrink-0",
                                                        recordModeClass,
                                                    )}
                                                    inert={recordMode}
                                                >
                                                    <Sidebar />
                                                    <SidebarModal />
                                                </div>
                                            )}
                                            <Suspense>
                                                <ThreeField />
                                            </Suspense>
                                            {/* The Edit field mode holds the view still, fitted inside its rulers */}
                                            {!fieldEditing && (
                                                <>
                                                    <CanvasZoomControls
                                                        canvas={
                                                            threeZoomControls
                                                        }
                                                    />
                                                    <FieldDisplayBar />
                                                </>
                                            )}
                                        </div>
                                        <TimelineSplitter>
                                            <div
                                                className={clsx(
                                                    "flex min-h-0 flex-1 flex-col transition-opacity duration-200",
                                                    recordMode &&
                                                        "pointer-events-none opacity-60 select-none",
                                                )}
                                                inert={recordMode}
                                            >
                                                <TimelineContainer />
                                            </div>
                                        </TimelineSplitter>
                                    </div>
                                    {!preview && (
                                        <InspectorDock
                                            layout={inspector}
                                            onOpenChange={setInspectorOpen}
                                            className={clsx(
                                                tempoModeClass,
                                                recordModeClass,
                                            )}
                                            inert={tempoMode || recordMode}
                                        >
                                            <Inspector />
                                        </InspectorDock>
                                    )}
                                </div>
                            </SelectedAudioFileProvider>
                        </SelectedMarchersProvider>
                    </SelectedPageProvider>
                </IsPlayingProvider>
            </TooltipProvider>
        </>
    );
}
