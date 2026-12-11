import {
    Tolgee,
    FormatSimple,
    TolgeeInstance,
    PluginTools,
    TolgeePlugin,
} from "@tolgee/react";
import launchEn from "virtual:launch-en";

const TOLGEE_API_URL = "https://app.tolgee.io";

export const RemoveInContextTools =
    (): TolgeePlugin => (tolgee: TolgeeInstance, tools: PluginTools) => {
        tools.setDevBackend(undefined);
        tools.setUi(undefined);
        tools.setObserver(undefined);

        return tolgee;
    };

// Check if running in Playwright test environment
const isPlaywrightSession = (): boolean => {
    if (import.meta.env.VITE_PUBLIC_PLAYWRIGHT_SESSION) {
        return true;
    }
    try {
        return (
            typeof window !== "undefined" &&
            !!window.electron?.isPlaywrightSession
        );
    } catch {
        return false;
    }
};

/** Vitest and other non-browser test runners: avoid Tolgee dev backend window listeners. */
const isUnitTestEnvironment = (): boolean => import.meta.env.VITEST === true;

const isOfflineTolgeeEnvironment = (): boolean =>
    isPlaywrightSession() || isUnitTestEnvironment();

const tolgeeBuilder = Tolgee().use(FormatSimple());

if (isOfflineTolgeeEnvironment()) {
    tolgeeBuilder.use(RemoveInContextTools());
}

const tolgee = tolgeeBuilder.init({
    language: "en",
    fallbackLanguage: "en",
    // Disable API URL in tests to prevent external network calls and dev-backend timers
    apiUrl: isOfflineTolgeeEnvironment() ? undefined : TOLGEE_API_URL,
    staticData: {
        en: launchEn as Record<string, string>,
        es: () => import("../../../i18n/es.json"),
        fr: () => import("../../../i18n/fr.json"),
        "pt-BR": () => import("../../../i18n/pt-BR.json"),
        ja: () => import("../../../i18n/ja.json"),
    },
});

let fullEnPromise: Promise<void> | null = null;

/**
 * Loads the full English translation dictionary after initial paint (or before
 * opening secondary views like the editor, settings, or dialogs).
 */
export function ensureFullEnTranslations(): Promise<void> {
    if (isUnitTestEnvironment()) return Promise.resolve();
    if (!fullEnPromise) {
        fullEnPromise = import("../../../i18n/en.json")
            .then((mod) => {
                tolgee.addStaticData({
                    en: mod.default as unknown as Record<string, string>,
                });
            })
            .catch((error) => {
                fullEnPromise = null;
                console.warn(
                    "Failed to load full English translations:",
                    error,
                );
            });
    }
    return fullEnPromise;
}

let icuFormatterPromise: Promise<void> | null = null;

/**
 * Lazily attaches `@tolgee/format-icu` so ICU plurals work in the editor and
 * wizard without adding the ICU parser to the initial launch chunk.
 */
export function ensureIcuFormatter(): Promise<void> {
    if (!icuFormatterPromise) {
        icuFormatterPromise = import("@tolgee/format-icu")
            .then(({ FormatIcu }) => {
                tolgee.addPlugin(FormatIcu());
            })
            .catch((error) => {
                icuFormatterPromise = null;
                console.warn("Failed to load Tolgee ICU formatter:", error);
            });
    }
    return icuFormatterPromise;
}

export default tolgee;
