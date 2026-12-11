import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/index.css";
// Load every weight the UI uses, or Chromium fakes medium/semibold/bold by smearing 400.
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/500.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource/dm-mono/400.css";
import "@fontsource/dm-mono/500.css";
import { installClickFocusMarker } from "@/utilities/clickFocus";
import { startInputModeTracking } from "@/stores/InputModeStore";

installClickFocusMarker();

const isSettingsWindow = window.location.hash === "#settings";

// The 3D View window loads this bundle with `?view=3d` (ADR 0010 D-3). It
// renders its own root, loaded on demand so neither the editor nor the 3D view
// pays for the other's bundle, and skips the editor's analytics and providers.
const isView3dWindow =
    new URLSearchParams(window.location.search).get("view") === "3d";

// Touch or mouse layout (<html data-input>), for every window
startInputModeTracking();

if (isView3dWindow) {
    void mountView3dWindow();
} else if (isSettingsWindow) {
    void mountSettingsWindow();
} else {
    void mountMainWindow();
}

async function mountView3dWindow() {
    const { default: View3dRoot } = await import("./view3d/window/View3dRoot");
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
        <React.StrictMode>
            <View3dRoot />
        </React.StrictMode>,
    );
}

async function mountSettingsWindow() {
    const [
        { TolgeeProvider },
        { ThemeProvider },
        { default: tolgee, ensureFullTranslations },
        { applyAnalyticsConsent },
        { initEditorModeStore },
        { default: SettingsWindow },
    ] = await Promise.all([
        import("@tolgee/react"),
        import("./context/ThemeContext"),
        import("@/global/singletons/Tolgee"),
        import("@/utilities/analyticsConsent"),
        import("@/stores/EditorModeStore"),
        import("@/settings/SettingsWindow"),
    ]);

    await ensureFullTranslations();

    window.electron
        ?.getLanguage()
        .then((savedLanguage) => {
            if (savedLanguage && savedLanguage !== tolgee.getLanguage()) {
                void tolgee.changeLanguage(savedLanguage);
            }
        })
        .catch(() => undefined);

    initEditorModeStore();

    window.electron?.onSettingsChanged((change) => {
        if (typeof change.language === "string")
            void tolgee.changeLanguage(change.language);
        if (typeof change.optOutAnalytics === "boolean")
            void applyAnalyticsConsent(change.optOutAnalytics, true);
    });

    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
        <React.StrictMode>
            <TolgeeProvider tolgee={tolgee} fallback={null}>
                <ThemeProvider>
                    <SettingsWindow />
                </ThemeProvider>
            </TolgeeProvider>
        </React.StrictMode>,
    );

    postMessage({ payload: "removeLoading" }, "*");
}

async function mountMainWindow() {
    const [
        { TolgeeProvider },
        { ThemeProvider },
        { default: tolgee },
        { applyAnalyticsConsent },
        { initEditorModeStore },
        { initAnalyticsQuestionStore },
        { getInitialBootstrap },
        { default: App },
    ] = await Promise.all([
        import("@tolgee/react"),
        import("./context/ThemeContext"),
        import("@/global/singletons/Tolgee"),
        import("@/utilities/analyticsConsent"),
        import("@/stores/EditorModeStore"),
        import("@/stores/AnalyticsQuestionStore"),
        import("@/global/bootstrap"),
        import("./App"),
    ]);

    const bootstrap = getInitialBootstrap();
    const isPlaywrightSession = Boolean(
        import.meta.env.VITE_PUBLIC_PLAYWRIGHT_SESSION ||
        bootstrap?.env.isPlaywrightSession ||
        window.electron?.isPlaywrightSession,
    );

    // Basic or Expert (UI-19) & analytics question: hydrate synchronously from bootstrap when present
    initEditorModeStore();
    initAnalyticsQuestionStore();

    // Listen for language & analytics changes from other windows
    window.electron?.onSettingsChanged((change) => {
        if (typeof change.language === "string")
            void tolgee.changeLanguage(change.language);
        if (typeof change.optOutAnalytics === "boolean")
            void applyAnalyticsConsent(change.optOutAnalytics, false);
    });

    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
        <React.StrictMode>
            <TolgeeProvider tolgee={tolgee} fallback={null}>
                <ThemeProvider>
                    <App />
                </ThemeProvider>
            </TolgeeProvider>
        </React.StrictMode>,
    );

    postMessage({ payload: "removeLoading" }, "*");

    // Defer non-critical post-paint initialization so first paint is unblocked
    setTimeout(() => {
        if (isPlaywrightSession) {
            void import("./showAssets/modelImport/modelImportTestApi").then(
                (m) => m.installModelImportTestApi(),
            );
        }

        // Recent actions and errors, sent only with a bug report (fork #801)
        void import("@/feedback/editorDiagnostics").then(
            ({ installEditorDiagnostics }) => installEditorDiagnostics(),
        );

        // Apply saved analytics consent only after first paint (loads PostHog/Sentry only if opted in)
        if (bootstrap) {
            if (bootstrap.optOutAnalytics === false) {
                void applyAnalyticsConsent(false, false);
            }
        } else {
            void window.electron
                ?.invoke("settings:get", "optOutAnalytics")
                .then((optOut: unknown) => {
                    if (optOut === false) {
                        void applyAnalyticsConsent(false, false);
                    }
                })
                .catch(() => undefined);

            void window.electron
                ?.getLanguage()
                .then((savedLanguage) => {
                    if (
                        savedLanguage &&
                        savedLanguage !== tolgee.getLanguage()
                    ) {
                        void tolgee.changeLanguage(savedLanguage);
                    }
                })
                .catch((error) => {
                    console.warn("Failed to load saved language:", error);
                });
        }
    }, 0);
}
