import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/index.css";
// Load every weight the UI uses, or Chromium fakes medium/semibold/bold by smearing 400.
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/500.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource/dm-mono/400.css";
import "@fontsource/dm-mono/500.css";
import { ThemeProvider } from "./context/ThemeContext";
import { TolgeeProvider } from "@tolgee/react";
import tolgee, { ensureFullEnTranslations } from "@/global/singletons/Tolgee";
import { startInputModeTracking } from "@/stores/InputModeStore";

const isSettingsWindow = window.location.hash === "#settings";
const SettingsWindow = isSettingsWindow
    ? lazy(() =>
          ensureFullEnTranslations().then(
              () => import("@/settings/SettingsWindow"),
          ),
      )
    : null;

// Load saved language from electron store on app start
window.electron
    ?.getLanguage()
    .then((savedLanguage) => {
        if (savedLanguage && savedLanguage !== "en") {
            void tolgee.changeLanguage(savedLanguage);
        }
    })
    .catch((error) => {
        console.warn("Failed to load saved language:", error);
    });

// Listen for language and analytics changes from other windows
window.electron?.onSettingsChanged((change) => {
    if (typeof change.language === "string")
        void tolgee.changeLanguage(change.language);
    if (typeof change.optOutAnalytics === "boolean") {
        const optOut = change.optOutAnalytics;
        void import("@/utilities/analyticsConsent")
            .then(({ applyAnalyticsConsent }) => applyAnalyticsConsent(optOut))
            .catch(() => undefined);
    }
});

// Defer full translation catalog until after first paint
setTimeout(() => {
    void ensureFullEnTranslations();
}, 0);

// Touch or mouse layout (<html data-input>), for every window
startInputModeTracking();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
        <TolgeeProvider
            tolgee={tolgee}
            fallback="Loading..." // loading fallback
        >
            <ThemeProvider>
                {SettingsWindow ? (
                    <Suspense fallback={null}>
                        <SettingsWindow />
                    </Suspense>
                ) : (
                    <App />
                )}
            </ThemeProvider>
        </TolgeeProvider>
    </React.StrictMode>,
);

postMessage({ payload: "removeLoading" }, "*");
