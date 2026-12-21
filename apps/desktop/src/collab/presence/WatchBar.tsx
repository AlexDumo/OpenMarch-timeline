import { useSyncExternalStore } from "react";
import { useTranslate } from "@tolgee/react";
import { EyeIcon } from "@phosphor-icons/react";
import { Button } from "@openmarch/ui";
import { mainWriterOf } from "@/collab/session/watchMode";
import { PRESENCE_UI_ATTRIBUTE, setFollowing, useFollowStore } from "./follow";
import type { PresenceRoster } from "./presenceRoster";
import { followWriter, iWatch } from "./watchFollow";

/** What the bar shows: whether I watch, who I follow, and who the writer is */
const barKey = (roster: PresenceRoster, following: string | null) => {
    const people = roster.people();
    if (!iWatch(people)) return "";
    const followed = people.find((p) => p.clientId === following);
    const writer = mainWriterOf(people);
    return JSON.stringify([
        followed?.name ?? null,
        followed?.color ?? null,
        writer?.clientId ?? null,
        writer?.name ?? null,
    ]);
};

/**
 * The watcher's bar at the top of the field: "Watching · Following Alex" with Stop while they
 * follow, "Watching · Not following" with "Follow Alex" once they broke off (a scroll, a click on
 * a page, Stop). Renders nothing for an editor.
 */
export function WatchBar({ roster }: { roster: PresenceRoster }) {
    const { t } = useTranslate();
    const following = useFollowStore((s) => s.following);
    const key = useSyncExternalStore(roster.subscribe, () =>
        barKey(roster, following),
    );
    if (!key) return null;
    const [followedName, followedColor, writerId, writerName] = JSON.parse(
        key,
    ) as [string | null, string | null, string | null, string | null];
    const followingWriter = following !== null && following === writerId;
    return (
        <div
            data-testid="collab-watch-bar"
            {...{ [PRESENCE_UI_ATTRIBUTE]: "" }}
            className="bg-modal border-stroke shadow-modal text-body text-text backdrop-blur-32 pointer-events-auto absolute top-8 left-1/2 flex -translate-x-1/2 items-center gap-8 rounded-full border py-2 pr-2 pl-12"
        >
            <EyeIcon size={16} aria-hidden />
            <span className="whitespace-nowrap">
                {t("collab.watch.watching")}
                {" · "}
                {followedName ? (
                    <span data-testid="collab-watch-following">
                        <span
                            className="mr-4 inline-block size-8 rounded-full align-middle"
                            style={{ background: followedColor ?? undefined }}
                        />
                        {t("collab.presence.following", {
                            name: followedName,
                        })}
                    </span>
                ) : (
                    <span className="text-text-subtitle">
                        {t("collab.watch.notFollowing")}
                    </span>
                )}
            </span>
            {!followingWriter && writerName ? (
                <Button
                    variant="primary"
                    size="compact"
                    data-testid="collab-watch-follow"
                    onClick={() => followWriter(roster)}
                >
                    {t("collab.presence.follow", { name: writerName })}
                </Button>
            ) : followedName ? (
                <Button
                    variant="secondary"
                    size="compact"
                    data-testid="collab-follow-stop"
                    onClick={() => setFollowing(null)}
                >
                    {t("collab.presence.stop")}
                </Button>
            ) : null}
        </div>
    );
}
