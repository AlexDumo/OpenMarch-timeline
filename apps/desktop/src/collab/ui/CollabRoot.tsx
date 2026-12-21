import { useEffect } from "react";
import { ClaimPrompt } from "../claims/ClaimPrompt";
import { toast } from "sonner";
import tolgee from "@/global/singletons/Tolgee";
import { COLLAB_MENU_ACTIONS } from "@/global/menuActions";
import { usePaletteSource } from "@/shortcuts/palette/sources";
import { useCollabStore } from "../session/collabStore";
import { noticeText } from "../session/notices";
import { startSessionRuntime } from "../session/sessionRuntime";
import { watchingRefusalText } from "../session/watchMode";
import {
    InviteDialog,
    JoinSessionDialog,
    MakeCollaborativeDialog,
    PENDING_MESSAGE_KEY,
} from "./CollabDialogs";
import { copyInviteLink, leaveSession, saveSessionCopy } from "./SessionChip";
import { useCollabSettings } from "./useCollabSettings";
// Scenario reads under Playwright only (window.openmarchCollab)
import "../session/scenarioHooks";
import type { Translate } from "@/shortcuts/labels";

/**
 * The collaboration mount (ADR 0026), once at the top of the desktop app. With Settings >
 * Experimental > Collaboration off and no session open it reads the setting and renders nothing:
 * no menu listener, no palette entries, no session. Desktop only.
 */
export default function CollabRoot({
    databaseIsReady,
}: {
    databaseIsReady: boolean;
}) {
    useCollabSettings();
    const enabled = useCollabStore((state) => state.enabled);
    const inSession = useSessionRuntime(databaseIsReady);
    if (!enabled && !inSession) return null;
    return (
        <CollabActive databaseIsReady={databaseIsReady} inSession={inSession} />
    );
}

/**
 * Starts the session's runtime when main says the open show is a session's. Asked once per show
 * that opens (one IPC call, setting on or off: a session survives the setting being turned off
 * until it is left or the show closes, and needs its guard and its Leave meanwhile).
 */
function useSessionRuntime(databaseIsReady: boolean): boolean {
    const session = useCollabStore((state) => state.session);
    useEffect(() => {
        if (!databaseIsReady || !window.electron?.collab) return;
        let live = true;
        let stop: (() => void) | null = null;
        void window.electron.collab.state().then((info) => {
            if (!live || !info) return;
            stop = startSessionRuntime(info, {
                ipc: window.electron.collab,
                notify: (notice) => showNotice(notice),
                refuse: () => refusalToast(),
                t: (key, params) => appT(key, params),
                watching: () => watchingToast(),
            });
            // Made here: the invite link shows once, right after the window reloads into it
            const shownKey = `openmarch.collab.inviteShown.${info.sessionId}`;
            if (info.madeHere && !sessionStorage.getItem(shownKey)) {
                sessionStorage.setItem(shownKey, "1");
                useCollabStore.getState().openDialog("invite");
            }
        });
        return () => {
            live = false;
            stop?.();
        };
    }, [databaseIsReady]);
    return session !== null;
}

/** The app language, outside React (the runtime starts before any toast is shown) */
const appT: Translate = (key, params) => tolgee.t(key, params);

function showNotice(notice: Parameters<typeof noticeText>[0]) {
    const said = noticeText(notice, appT);
    if (!said) return;
    if (said.warning) toast.warning(said.text);
    else toast(said.text);
}

function refusalToast() {
    toast.warning(appT("collab.notAvailable"));
}

/** One toast however many refusals come at once (a drag, a held key) */
function watchingToast() {
    toast.warning(watchingRefusalText(appT), { id: "collab-watching" });
}

function CollabActive({
    databaseIsReady,
    inSession,
}: {
    databaseIsReady: boolean;
    inSession: boolean;
}) {
    // A message Make collaborative left before the window reloaded
    useEffect(() => {
        const pending = sessionStorage.getItem(PENDING_MESSAGE_KEY);
        if (!pending) return;
        sessionStorage.removeItem(PENDING_MESSAGE_KEY);
        // After the Toaster mounts
        const timer = setTimeout(() => toast.error(pending), 300);
        return () => clearTimeout(timer);
    }, []);

    // File ▸ Make collaborative…, Join session… and Leave session
    useEffect(
        () =>
            window.electron.onMenuAction((action) => {
                if (action === COLLAB_MENU_ACTIONS.make.action) {
                    if (databaseIsReady && !inSession)
                        useCollabStore.getState().openDialog("make");
                } else if (action === COLLAB_MENU_ACTIONS.join.action) {
                    if (!inSession)
                        useCollabStore.getState().openDialog("join");
                } else if (action === COLLAB_MENU_ACTIONS.leave.action) {
                    if (inSession) void leaveSession();
                }
            }),
        [databaseIsReady, inSession],
    );

    usePaletteSource("collab", ({ t: tr }) => {
        const group = tr("collab.palette.group");
        const session = useCollabStore.getState().session;
        if (session)
            return [
                {
                    id: "collab:copyInvite",
                    label: tr("collab.menu.copyInvite"),
                    group,
                    run: () => void copyInviteLink(session.joinUrl, tr),
                },
                {
                    id: "collab:saveCopy",
                    label: tr("collab.menu.saveCopy"),
                    group,
                    run: () => void saveSessionCopy(tr),
                },
                {
                    id: "collab:leave",
                    label: tr("collab.menu.leave"),
                    group,
                    run: () => void leaveSession(),
                },
            ];
        if (!useCollabStore.getState().enabled) return [];
        return [
            ...(databaseIsReady
                ? [
                      {
                          id: "collab:make",
                          label: tr("menu.file.collabMake"),
                          group,
                          run: () =>
                              useCollabStore.getState().openDialog("make"),
                      },
                  ]
                : []),
            {
                id: "collab:join",
                label: tr("menu.file.collabJoin"),
                group,
                run: () => useCollabStore.getState().openDialog("join"),
            },
        ];
    });

    return (
        <>
            <MakeCollaborativeDialog />
            <JoinSessionDialog />
            <InviteDialog />
            <ClaimPrompt />
        </>
    );
}
