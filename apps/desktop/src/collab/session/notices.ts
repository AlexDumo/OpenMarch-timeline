import type { CollabNotice } from "../engine/contract";
import type { CollabFlowError } from "./ipc";
import { watchingRefusalText } from "./watchMode";
import type { Translate } from "@/shortcuts/labels";

/**
 * The words for what the engine and the Make/Join flows report (ADR 0026 §6, §11), in plain
 * language. The engine speaks in protocol codes; only this file turns them into text.
 */

/** What to say when the referee refused or ended a session, by its code */
function refusalText(
    code: string,
    t: Translate,
    versions?: {
        required?: { appVersion: string; fileVersion: string };
        appVersion?: string;
    },
): string {
    switch (code) {
        case "bad_token":
            return t("collab.refused.badToken");
        case "session_not_found":
            return t("collab.refused.notFound");
        case "session_full":
            return t("collab.refused.full");
        case "version_mismatch":
        case "protocol_mismatch":
            return versionText(t, versions);
        default:
            return t("collab.refused.other");
    }
}

/**
 * ADR 0026 §11: an older app is told which version the session needs; a newer one is told to ask
 * for a new session
 */
function versionText(
    t: Translate,
    versions?: {
        required?: { appVersion: string; fileVersion: string };
        appVersion?: string;
    },
): string {
    const required = versions?.required?.appVersion;
    const yours = versions?.appVersion;
    if (required && yours && compareVersions(required, yours) > 0)
        return t("collab.version.needsNewer", {
            version: required,
            yours,
        });
    if (required && yours && compareVersions(required, yours) < 0)
        return t("collab.version.olderSession");
    return t("collab.version.mismatch");
}

/** Compares dotted versions ("0.2.1-beta.3"); prerelease text after `-` is compared as text */
export function compareVersions(a: string, b: string): number {
    const [coreA = "", preA] = a.split("-", 2);
    const [coreB = "", preB] = b.split("-", 2);
    const partsA = coreA.split(".").map(Number);
    const partsB = coreB.split(".").map(Number);
    for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
        const diff = (partsA[i] || 0) - (partsB[i] || 0);
        if (diff !== 0) return Math.sign(diff);
    }
    if (preA === preB) return 0;
    if (preA === undefined) return 1;
    if (preB === undefined) return -1;
    return preA.localeCompare(preB, "en", { numeric: true });
}

/** Codes whose refusal text says why the session ended; any other code just says it ended */
const SAID_BY_REFUSAL = new Set([
    "bad_token",
    "version_mismatch",
    "protocol_mismatch",
    "session_full",
]);

/** A notice's toast: its text and whether it is a warning; null for one the person needn't see */
export function noticeText(
    notice: CollabNotice,
    t: Translate,
): { text: string; warning: boolean } | null {
    switch (notice.kind) {
        case "rejected":
            return {
                text:
                    notice.code === "stale_base"
                        ? t("collab.notice.staleBase")
                        : notice.code === "watch_only"
                          ? watchingRefusalText(t)
                          : t("collab.notice.rejected"),
                warning: true,
            };
        case "refused":
            // Made against counts someone changed meanwhile (collab/claims/timing.ts)
            if (notice.reason === "timing_changed")
                return { text: t("collab.claims.turnedBack"), warning: true };
            return {
                text: notice.label
                    ? t("collab.notice.refusedNamed", { label: notice.label })
                    : t("collab.notice.refused"),
                warning: true,
            };
        case "redo_needed":
            return {
                text: t("collab.notice.countsChanged"),
                warning: true,
            };
        case "reloaded":
            // A reorder reload is routine (§5.2): every change is kept, so nothing to say
            if (notice.because === "reordered") return null;
            return {
                text:
                    notice.because === "replace"
                        ? t("collab.notice.reloadedReplace")
                        : t("collab.notice.reloadedDiverged"),
                warning: false,
            };
        case "ended":
            if (notice.code === "left") return null;
            if (notice.code === "entry_failed")
                return { text: t("collab.notice.entryFailed"), warning: true };
            return {
                text: SAID_BY_REFUSAL.has(notice.code)
                    ? refusalText(notice.code, t)
                    : t("collab.notice.ended"),
                warning: true,
            };
    }
}

/** Why making or joining a session didn't happen; null when the person cancelled */
export function flowErrorText(
    error: CollabFlowError,
    t: Translate,
): string | null {
    switch (error.kind) {
        case "cancelled":
            return null;
        case "badLink":
            return t("collab.join.badLink");
        case "noShow":
            return t("collab.make.noShow");
        case "alreadyInSession":
            return t("collab.alreadyInSession");
        case "refused":
            return refusalText(error.code, t, {
                required: error.required,
                appVersion: error.appVersion,
            });
        case "network":
            return t("collab.network", { message: error.message });
        case "failed":
            return t("collab.failed", { message: error.message });
    }
}
