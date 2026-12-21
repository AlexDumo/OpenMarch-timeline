import { useEffect } from "react";
import {
    COLLAB_ENABLED_SETTING,
    COLLAB_SERVER_URL_SETTING,
    COLLAB_USER_NAME_SETTING,
    collabEnabled,
    collabServerUrl,
    cleanUserName,
} from "../session/settings";
import { useCollabStore } from "../session/collabStore";

/**
 * Reads the collaboration settings into the store once, and follows changes from the Settings
 * window. The only collaboration code that runs while the setting is off: three reads at mount.
 */
export function useCollabSettings(): void {
    useEffect(() => {
        const electron = window.electron;
        if (!electron) return;
        let live = true;
        void Promise.all([
            electron.invoke("settings:get", COLLAB_ENABLED_SETTING),
            electron.invoke("settings:get", COLLAB_SERVER_URL_SETTING),
            electron.invoke("settings:get", COLLAB_USER_NAME_SETTING),
        ]).then(([enabled, serverUrl, userName]: unknown[]) => {
            if (!live) return;
            useCollabStore.getState().setSettings({
                enabled: collabEnabled(enabled),
                serverUrl: collabServerUrl(serverUrl),
                userName: cleanUserName(userName),
            });
        });
        const stop = electron.onSettingsChanged((change) => {
            const next: Parameters<
                ReturnType<typeof useCollabStore.getState>["setSettings"]
            >[0] = {};
            if (COLLAB_ENABLED_SETTING in change)
                next.enabled = collabEnabled(change[COLLAB_ENABLED_SETTING]);
            if (COLLAB_SERVER_URL_SETTING in change)
                next.serverUrl = collabServerUrl(
                    change[COLLAB_SERVER_URL_SETTING],
                );
            if (COLLAB_USER_NAME_SETTING in change)
                next.userName = cleanUserName(change[COLLAB_USER_NAME_SETTING]);
            if (Object.keys(next).length > 0)
                useCollabStore.getState().setSettings(next);
        });
        return () => {
            live = false;
            stop();
        };
    }, []);
}

/** Remembers the name the person gave (PRESENCE-SPEC item 7) */
export function rememberUserName(name: string): void {
    const clean = cleanUserName(name);
    useCollabStore.getState().setSettings({ userName: clean });
    window.electron.send("settings:set", { [COLLAB_USER_NAME_SETTING]: clean });
}
