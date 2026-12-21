import { useEffect, useState } from "react";
import { T, useTranslate } from "@tolgee/react";
import { Input, Switch } from "@openmarch/ui";
import SettingRow from "@/settings/SettingRow";
import SettingsPanel from "@/settings/SettingsPanel";
import {
    COLLAB_ENABLED_SETTING,
    COLLAB_SERVER_URL_SETTING,
    COLLAB_USER_NAME_SETTING,
    DEFAULT_COLLAB_SERVER_URL,
    MAX_USER_NAME_LENGTH,
    cleanUserName,
    collabEnabled,
    collabServerUrl,
    parseServerUrl,
} from "../session/settings";

/**
 * Settings > Experimental > Collaboration (ADR 0026): the switch (off by default), the server a
 * show is uploaded to by Make collaborative, and the name others see. Only the Settings window
 * may turn it on or change the server (`PROTECTED_MAIN_SETTINGS`).
 */
export default function CollabSettings() {
    const { t } = useTranslate();
    const [enabled, setEnabled] = useState<boolean | null>(null);
    const [serverUrl, setServerUrl] = useState("");
    const [userName, setUserName] = useState("");

    useEffect(() => {
        let live = true;
        void Promise.all([
            window.electron.invoke("settings:get", COLLAB_ENABLED_SETTING),
            window.electron.invoke("settings:get", COLLAB_SERVER_URL_SETTING),
            window.electron.invoke("settings:get", COLLAB_USER_NAME_SETTING),
        ]).then(([on, url, name]: unknown[]) => {
            if (!live) return;
            setEnabled(collabEnabled(on));
            setServerUrl(collabServerUrl(url));
            setUserName(cleanUserName(name));
        });
        return () => {
            live = false;
        };
    }, []);

    if (enabled === null) return null;
    const urlValid = parseServerUrl(serverUrl) !== null;

    return (
        <SettingsPanel>
            <SettingRow
                label={<T keyName="collab.settings.toggle" />}
                description={<T keyName="collab.settings.toggleDescription" />}
                htmlFor="collab-enabled"
            >
                <Switch
                    id="collab-enabled"
                    checked={enabled}
                    onCheckedChange={(checked) => {
                        setEnabled(checked);
                        window.electron.send("settings:set", {
                            [COLLAB_ENABLED_SETTING]: checked,
                        });
                    }}
                />
            </SettingRow>
            {enabled && (
                <>
                    <SettingRow
                        stacked
                        label={<T keyName="collab.settings.server" />}
                        description={
                            urlValid ? (
                                <T keyName="collab.settings.serverDescription" />
                            ) : (
                                <span className="text-red">
                                    <T keyName="collab.settings.serverInvalid" />
                                </span>
                            )
                        }
                        htmlFor="collab-server-url"
                    >
                        <Input
                            id="collab-server-url"
                            className="w-full max-w-[24rem]"
                            value={serverUrl}
                            placeholder={DEFAULT_COLLAB_SERVER_URL}
                            spellCheck={false}
                            aria-invalid={!urlValid}
                            onChange={(event) =>
                                setServerUrl(event.target.value)
                            }
                            onBlur={() => {
                                const origin = parseServerUrl(serverUrl);
                                if (!origin) return;
                                setServerUrl(origin);
                                window.electron.send("settings:set", {
                                    [COLLAB_SERVER_URL_SETTING]: origin,
                                });
                            }}
                        />
                    </SettingRow>
                    <SettingRow
                        label={<T keyName="collab.settings.name" />}
                        description={
                            <T keyName="collab.settings.nameDescription" />
                        }
                        htmlFor="collab-user-name"
                    >
                        <Input
                            id="collab-user-name"
                            value={userName}
                            maxLength={MAX_USER_NAME_LENGTH}
                            placeholder={t("collab.name.placeholder")}
                            onChange={(event) =>
                                setUserName(event.target.value)
                            }
                            onBlur={() => {
                                const clean = cleanUserName(userName);
                                setUserName(clean);
                                window.electron.send("settings:set", {
                                    [COLLAB_USER_NAME_SETTING]: clean,
                                });
                            }}
                        />
                    </SettingRow>
                </>
            )}
        </SettingsPanel>
    );
}
