import {
    TolgeeCore,
    FormatSimple,
    type TolgeeInstance,
    type PluginTools,
    type TolgeePlugin,
} from "@tolgee/react";
import launchEn from "virtual:launch-en";
import { getInitialBootstrap } from "@/global/bootstrap";

const TOLGEE_API_URL = "https://app.tolgee.io";

const STATIC_LOADERS = {
    es: () => import("../../../i18n/es.json"),
    fr: () => import("../../../i18n/fr.json"),
    "pt-BR": () => import("../../../i18n/pt-BR.json"),
    ja: () => import("../../../i18n/ja.json"),
    id: () => import("../../../i18n/id.json"),
    ms: () => import("../../../i18n/ms.json"),
    fil: () => import("../../../i18n/fil.json"),
    "zh-Hans": () => import("../../../i18n/zh-Hans.json"),
    "zh-Hant": () => import("../../../i18n/zh-Hant.json"),
    th: () => import("../../../i18n/th.json"),
} as const;

export const RemoveInContextTools =
    (): TolgeePlugin => (tolgee: TolgeeInstance, tools: PluginTools) => {
        tools.setDevBackend(undefined);
        tools.setUi(undefined);
        tools.setObserver(undefined);

        return tolgee;
    };

function resolveInitialLanguage(): string {
    const saved = getInitialBootstrap()?.language;
    if (saved && (saved === "en" || saved in STATIC_LOADERS)) {
        return saved;
    }
    return "en";
}

// Use TolgeeCore() in all environments: skips bundling @tolgee/web/tools (~1.8 MB) and
// avoids the browser-extension handshake timers that cannot answer in Electron or tests.
// In-context translator tools are loaded lazily via enableTolgeeDevTools() only when opted in.
const tolgee = TolgeeCore()
    .use(FormatSimple())
    .init({
        language: resolveInitialLanguage(),
        fallbackLanguage: "en",
        staticData: {
            en: launchEn as Record<string, string>,
            ...STATIC_LOADERS,
        },
    });

let fullTranslationsPromise: Promise<void> | null = null;

/**
 * Loads the full English translation catalog and installs the cached ICU formatter.
 * Await this inside `React.lazy()` loaders for editor/dialog chunks so ICU plural/select
 * strings never flash before the formatter is registered.
 */
export function ensureFullTranslations(): Promise<void> {
    if (fullTranslationsPromise) return fullTranslationsPromise;
    fullTranslationsPromise = Promise.all([
        import("../../../i18n/en.json"),
        import("./cachedFormatIcu"),
    ])
        .then(([fullEn, { CachedFormatIcu }]) => {
            tolgee.addPlugin(CachedFormatIcu());
            tolgee.addStaticData({
                en: fullEn.default as unknown as Record<string, string>,
            });
        })
        .catch((error) => {
            fullTranslationsPromise = null;
            throw error;
        });
    return fullTranslationsPromise;
}

let devToolsLoaded = false;

/** Lazily loads `@tolgee/web/tools` only for translators who enabled Tolgee DevTools. */
export async function enableTolgeeDevTools(apiKey: string): Promise<void> {
    if (devToolsLoaded || !apiKey) return;
    devToolsLoaded = true;
    const { InContextTools } = await import("@tolgee/web/tools");
    tolgee.updateOptions({
        apiUrl: TOLGEE_API_URL,
        apiKey,
    });
    tolgee.addPlugin(InContextTools());
}

export default tolgee;
