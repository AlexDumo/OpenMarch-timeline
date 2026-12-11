import type { AppUpdater } from "electron-updater";

let cachedAutoUpdater: AppUpdater | null = null;

async function loadAutoUpdater(): Promise<AppUpdater> {
    if (cachedAutoUpdater) return cachedAutoUpdater;
    // Using destructuring to access autoUpdater due to the CommonJS module of 'electron-updater'.
    // It is a workaround for ESM compatibility issues, see https://github.com/electron-userland/electron-builder/issues/7976.
    const electronUpdater = await import("electron-updater");
    const { autoUpdater } =
        (
            electronUpdater as {
                default?: { autoUpdater?: AppUpdater };
                autoUpdater?: AppUpdater;
            }
        ).default ?? electronUpdater;
    if (!autoUpdater) {
        throw new Error("Unable to load autoUpdater from electron-updater");
    }
    cachedAutoUpdater = autoUpdater;
    return autoUpdater;
}

export function getAutoUpdater(): AppUpdater {
    if (cachedAutoUpdater) return cachedAutoUpdater;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronUpdater = require("electron-updater") as {
        default?: { autoUpdater?: AppUpdater };
        autoUpdater?: AppUpdater;
    };
    const autoUpdater =
        electronUpdater.default?.autoUpdater ?? electronUpdater.autoUpdater;
    if (!autoUpdater) {
        throw new Error("Unable to load autoUpdater from electron-updater");
    }
    cachedAutoUpdater = autoUpdater;
    return autoUpdater;
}

export function automaticUpdatesAreEnabled(value: unknown): boolean {
    return value !== false;
}

/**
 * Arm or disarm the updater for the rest of this session.
 *
 * Turning the setting off has to clear `autoInstallOnAppQuit`: an update may already be
 * downloaded and staged, and would otherwise still install on the next quit even though
 * the user just opted out.
 */
export function applyAutomaticUpdatesSetting(enabled: boolean) {
    const autoUpdater = getAutoUpdater();
    autoUpdater.autoDownload = enabled;
    autoUpdater.autoInstallOnAppQuit = enabled;
}

export async function startAutomaticUpdates({
    isPackaged,
    automaticUpdatesEnabled,
    isSnap = false,
}: {
    isPackaged: boolean;
    automaticUpdatesEnabled: boolean;
    isSnap?: boolean;
}) {
    if (!isPackaged || !automaticUpdatesEnabled || isSnap) return;

    const autoUpdater = await loadAutoUpdater();
    applyAutomaticUpdatesSetting(true);
    // Re-enabling the setting mid-session starts updates again; don't stack error listeners.
    autoUpdater.removeAllListeners("error");
    autoUpdater.on("error", (error) => {
        console.error("Unable to automatically update OpenMarch:", error);
    });
    try {
        await autoUpdater.checkForUpdates();
    } catch (error) {
        console.error("Unable to check for automatic updates:", error);
    }
}
