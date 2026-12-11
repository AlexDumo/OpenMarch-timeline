import { lazy, Suspense, useEffect, useState } from "react";
import LaunchPage from "@/components/launchpage/LaunchPage";
import CommandPaletteHost from "@/shortcuts/palette/CommandPaletteHost";
import { FileActionHandlers } from "@/shortcuts/FileActionHandlers";
import { SelectedAudioFileProvider } from "@/context/SelectedAudioFileContext";
import { useAlertModalStore } from "./stores/AlertModalStore";
import ErrorBoundary from "./ErrorBoundary";
import tolgee, { ensureFullEnTranslations } from "./global/singletons/Tolgee";
import { isWebBuild } from "./utilities/webBuild";
import { useLoadFileErrorHandler } from "./hooks/useLoadFileErrorHandler";
import { version as currentVersion } from "../package.json";
import { shouldShowUpdateNotification } from "./utilities/updateNotification";
import { useOnScreenKeyboard } from "./hooks/useOnScreenKeyboard";

const EditorWorkspace = lazy(() =>
    ensureFullEnTranslations().then(() => import("./EditorWorkspace")),
);
const ShortcutDispatcher = lazy(() => import("@/shortcuts/ShortcutDispatcher"));
const LongPressGuard = lazy(() => import("@/components/ui/LongPressGuard"));
const AnalyticsOptInModal = lazy(() =>
    ensureFullEnTranslations().then(
        () => import("./components/AnalyticsOptInModal"),
    ),
);
const AlertModal = lazy(() =>
    ensureFullEnTranslations().then(() => import("./components/AlertModal")),
);
const WebWelcomeModal = isWebBuild
    ? lazy(() =>
          ensureFullEnTranslations().then(
              () => import("./components/WebWelcomeModal"),
          ),
      )
    : null;
const WebSettingsSheet = isWebBuild
    ? lazy(() =>
          ensureFullEnTranslations().then(
              () => import("./components/WebSettingsSheet"),
          ),
      )
    : null;
const WebHomeScreenPrompt = isWebBuild
    ? lazy(() =>
          ensureFullEnTranslations().then(
              () => import("./components/web/WebHomeScreenPrompt"),
          ),
      )
    : null;
const WebVersionsDialog = isWebBuild
    ? lazy(() =>
          ensureFullEnTranslations().then(
              () => import("./components/web/WebVersionsDialog"),
          ),
      )
    : null;

function AlertModalHost() {
    const isOpen = useAlertModalStore((s) => s.isOpen);
    if (!isOpen) return null;
    return (
        <Suspense fallback={null}>
            <AlertModal />
        </Suspense>
    );
}

function App() {
    useLoadFileErrorHandler();
    const [databaseIsReady, setDatabaseIsReady] = useState(false);
    const [analyticsConsent, setAnalyticsConsent] = useState<
        boolean | null | "pending"
    >("pending");
    const [deferredReady, setDeferredReady] = useState(false);

    useOnScreenKeyboard();

    useEffect(() => {
        const timer = setTimeout(() => setDeferredReady(true), 0);
        return () => clearTimeout(timer);
    }, []);

    // Check if running in codegen mode
    const isCodegen = window.electron.isCodegen;
    if (isCodegen) {
        // eslint-disable-next-line no-console
        console.log("🎭 React app running in Playwright Codegen mode");
    }

    useEffect(() => {
        // Check if database is ready
        void window.electron.databaseIsReady().then((result: boolean) => {
            setDatabaseIsReady(result);
        });
    }, []);

    useEffect(() => {
        const previousVersion = localStorage.getItem("openmarch:lastVersion");
        localStorage.setItem("openmarch:lastVersion", currentVersion);

        if (shouldShowUpdateNotification(previousVersion, currentVersion)) {
            void import("sonner").then(({ toast }) => {
                toast.info(`OpenMarch updated to v${currentVersion}`, {
                    duration: 10_000,
                    action: {
                        label: "Release notes",
                        onClick: () =>
                            window.electron.openExternal(
                                "https://openmarch.com/download/#releases",
                            ),
                    },
                });
            });
        }
    }, []);

    useEffect(() => {
        void window.electron
            .invoke("settings:get", "optOutAnalytics")
            .then((optOut) => {
                if (optOut === undefined) {
                    setAnalyticsConsent(null);
                } else {
                    setAnalyticsConsent(!optOut);
                    if (optOut === false) {
                        setTimeout(() => {
                            void import("@/utilities/analyticsConsent")
                                .then(({ applyAnalyticsConsent }) =>
                                    applyAnalyticsConsent(false),
                                )
                                .catch(() => undefined);
                        }, 0);
                    }
                }
            });
    }, []);

    // Inject Tolgee API key only when developer in-context tools are enabled (deferred)
    useEffect(() => {
        const timer = setTimeout(() => {
            async function injectTolgeeApiKey() {
                const tolgeeDevTools = await window.electron.invoke(
                    "settings:get",
                    "tolgeeDevTools",
                );
                if (!tolgeeDevTools) return;
                const tolgeeApiKey = await window.electron.invoke(
                    "settings:get",
                    "tolgeeApiKey",
                );
                if (tolgeeApiKey) {
                    tolgee.updateOptions({
                        apiKey: tolgeeApiKey,
                    });
                    const { InContextTools } =
                        await import("@tolgee/web/tools");
                    tolgee.addPlugin(InContextTools());
                }
            }
            void injectTolgeeApiKey();
        }, 0);
        return () => clearTimeout(timer);
    }, []);

    return (
        <ErrorBoundary>
            <main className="app-frame bg-bg-1 text-text outline-accent fixed inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden font-sans">
                {analyticsConsent === null && !isCodegen && (
                    <Suspense fallback={null}>
                        <AnalyticsOptInModal
                            onChoice={(choice) => setAnalyticsConsent(choice)}
                        />
                    </Suspense>
                )}
                {/* Codegen mode indicator */}
                {isCodegen && (
                    <div className="bg-yellow px-16 py-8 text-center font-bold text-black">
                        🎭 PLAYWRIGHT CODEGEN MODE - Recording test actions
                    </div>
                )}
                <AlertModalHost />
                {WebWelcomeModal && (
                    <Suspense fallback={null}>
                        <WebWelcomeModal />
                    </Suspense>
                )}
                {WebSettingsSheet && (
                    <Suspense fallback={null}>
                        <WebSettingsSheet />
                    </Suspense>
                )}
                {WebHomeScreenPrompt && (
                    <Suspense fallback={null}>
                        <WebHomeScreenPrompt />
                    </Suspense>
                )}
                {WebVersionsDialog && (
                    <Suspense fallback={null}>
                        <WebVersionsDialog />
                    </Suspense>
                )}
                {deferredReady && (
                    <Suspense fallback={null}>
                        <ShortcutDispatcher />
                        <LongPressGuard />
                    </Suspense>
                )}
                <CommandPaletteHost />
                {/* Always show LaunchPage when no file is selected, regardless of database state */}
                {!databaseIsReady ? (
                    <SelectedAudioFileProvider>
                        <FileActionHandlers />
                        <LaunchPage setDatabaseIsReady={setDatabaseIsReady} />
                    </SelectedAudioFileProvider>
                ) : (
                    <Suspense fallback={null}>
                        <EditorWorkspace isCodegen={isCodegen} />
                    </Suspense>
                )}
            </main>
        </ErrorBoundary>
    );
}

export default App;
