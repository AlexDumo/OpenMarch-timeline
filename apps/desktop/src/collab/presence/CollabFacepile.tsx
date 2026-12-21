import { useMemo, useSyncExternalStore } from "react";
import { useTranslate } from "@tolgee/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { EyeIcon, PlayIcon } from "@phosphor-icons/react";
import clsx from "clsx";
import { Tip } from "@/components/ui/Tip";
import {
    MENU_CONTENT_CLASS,
    MENU_ITEM_CLASS,
} from "@/components/ui/popupClasses";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { useCollabEngine, useCollabRoster } from "./collabPresenceStore";
import {
    canFollow,
    PRESENCE_UI_ATTRIBUTE,
    toggleFollowing,
    useFollowStore,
} from "./follow";
import { PRESENCE_INK } from "./presenceColors";
import {
    othersOf,
    type PresenceEngine,
    type PresencePerson,
    type PresenceRoster,
} from "./presenceRoster";
import { usePresenceHost } from "./usePresenceHost";

/** Avatars shown before "+N" (Sketch shows three) */
export const FACEPILE_MAX_AVATARS = 3;

/**
 * The people row in the title bar (PRESENCE-SPEC item 1): everyone else in the session, as
 * initials ringed in their color, up to three and then "+N". A tooltip says where they are; a
 * click follows them (and a click again stops). Renders nothing, and runs nothing, without a
 * session. It also runs the session's presence (sending yours, following) while it's mounted.
 */
export function CollabFacepile() {
    const engine = useCollabEngine();
    const roster = useCollabRoster();
    if (!engine || !roster) return null;
    return <LiveFacepile engine={engine} roster={roster} />;
}

/** What the facepile shows of a person; a change in anything else (a pointer) doesn't render it */
const facepileKey = (people: readonly PresencePerson[]) =>
    othersOf(people)
        .map((p) =>
            [
                p.clientId,
                p.name,
                p.colorIndex,
                p.connected,
                p.role,
                p.presence?.activity,
                p.presence?.playing,
                p.presence?.time.pageId,
                p.presence?.selection.count,
            ].join("|"),
        )
        .join("\n");

