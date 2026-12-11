import { lazy, Suspense, useEffect, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { reportWindowLoaded } from "@/analytics/usageEvents";
import LaunchPage from "@/components/launchpage/LaunchPage";
import CommandPaletteHost from "@/shortcuts/palette/CommandPaletteHost";
import { FileActionHandlers } from "@/shortcuts/FileActionHandlers";
import { SelectedAudioFileProvider } from "@/context/SelectedAudioFileContext";
import { useUiSettingsStore } from "./stores/UiSettingsStore";
import Toaster from "./components/ui/Toaster";
import { useEditorModeStore } from "./stores/EditorModeStore";
import ErrorBoundary from "./ErrorBoundary";
import { queryClient } from "./global/queryClient";
import {
    nameOpenShow,
    showClosed,
    showNameFromPath,
    showOpened,
} from "./agents/openShow";
import tolgee, {
    enableTolgeeDevTools,
    ensureFullTranslations,
} from "./global/singletons/Tolgee";
import { canSendReports, useReportDrawerStore } from "./feedback/openReport";
import { isWebBuild } from "./utilities/webBuild";
import { useLoadFileErrorHandler } from "./hooks/useLoadFileErrorHandler";
import { version as currentVersion } from "../package.json";
import { shouldShowUpdateNotification } from "./utilities/updateNotification";
import { shouldShowWelcomeFlow } from "./components/welcome/welcomeFlowSteps";
import { useAnalyticsQuestionStore } from "./stores/AnalyticsQuestionStore";
import { useOnScreenKeyboard } from "./hooks/useOnScreenKeyboard";
import WindowTooSmallNotice from "@/components/layout/WindowTooSmallNotice";
import { useWindowSize } from "./hooks/useWindowSize";
import { siteUrl } from "@/global/siteUrl";
import { useAlertModalStore } from "./stores/AlertModalStore";
import { useHelpDialogStore } from "./stores/HelpDialogStore";
import { useShortcutsDialogStore } from "./stores/ShortcutsDialogStore";
import { useMusicXmlChecksStore } from "./stores/MusicXmlChecksStore";
import { getInitialBootstrap } from "./global/bootstrap";

const EditorWorkspace = lazy(() =>
    ensureFullTranslations().then(() => import("./EditorWorkspace")),
);
const ShortcutDispatcher = lazy(() => import("@/shortcuts/ShortcutDispatcher"));
const LongPressGuard = lazy(() => import("@/components/ui/LongPressGuard"));
const CheckForUpdatesHandler = lazy(
    () => import("@/updates/CheckForUpdatesHandler"),
);
const WelcomeScreen = lazy(() => import("./components/welcome/WelcomeScreen"));
const AlertModal = lazy(() =>
    ensureFullTranslations().then(() => import("./components/AlertModal")),
);
const ConvertShowDialog = lazy(() =>
    ensureFullTranslations().then(
        () => import("./components/ConvertShowDialog"),
    ),
);
const ShortcutsDialog = lazy(() =>
    ensureFullTranslations().then(() => import("./components/ShortcutsDialog")),
);
const HelpDialog = lazy(() =>
    ensureFullTranslations().then(() => import("./components/help/HelpDialog")),
);
const MusicXmlChecksDialog = lazy(() =>
    ensureFullTranslations().then(
        () => import("./components/music/MusicXmlChecksDialog"),
    ),
);
const DrillImportFailedDialog = lazy(() =>
    ensureFullTranslations().then((_) =>
        import("./drillImport/DrillImportNotices").then((m) => ({
            default: m.DrillImportFailedDialog,
        })),
    ),
);
const ReportDrawerBundle = lazy(() =>
    ensureFullTranslations().then(() =>
        import("./feedback/ReportDrawer").then((m) => ({
            default: function ReportDrawerAndBar({
                placement,
            }: {
                placement: "overlay" | "sheet";
            }) {
                return (
                    <>
                        <m.ReportRecordingBar />
                        <m.default placement={placement} />
                    </>
                );
            },
        })),
    ),
);
const WebWelcomeModal = lazy(() => import("./components/WebWelcomeModal"));
const WebSettingsSheet = lazy(() => import("./components/WebSettingsSheet"));
const WebHomeScreenPrompt = lazy(
    () => import("./components/web/WebHomeScreenPrompt"),
);
const WebVersionsDialog = lazy(
    () => import("./components/web/WebVersionsDialog"),
);
const ReactQueryDevtools = import.meta.env.DEV
    ? lazy(() =>
          import("@tanstack/react-query-devtools").then((m) => ({
              default: m.ReactQueryDevtools,
          })),
      )
    : null;

// eslint-disable-next-line max-lines-per-function
function App() {
    useLoadFileErrorHandler();
    const initialBootstrap = getInitialBootstrap();
    const [databaseIsReady, setDatabaseIsReady] = useState(
        () => initialBootstrap?.databaseIsReady ?? false,
    );
    /** Whether the window knows if a show is open: agents' calls wait for it (`app_closed`) */
    const [showStateKnown, setShowStateKnown] = useState(
        () => initialBootstrap !== null,
    );
    /** Whether a show was open as this window loaded, rather than opened in it since */
    const [showOpenAtLoad, setShowOpenAtLoad] = useState(
        () => initialBootstrap?.databaseIsReady ?? false,
    );
    const [drawerShown, setDrawerShown] = useState(false);
    const [agentsEnabled, setAgentsEnabled] = useState(
        () => initialBootstrap?.agentsEnabled ?? false,
    );
    const [postPaintReady, setPostPaintReady] = useState(false);

    const editorModeLoaded = useEditorModeStore((s) => s.loaded);
    const editorMode = useEditorModeStore((s) => s.mode);
    const analyticsQuestion = useAnalyticsQuestionStore((s) => s.status);
    const alertOpen = useAlertModalStore((s) => s.isOpen);
    const helpOpen = useHelpDialogStore((s) => s.open);
    const shortcutsOpen = useShortcutsDialogStore((s) => s.open);
    const musicXmlOpen = useMusicXmlChecksStore((s) => s.open);
    const reportActive = useReportDrawerStore((s) => s.open || s.recording);

    // Setup isn't finished (no mode, or the analytics question unanswered) but
    // a show opened at launch: the welcome flow comes first (desktop only; the
    // launch page shows it when no show is open).
    const welcomeBeforeShow =
        !isWebBuild &&
        databaseIsReady &&
        shouldShowWelcomeFlow({
            loaded: editorModeLoaded,
            mode: editorMode,
            analytics: analyticsQuestion,
        });
    const fetchUiSettings = useUiSettingsStore((s) => s.fetchUiSettings);
    const windowSize = useWindowSize();

    useOnScreenKeyboard();

    // Check if running in codegen mode
    const isCodegen = window.electron.isCodegen;
    if (isCodegen) {
        // eslint-disable-next-line no-console
        console.log("🎭 React app running in Playwright Codegen mode");
    }

    // Mount non-critical listeners and prefetch full translations after first paint.
    useEffect(() => {
        const timer = setTimeout(() => {
            setPostPaintReady(true);
            void ensureFullTranslations().catch(() => undefined);
        }, 0);
        return () => clearTimeout(timer);
    }, []);

    useEffect(() => {
        if (initialBootstrap) {
            reportWindowLoaded(initialBootstrap.databaseIsReady);
            return;
        }
        // Check if database is ready
        void window.electron.databaseIsReady().then((result: boolean) => {
            setDatabaseIsReady(result);
            setShowStateKnown(true);
            setShowOpenAtLoad(result);
            // Only here, as the window loads: opening, creating or closing a show reloads it,
            // and the page being left must not report the show it hands over
            reportWindowLoaded(result);
        });
    }, [initialBootstrap]);

    useEffect(() => {
        const previousVersion = localStorage.getItem("openmarch:lastVersion");
        localStorage.setItem("openmarch:lastVersion", currentVersion);

        if (shouldShowUpdateNotification(previousVersion, currentVersion)) {
            toast.info(tolgee.t("app.updated", { version: currentVersion }), {
                duration: 10_000,
                action: {
                    label: tolgee.t("app.releaseNotes"),
                    onClick: () =>
                        window.electron.openExternal(
                            siteUrl("/download/#releases"),
                        ),
                },
            });
        }
    }, []);

    useEffect(() => {
        if (!databaseIsReady && !postPaintReady) return;
        fetchUiSettings();
    }, [databaseIsReady, postPaintReady, fetchUiSettings]);

    // Each open gives the show a new id for agents (ADR 0022 §4 "Which show")
    useEffect(() => {
        if (!databaseIsReady) {
            showClosed();
            return;
        }
        const { id } = showOpened();
        void window.electron
            ?.databaseGetPath?.()
            .then((path: string | null | undefined) =>
                nameOpenShow(id, showNameFromPath(path)),
            )
            .catch(() => undefined);
    }, [databaseIsReady]);

    // Keep agentsEnabled in sync with Settings without eagerly loading agentBridge when off
    useEffect(() => {
        if (isWebBuild) return;
        let active = true;
        if (!initialBootstrap) {
            void window.electron
                ?.invoke("settings:get", "agentsEnabled")
                .then((val: unknown) => {
                    if (active && val === true) setAgentsEnabled(true);
                })
                .catch(() => undefined);
        }
        const unsubscribe = window.electron?.onSettingsChanged?.((change) => {
            if ("agentsEnabled" in change) {
                setAgentsEnabled(change.agentsEnabled === true);
            }
        });
        return () => {
            active = false;
            unsubscribe?.();
        };
    }, [initialBootstrap]);

    // Agents' calls (ADR 0022): lazy-load the bridge (and tool catalog) only when Agents is on
    useEffect(() => {
        if (isWebBuild || !showStateKnown || !agentsEnabled) return;
        let cancelled = false;
        let stop: (() => void) | undefined;
        void import("./agents/agentBridge")
            .then(({ startAgentBridge }) => {
                if (cancelled) return;
                stop = startAgentBridge();
            })
            .catch((error) => {
                console.error("Failed to start agent bridge:", error);
            });
        return () => {
            cancelled = true;
            stop?.();
        };
    }, [showStateKnown, agentsEnabled]);

    // Inject Tolgee API key only for translators who turned on Tolgee DevTools
    useEffect(() => {
        async function injectTolgeeApiKey() {
            const tolgeeDevTools = initialBootstrap
                ? initialBootstrap.tolgeeDevTools
                : await window.electron.invoke(
                      "settings:get",
                      "tolgeeDevTools",
                  );
            if (!tolgeeDevTools) return;
            const tolgeeApiKey = initialBootstrap
                ? initialBootstrap.tolgeeApiKey
                : await window.electron.invoke("settings:get", "tolgeeApiKey");
            if (typeof tolgeeApiKey === "string" && tolgeeApiKey) {
                await enableTolgeeDevTools(tolgeeApiKey);
            }
        }
        void injectTolgeeApiKey();
    }, [initialBootstrap]);

    return (
        <ErrorBoundary>
            <QueryClientProvider client={queryClient}>
                {ReactQueryDevtools && postPaintReady && (
                    <Suspense fallback={null}>
                        <ReactQueryDevtools initialIsOpen={false} />
                    </Suspense>
                )}
                <main className="app-frame bg-bg-1 text-text outline-accent fixed inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden font-sans">
                    {/* Codegen mode indicator */}
                    {isCodegen && (
                        <div className="bg-yellow px-16 py-8 text-center font-bold text-black">
                            {tolgee.t("app.codegenBanner")}
                        </div>
                    )}
                    {alertOpen && (
                        <Suspense fallback={null}>
                            <AlertModal />
                        </Suspense>
                    )}
                    {isWebBuild && (
                        <Suspense fallback={null}>
                            <WebWelcomeModal />
                            <WebSettingsSheet />
                            <WebHomeScreenPrompt />
                            <WebVersionsDialog />
                        </Suspense>
                    )}
                    {postPaintReady && (
                        <Suspense fallback={null}>
                            <ConvertShowDialog />
                            <DrillImportFailedDialog />
                        </Suspense>
                    )}
                    {canSendReports && reportActive && (
                        <Suspense fallback={null}>
                            <ReportDrawerBundle
                                placement={drawerShown ? "sheet" : "overlay"}
                            />
                        </Suspense>
                    )}
                    {postPaintReady && (
                        <Suspense fallback={null}>
                            <ShortcutDispatcher />
                            {!isWebBuild && <CheckForUpdatesHandler />}
                            <LongPressGuard />
                        </Suspense>
                    )}
                    <CommandPaletteHost />
                    {shortcutsOpen && (
                        <Suspense fallback={null}>
                            <ShortcutsDialog />
                        </Suspense>
                    )}
                    {helpOpen && (
                        <Suspense fallback={null}>
                            <HelpDialog />
                        </Suspense>
                    )}
                    {musicXmlOpen && (
                        <Suspense fallback={null}>
                            <MusicXmlChecksDialog />
                        </Suspense>
                    )}
                    <WindowTooSmallNotice size={windowSize} />
                    {/* Always show LaunchPage when no file is selected, regardless of database state */}
                    {!databaseIsReady ? (
                        <SelectedAudioFileProvider>
                            <FileActionHandlers />
                            <LaunchPage
                                setDatabaseIsReady={setDatabaseIsReady}
                            />
                        </SelectedAudioFileProvider>
                    ) : welcomeBeforeShow ? (
                        <Suspense fallback={null}>
                            <WelcomeScreen />
                        </Suspense>
                    ) : (
                        <Suspense fallback={null}>
                            <EditorWorkspace
                                showOpenAtLoad={showOpenAtLoad}
                                windowSize={windowSize}
                                onDrawerPresentationChange={setDrawerShown}
                            />
                        </Suspense>
                    )}
                    {/* Mounted eagerly so early update/error toasts are never dropped */}
                    <Toaster />
                </main>
            </QueryClientProvider>
        </ErrorBoundary>
    );
}

export default App;
