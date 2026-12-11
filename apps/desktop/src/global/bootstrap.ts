/**
 * Initial startup state passed from Electron main to the renderer via
 * `BrowserWindow` `webPreferences.additionalArguments` so the first paint avoids
 * serial IPC waterfalls (`theme`, `language`, `editorMode`, `optOutAnalytics`,
 * `databaseIsReady`, `WelcomeFlow` returning-user checks, etc.).
 *
 * Only consumed on a window's first navigation; subsequent reloads in the same
 * window (e.g. after opening/closing a show or completing the welcome flow) fall
 * back to live IPC so they always see updated main-process state.
 */
export interface DesktopBootstrap {
    readonly theme: string | null;
    readonly language: string | null;
    readonly editorMode: string | null;
    readonly optOutAnalytics: boolean | null;
    readonly databasePath: string | null;
    readonly databaseIsReady: boolean;
    readonly isNewProfile: boolean;
    readonly recentFileCount: number;
    readonly pendingNewShowDialog: boolean;
    readonly agentsEnabled: boolean;
    readonly tolgeeDevTools: boolean;
    readonly tolgeeApiKey: string | null;
    readonly showMacOS12Notice: boolean;
    readonly env: {
        readonly isCodegen: boolean;
        readonly isCI: boolean;
        readonly isPlaywrightSession: boolean;
        readonly isMacOS: boolean;
    };
}

export const BOOTSTRAP_ARG_PREFIX = "--om-bootstrap=";

const BOOTSTRAP_CONSUMED_KEY = "__om_bootstrap_consumed";

let resolvedInitial: DesktopBootstrap | null | undefined;

/**
 * Returns the main-process bootstrap snapshot for the initial navigation of this
 * window, or `null` on reloads, web builds, or test environments without it.
 */
export function getInitialBootstrap(): DesktopBootstrap | null {
    if (resolvedInitial !== undefined) return resolvedInitial;
    if (typeof window === "undefined") {
        resolvedInitial = null;
        return null;
    }
    const candidate = (
        window as unknown as {
            electron?: { bootstrap?: DesktopBootstrap | null };
        }
    ).electron?.bootstrap;
    if (!candidate) {
        resolvedInitial = null;
        return null;
    }
    try {
        if (sessionStorage.getItem(BOOTSTRAP_CONSUMED_KEY) === "1") {
            resolvedInitial = null;
            return null;
        }
        sessionStorage.setItem(BOOTSTRAP_CONSUMED_KEY, "1");
    } catch {
        // If sessionStorage is unavailable, only use bootstrap when navigation isn't a reload.
        const nav = performance.getEntriesByType?.("navigation")?.[0] as
            | PerformanceNavigationTiming
            | undefined;
        if (nav?.type === "reload") {
            resolvedInitial = null;
            return null;
        }
    }
    resolvedInitial = candidate;
    return resolvedInitial;
}