function LiveFacepile({
    engine,
    roster,
}: {
    engine: PresenceEngine;
    roster: PresenceRoster;
}) {
    usePresenceHost(engine, roster);
    const key = useSyncExternalStore(roster.subscribe, () =>
        facepileKey(roster.people()),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` says when they changed
    const others = useMemo(() => othersOf(roster.people()), [roster, key]);
    const following = useFollowStore((s) => s.following);
    const { pages } = useTimingObjects();
    const pageName = useMemo(() => {
        const names = new Map(pages.map((p) => [p.id, p.name]));
        return (id: number) => names.get(id) ?? null;
    }, [pages]);
    return (
        <FacepileView
            people={others}
            following={following}
            pageName={pageName}
            onToggleFollow={toggleFollowing}
        />
    );
}

/** The facepile itself, from plain data (for tests and stories) */
export function FacepileView({
    people,
    following,
    pageName,
    onToggleFollow,
}: {
    /** Everyone but you */
    people: readonly PresencePerson[];
    following: string | null;
    pageName: (pageId: number) => string | null;
    onToggleFollow: (person: PresencePerson) => void;
}) {
    const { t } = useTranslate();
    if (people.length === 0) return null;
    // Editors, then watchers (with an eye) after a gap: who can change the show comes first
    const editors = people.filter((p) => p.role !== "watch");
    const watchers = people.filter((p) => p.role === "watch");
    const describe = (person: PresencePerson) => {
        const p = person.presence;
        const parts: string[] = [];
        if (person.role === "watch") parts.push(t("collab.watch.watcher"));
        if (!person.connected) parts.push(t("collab.presence.disconnected"));
        else {
            const page =
                p?.time.pageId != null ? pageName(p.time.pageId) : null;
            if (page) parts.push(t("collab.presence.onPage", { page }));
            if (p?.playing) parts.push(t("collab.presence.playing"));
            else if (p?.activity === "idle")
                parts.push(t("collab.presence.idle"));
            else if (p?.activity === "away")
                parts.push(t("collab.presence.away"));
            if (p && p.selection.count > 0)
                parts.push(
                    t("collab.presence.selected", {
                        count: p.selection.count,
                    }),
                );
        }
        return parts.join(" · ");
    };
    const actionOf = (person: PresencePerson) =>
        following === person.clientId
            ? t("collab.presence.stopFollowing", { name: person.name })
            : t("collab.presence.follow", { name: person.name });
    const group = (list: readonly PresencePerson[]) => {
        if (list.length === 0) return null;
        // Connected people first, so "+N" holds the ones who dropped out
        const ordered = [...list].sort(
            (a, b) => Number(b.connected) - Number(a.connected),
        );
        const shown = ordered.slice(0, FACEPILE_MAX_AVATARS);
        const rest = ordered.slice(shown.length);
        return (
            <>
                {shown.map((person) => (
                    <Tip
                        key={person.clientId}
                        label={person.name}
                        hint={
                            [
                                describe(person),
                                canFollow(person) ? actionOf(person) : "",
                            ]
                                .filter(Boolean)
                                .join(" · ") || undefined
                        }
                        side="bottom"
                    >
                        <button
                            type="button"
                            data-testid="collab-avatar"
                            data-client-id={person.clientId}
                            aria-label={actionOf(person)}
                            aria-pressed={following === person.clientId}
                            // Not `disabled`: its tooltip still says why (they dropped out)
                            aria-disabled={!canFollow(person) || undefined}
                            onClick={() => {
                                if (canFollow(person)) onToggleFollow(person);
                            }}
                            className="focus-visible:ring-accent touch:size-44 flex size-28 cursor-pointer items-center justify-center rounded-full outline-hidden focus-visible:ring-2 aria-disabled:cursor-default"
                        >
                            <Avatar
                                person={person}
                                followed={following === person.clientId}
                            />
                        </button>
                    </Tip>
                ))}
                {rest.length > 0 && (
                    <MoreMenu
                        people={rest}
                        following={following}
                        describe={describe}
                        onToggleFollow={onToggleFollow}
                    />
                )}
            </>
        );
    };
    return (
        <div
            role="group"
            aria-label={t("collab.presence.people")}
            data-testid="collab-facepile"
            {...{ [PRESENCE_UI_ATTRIBUTE]: "" }}
            className="titlebar-button flex items-center gap-4"
        >
            {group(editors)}
            {watchers.length > 0 && (
                <span
                    data-testid="collab-facepile-watchers"
                    className="flex items-center gap-4"
                    aria-label={t("collab.watch.watchers", {
                        count: watchers.length,
                    })}
                >
                    {editors.length > 0 && (
                        <span
                            className="bg-stroke mx-2 h-16 w-px"
                            aria-hidden
                        />
                    )}
                    {group(watchers)}
                </span>
            )}
        </div>
    );
}

/** Initials in a circle ringed in the person's color; filled while you follow them */
function Avatar({
    person,
    followed,
}: {
    person: PresencePerson;
    followed: boolean;
}) {
    const p = person.presence;
    // Idle or away: the ring is dimmed (ux-precedents rec. 3); dropped out: all of it is
    const quiet = p?.activity === "idle" || p?.activity === "away";
    return (
        <span
            className={clsx(
                "text-sub relative flex size-24 items-center justify-center rounded-full font-medium duration-150",
                followed ? "" : "bg-fg-2 text-text",
                !person.connected && "opacity-40",
            )}
            style={{
                boxShadow: `0 0 0 2px ${person.color}${quiet ? "66" : ""}`,
                ...(followed
                    ? { background: person.color, color: PRESENCE_INK }
                    : {}),
            }}
        >
            {person.initials}
            {person.role === "watch" && (
                <span
                    data-testid="collab-avatar-watching"
                    className="bg-fg-1 text-text absolute -bottom-4 -left-4 flex size-12 items-center justify-center rounded-full"
                    style={{ boxShadow: `0 0 0 1px ${person.color}` }}
                >
                    <EyeIcon size={8} weight="bold" aria-hidden />
                </span>
            )}
            {p?.playing && person.connected && (
                <span
                    data-testid="collab-avatar-playing"
                    className="absolute -right-4 -bottom-4 flex size-12 items-center justify-center rounded-full"
                    style={{ background: person.color, color: PRESENCE_INK }}
                >
                    <PlayIcon size={8} weight="fill" aria-hidden />
                </span>
            )}
        </span>
    );
}

/** "+N": the people past the first three, in a menu; picking one follows them */
function MoreMenu({
    people,
    following,
    describe,
    onToggleFollow,
}: {
    people: readonly PresencePerson[];
    following: string | null;
    describe: (person: PresencePerson) => string;
    onToggleFollow: (person: PresencePerson) => void;
}) {
    const { t } = useTranslate();
    return (
        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
                <button
                    type="button"
                    data-testid="collab-facepile-more"
                    aria-label={t("collab.presence.more", {
                        count: people.length,
                    })}
                    className="bg-fg-2 text-sub text-text hover:bg-text/10 touch:h-44 flex h-24 min-w-24 cursor-pointer items-center justify-center rounded-full px-6 font-medium outline-hidden duration-150"
                >
                    {t("collab.presence.moreShort", { count: people.length })}
                </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    className={clsx(MENU_CONTENT_CLASS, "min-w-200")}
                    {...{ [PRESENCE_UI_ATTRIBUTE]: "" }}
                >
                    {people.map((person) => (
                        <DropdownMenu.Item
                            key={person.clientId}
                            disabled={!canFollow(person)}
                            onSelect={() => onToggleFollow(person)}
                            className={MENU_ITEM_CLASS}
                        >
                            <span
                                className="size-8 shrink-0 rounded-full"
                                style={{ background: person.color }}
                            />
                            <span className="min-w-0 truncate">
                                {following === person.clientId
                                    ? t("collab.presence.stopFollowing", {
                                          name: person.name,
                                      })
                                    : person.name}
                            </span>
                            <span className="text-sub text-text-subtitle ml-auto pl-12 whitespace-nowrap">
                                {describe(person)}
                            </span>
                        </DropdownMenu.Item>
                    ))}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}
