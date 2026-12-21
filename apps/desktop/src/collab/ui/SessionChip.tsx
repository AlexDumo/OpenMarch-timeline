import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@radix-ui/react-dropdown-menu";
import { UsersThreeIcon } from "@phosphor-icons/react";
import { T, useTranslate } from "@tolgee/react";
import { toast } from "sonner";
import { clsx } from "clsx";
import {
    MENU_CONTENT_CLASS,
    MENU_ITEM_CLASS,
    MENU_SEPARATOR_CLASS,
} from "@/components/ui/popupClasses";
import type { CollabStatus } from "../engine/contract";
import { useCollabStore } from "../session/collabStore";

/**
 * The title bar's session chip (PRESENCE-SPEC item 2): where the session is ("Live", "Catching
 * up…", "Reconnecting…", "Session ended") and a menu with Copy invite link, Save a copy… and
 * Leave session. Nothing outside a session.
 */

type Phase = "live" | "catchingUp" | "reconnecting" | "ended";

/** The chip's words for the engine's phase; before the engine says anything, catching up */
export function chipPhase(status: CollabStatus | null): Phase {
    switch (status?.phase) {
        case "live":
            return "live";
        case "reconnecting":
            return "reconnecting";
        case "ended":
            return "ended";
        default:
            // connecting, joining, reloading
            return "catchingUp";
    }
}

const PHASE_KEYS: Record<Phase, string> = {
    live: "collab.chip.live",
    catchingUp: "collab.chip.catchingUp",
    reconnecting: "collab.chip.reconnecting",
    ended: "collab.chip.ended",
};

const DOT_CLASS: Record<Phase, string> = {
    live: "bg-green",
    catchingUp: "bg-yellow",
    reconnecting: "bg-yellow",
    ended: "bg-red",
};

export async function leaveSession(): Promise<void> {
    const { engine } = useCollabStore.getState();
    // Says `leave` on the socket first (ADR 0026 §4), then main closes the show
    engine?.leave();
    await window.electron.collab.leave();
}

export async function saveSessionCopy(
    t: (key: string) => string,
): Promise<void> {
    const saved = await window.electron.collab.saveCopy();
    if (saved === "saved") toast.success(t("collab.saveCopy.saved"));
    else if (saved === "failed") toast.error(t("collab.saveCopy.failed"));
}

export async function copyInviteLink(
    link: string,
    t: (key: string) => string,
): Promise<void> {
    try {
        await navigator.clipboard.writeText(link);
        toast.success(t("collab.invite.copiedToast"));
    } catch {
        useCollabStore.getState().openDialog("invite");
    }
}

export default function SessionChip() {
    const { t } = useTranslate();
    const session = useCollabStore((state) => state.session);
    const status = useCollabStore((state) => state.status);
    const members = useCollabStore((state) => state.members);
    if (!session) return null;
    const phase = chipPhase(status);
    const others = members.filter(
        (member) => !member.isMe && member.connected,
    ).length;

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    data-testid="collab-session-chip"
                    title={t("collab.chip.title")}
                    className="titlebar-button border-stroke text-sub hover:text-accent focus-visible:ring-accent flex cursor-pointer items-center gap-6 rounded-full border px-8 py-2 leading-none outline-hidden duration-150 ease-out focus-visible:ring-2"
                >
                    <span
                        aria-hidden
                        className={clsx(
                            "size-6 rounded-full",
                            DOT_CLASS[phase],
                        )}
                    />
                    <T keyName={PHASE_KEYS[phase]} />
                    {others > 0 && (
                        <span className="flex items-center gap-2 opacity-70">
                            <UsersThreeIcon size={14} />
                            {others}
                        </span>
                    )}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="end"
                sideOffset={8}
                className={`${MENU_CONTENT_CLASS} min-w-220`}
            >
                <DropdownMenuItem
                    className={MENU_ITEM_CLASS}
                    onSelect={() => void copyInviteLink(session.joinUrl, t)}
                >
                    <T keyName="collab.menu.copyInvite" />
                </DropdownMenuItem>
                <DropdownMenuItem
                    className={MENU_ITEM_CLASS}
                    onSelect={() => void saveSessionCopy(t)}
                >
                    <T keyName="collab.menu.saveCopy" />
                </DropdownMenuItem>
                <DropdownMenuSeparator className={MENU_SEPARATOR_CLASS} />
                <DropdownMenuItem
                    className={MENU_ITEM_CLASS}
                    onSelect={() => void leaveSession()}
                >
                    <T keyName="collab.menu.leave" />
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
