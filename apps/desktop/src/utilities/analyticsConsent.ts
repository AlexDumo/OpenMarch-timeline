import type { PostHog, PostHogConfig } from "posthog-js";

const SENTRY_DSN =
    "https://72e6204c8e527c4cb7a680db2f9a1e0b@o4509010215239680.ingest.us.sentry.io/4509010222579712";

let currentOptOut = true;
let posthogModule: PostHog | null = null;
let posthogInitialized = false;
let sentryLoaded = false;
let wordsLoaded = false;

export function hasOptedOutAnalytics(): boolean {
    return currentOptOut;
}

async function ensurePostHog(isSettingsWindow: boolean): Promise<PostHog> {
    if (!posthogModule) {
        const mod = await import("posthog-js");
        posthogModule = mod.default;
    }
    if (!posthogInitialized && import.meta.env.VITE_PUBLIC_POSTHOG_KEY) {
        posthogInitialized = true;
        const isPlaywrightSession = Boolean(
            import.meta.env.VITE_PUBLIC_PLAYWRIGHT_SESSION ||
            (typeof window !== "undefined" &&
                window.electron?.isPlaywrightSession),
        );
        const [
            { forgetStoredUserPaths, registerAnalyticsContext },
            { scrubUserPaths, scrubUserPathsInString },
        ] = await Promise.all([
            import("@/utilities/analyticsContext"),
            import("@/utilities/scrubUserPaths"),
        ]);
        const options: Partial<PostHogConfig> = {
            api_host: import.meta.env.VITE_PUBLIC_POSTHOG_HOST,
            capture_exceptions: true,
            debug: import.meta.env.MODE === "development",
            opt_out_capturing_by_default: true,
            disable_session_recording: isPlaywrightSession,
            disable_persistence: isPlaywrightSession,
            disable_surveys: isPlaywrightSession,
            disable_surveys_automatic_display: isPlaywrightSession,
            disable_web_experiments: isPlaywrightSession,
            session_recording: {
                // Typed text (show titles, marcher names) never goes into replays
                maskAllInputs: true,
                // Replays compress page text before `before_send` sees it, so every text node
                // passes through the scrubber here: only paths that name the user change
                maskTextSelector: "*",
                maskTextFn: (text) => scrubUserPathsInString(text),
            },
            // Error messages and older builds' page URLs are file paths that name the computer's user
            before_send: (event) => (event ? scrubUserPaths(event) : event),
        };
        posthogModule.init(import.meta.env.VITE_PUBLIC_POSTHOG_KEY, options);
        forgetStoredUserPaths(posthogModule);
        registerAnalyticsContext(posthogModule);
        if (!isSettingsWindow) {
            const [
                { installUsageEvents },
                { isEditAction },
                { subscribeToActionRefusals, subscribeToActionRuns },
            ] = await Promise.all([
                import("@/analytics/usageEvents"),
                import("@/shortcuts/definitions"),
                import("@/shortcuts/registry"),
            ]);
            const ph = posthogModule;
            installUsageEvents(
                (event, properties, opts) =>
                    ph.capture(
                        event,
                        properties,
                        opts?.sendNow ? { send_instantly: true } : undefined,
                    ),
                isEditAction,
                { subscribeToActionRuns, subscribeToActionRefusals },
            );
        }
    }
    return posthogModule;
}

/**
 * Loads the English vocabulary used to scrub zero-result palette queries.
 * Called lazily when the Command Palette opens (and only when opted in).
 */
export function ensureAnalyticsKnownWords(): void {
    if (wordsLoaded || currentOptOut || !posthogInitialized) return;
    wordsLoaded = true;
    void Promise.all([
        import("../../i18n/en.json"),
        import("@/analytics/usageEvents"),
    ])
        .then(([english, { setKnownWords, wordsOf }]) =>
            setKnownWords(wordsOf(english.default)),
        )
        .catch(() => {
            wordsLoaded = false;
        });
}

/** Applies the analytics choice to this renderer's PostHog and Sentry. Does not persist it. */
export async function applyAnalyticsConsent(
    optOut: boolean,
    isSettingsWindow = typeof window !== "undefined" &&
        window.location?.hash === "#settings",
): Promise<void> {
    currentOptOut = optOut;
    const isTest = Boolean(import.meta.env.VITEST);

    // When opting out and neither SDK has loaded yet (normal cold start), avoid loading them.
    if (optOut && !posthogModule && !sentryLoaded && !isTest) {
        return;
    }

    const [posthog, Sentry] = await Promise.all([
        ensurePostHog(isSettingsWindow),
        import("@sentry/electron/renderer"),
    ]);
    sentryLoaded = true;

    if (optOut) posthog.opt_out_capturing();
    else posthog.opt_in_capturing();
    Sentry.init({ dsn: SENTRY_DSN, enabled: !optOut });
}

/** Applies the analytics choice here and saves it to the app settings. */
export function saveAnalyticsChoice(optOut: boolean) {
    void applyAnalyticsConsent(optOut);
    window.electron.send("settings:set", { optOutAnalytics: optOut });
}
