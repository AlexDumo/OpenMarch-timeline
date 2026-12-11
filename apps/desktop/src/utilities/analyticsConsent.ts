import posthog, { type PostHogConfig } from "posthog-js";
import * as Sentry from "@sentry/electron/renderer";

const SENTRY_DSN =
    "https://72e6204c8e527c4cb7a680db2f9a1e0b@o4509010215239680.ingest.us.sentry.io/4509010222579712";

let posthogInitialized = false;

export function ensurePostHogInitialized() {
    if (posthogInitialized || !import.meta.env.VITE_PUBLIC_POSTHOG_KEY) return;
    posthogInitialized = true;

    const isPlaywrightSession =
        import.meta.env.VITE_PUBLIC_PLAYWRIGHT_SESSION ||
        (typeof window !== "undefined" && window.electron?.isPlaywrightSession);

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
    };

    posthog.init(import.meta.env.VITE_PUBLIC_POSTHOG_KEY, options);
}

/** Applies the analytics choice to this renderer's PostHog and Sentry. Does not persist it. */
export function applyAnalyticsConsent(optOut: boolean) {
    if (!optOut) ensurePostHogInitialized();
    if (optOut) posthog.opt_out_capturing();
    else posthog.opt_in_capturing();
    Sentry.init({ dsn: SENTRY_DSN, enabled: !optOut });
}
