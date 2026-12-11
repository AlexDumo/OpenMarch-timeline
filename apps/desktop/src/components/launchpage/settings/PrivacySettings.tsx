import { Switch } from "@openmarch/ui";
import { useState, useEffect, type ReactNode } from "react";
import { T } from "@tolgee/react";
import {
    applyAnalyticsConsent,
    hasOptedOutAnalytics,
} from "@/utilities/analyticsConsent";
import SettingRow from "@/settings/SettingRow";
import SettingsPanel from "@/settings/SettingsPanel";
import { siteUrl } from "@/global/siteUrl";
import { isWebBuild } from "@/utilities/webBuild";
import DiscordPresenceSettings from "@/components/launchpage/settings/DiscordPresenceSettings";

export default function PrivacySettings() {
    const [hasOptedOut, setHasOptedOut] = useState(() =>
        hasOptedOutAnalytics(),
    );

    useEffect(() => {
        let active = true;
        void window.electron
            ?.invoke("settings:get", "optOutAnalytics")
            .then((stored: unknown) => {
                if (active && typeof stored === "boolean") {
                    setHasOptedOut(stored);
                }
            })
            .catch(() => undefined);
        return () => {
            active = false;
        };
    }, []);
    const link = (href: string) => (content: ReactNode) => (
        <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="text-accent underline"
        >
            {content}
        </a>
    );
    return (
        <>
            <SettingsPanel>
                <SettingRow
                    label={<T keyName="settings.privacy.analytics" />}
                    htmlFor="share-usage-analytics"
                    description={
                        <>
                            <T
                                keyName="settings.privacy.analytics.description"
                                params={{ a: link(siteUrl("/privacy")) }}
                            />
                            {/* Off: say how bugs still reach us */}
                            {hasOptedOut && (
                                <>
                                    {" "}
                                    <T
                                        keyName="settings.privacy.analytics.disabled"
                                        params={{
                                            a: link(
                                                siteUrl(
                                                    "/about/submitting-feedback",
                                                ),
                                            ),
                                        }}
                                    />
                                </>
                            )}
                        </>
                    }
                >
                    <Switch
                        id="share-usage-analytics"
                        checked={!hasOptedOut}
                        onCheckedChange={(checked) => {
                            void applyAnalyticsConsent(!checked);
                            setHasOptedOut(!checked);
                            window.electron.send("settings:set", {
                                optOutAnalytics: !checked,
                            });
                        }}
                    />
                </SettingRow>
            </SettingsPanel>

            {/* A browser page can't reach the Discord app */}
            {!isWebBuild && <DiscordPresenceSettings />}
        </>
    );
}
