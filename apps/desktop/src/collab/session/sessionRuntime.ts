import { refuse } from "@/commands/runCommand";
import type { CommandResult } from "@/commands/result";
import type { SessionWritePolicy } from "@/db-functions/history";
import { setSessionHistoryPerformer } from "@/shortcuts/handlers/historyQueue";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { useIsolationPlanStore } from "@/timeline/timelineIsolationPlan";
import type { CollabNotice } from "../engine/contract";
import { createCollabEngine } from "../engine/engine";
import { startSessionHooks } from "../engine/sessionWiring";
import { connectCollabComments } from "../comments/commentsStore";
import { connectCollabPresence } from "../presence/collabPresenceStore";
import { createAppHost, sendsRowChanges, type AppHostIpc } from "./appHost";
import { useCollabStore } from "./collabStore";
import type { CollabSessionInfo } from "./ipc";
import {
    setCollabSessionActive,
    setSessionRefusalNotifier,
} from "./sessionGuard";
import {
    mainWriterOf,
    refuseWhileWatching,
    setWatchedWriter,
    startWatchMode,
    watchingRefusalText,
} from "./watchMode";
import { collabWritePolicy } from "./writePolicy";
import { createEngineTransport, type CollabSocketIpc } from "./wsTransport";
import { db } from "@/global/database/db";
import { useSelectedMarchersStore } from "@/stores/SelectedMarchersStore";
import { browserTimers } from "../presence/presencePublisher";
import { getCollabRoster } from "../presence/collabPresenceStore";
import { createEditGate } from "../claims/editGate";
import {
    askClaim,
    currentGateWrite,
    currentOthersClaims,
    noteGateWrite,
    busyRecently,
    noteLocalEdit,
    setActiveEditGate,
    setOwnBusy,
    useClaimsStore,
} from "../claims/claimsStore";
import { TIMING_CHANGED, timingFingerprint } from "../claims/timing";

/**
 * Runs the open show's collaborative session in this window (ADR 0026): builds the host, starts
 * the engine (which opens a socket through main for each connection), hooks the app's write
 * paths to it, routes undo/redo to it, keeps the store current and turns on the session guard.
 * Started by `CollabRoot` once main says the open show is a session's (after the window reloads
 * into it); stopped when the window leaves the show.
 */

type Translate = (
    key: string,
    params?: Record<string, string | number>,
) => string;

export interface SessionRuntimeOptions {
    readonly ipc: CollabSocketIpc & AppHostIpc;
    /** Shows a notice as a toast */
    readonly notify: (notice: CollabNotice) => void;
    /** Says a write was refused in the session ("Not available in a collaborative session yet") */
    readonly refuse: (what: string) => void;
    /** The app language, for refusals a command's caller shows */
    readonly t: Translate;
    /** Says an edit was refused because this window only watches ("You're watching…") */
    readonly watching?: () => void;
}

/** Why the session couldn't take or run a command, as a refusal the person's surface shows */
export function sessionRefusal(reason: string, t: Translate): CommandResult {
    switch (reason) {
        case "ended":
            return refuse("not_ready", t("collab.refusal.ended"));
        case "watching":
            return refuse("edit_refused", watchingRefusalText(t));
        case TIMING_CHANGED:
            return refuse("busy", t("collab.claims.turnedBack"));
        case "claim_cancelled":
            // The person chose Cancel at "Sam is editing these performers.": nothing to say
            return refuse("edit_refused", "");
        case "not_shareable":
            return refuse("edit_refused", t("collab.notAvailable"));
        case "too_large":
            return refuse("file_too_large", t("collab.refusal.tooLarge"));
        case "offline":
        case "joining":
        case "reloading":
        case "catching_up":
        case "replace_in_flight":
        case "history_in_flight":
        case "settling":
        case "rerunning":
        case "pending":
            return refuse("busy", t("collab.refusal.busy"));
        default:
            return refuse("edit_refused", t("collab.refusal.failed"));
    }
}

/**
 * What the session gate does with a write that isn't a command (ADR 0026 §9): a watcher's is
 * refused, saying "You're watching…"; anyone else's is replaced or blocked by the write policy,
 * and a blocked one says so where it was tried (`refused`).
 */
export function sessionWritePolicy(
    refused: (what: string) => void,
): SessionWritePolicy {
    return (funcName) => {
        if (refuseWhileWatching(funcName)) return "block";
        const policy = collabWritePolicy(funcName);
        if (policy === "block") refused(funcName);
        return policy;
    };
}

/** An isolated move's edits read a plan only this window has: isolation ends as a session starts */
function endIsolation(): void {
    const timeline = useTimelineSelectionStore.getState();
    if (timeline.isolation) timeline.exitIsolation();
    if (useIsolationPlanStore.getState().current)
        useIsolationPlanStore.getState().set(null);
}

/** Starts the session for `info`; returns the stop */
// eslint-disable-next-line max-lines-per-function
export function startSessionRuntime(
    info: CollabSessionInfo,
    { ipc, notify, refuse: refused, t, watching }: SessionRuntimeOptions,
): () => void {
    const stops: (() => void)[] = [];
    const watchOnly = info.watchOnly === true;
    // A watch-only seat: every edit is refused here first, and says so (the referee refuses too)
    if (watchOnly) stops.push(startWatchMode(watching ?? (() => {})));
    setCollabSessionActive(true);
    stops.push(() => setCollabSessionActive(false));
    stops.push(setSessionRefusalNotifier(refused));
    endIsolation();

    const engine = createCollabEngine({
        host: createAppHost({ ipc }),
        connect: () => createEngineTransport(ipc),
        clientId: info.clientId,
        user: { name: info.userName },
        ...(watchOnly ? { role: "watch" as const } : {}),
        appVersion: info.appVersion,
        fileVersion: info.fileVersion,
        log: (message, detail) =>
            detail === undefined
                ? // eslint-disable-next-line no-console
                  console.info(`Collaboration: ${message}`)
                : console.warn(`Collaboration: ${message}`, detail),
    });
    useCollabStore.getState().setSession(info, engine);

    // Others' claims ask before an edit of their performers, and someone changing the timing
    // holds this window's edits for a moment (collab/claims)
    const gate = createEditGate({
        engine,
        othersBusy: () => useClaimsStore.getState().busyBy,
        onOthersChange: (listener) => useClaimsStore.subscribe(listener),
        setOwnBusy,
        fingerprint: () => timingFingerprint(db),
        editedIds: () =>
            useSelectedMarchersStore
                .getState()
                .selectedMarchers.map((marcher) => marcher.id),
        othersClaims: () => currentOthersClaims(getCollabRoster()),
        askClaim,
        noteEdit: noteLocalEdit,
        currentWrite: currentGateWrite,
        timers: browserTimers,
    });
    setActiveEditGate(gate);
    stops.push(() => {
        setActiveEditGate(null);
        setOwnBusy(false);
        useClaimsStore.getState().prompt?.answer(false);
    });

    // Writing commands go to the engine; writes that aren't commands are replaced or blocked
    // (docs/collaboration/write-policy.md). A blocked one says so where it was tried
    stops.push(
        startSessionHooks(gate, {
            policy: (funcName) => {
                noteGateWrite(funcName);
                return sessionWritePolicy(refused)(funcName);
            },
            refusal: (reason) => {
                if (reason === "watching") refuseWhileWatching("command");
                return sessionRefusal(reason, t);
            },
            // Every edit travels as its row changes; the policy only decides without them. A
            // watcher keeps the policy path, which refuses its edits before they run
            rowChanges: !watchOnly && sendsRowChanges(ipc),
        }),
    );

    const publish = () => {
        const members = engine.members();
        useCollabStore.getState().setEngineState(engine.status(), members);
        // The name a watcher's refusals and banner use
        if (watchOnly) setWatchedWriter(mainWriterOf(members)?.name ?? null);
    };
    stops.push(engine.subscribe(publish));
    // A replace refused because someone changed the timing just then is a move turned back
    stops.push(
        engine.onNotice((notice) =>
            notify(
                notice.kind === "rejected" &&
                    notice.code === "stale_base" &&
                    busyRecently()
                    ? {
                          kind: "refused",
                          reason: TIMING_CHANGED,
                          label: notice.label,
                      }
                    : notice,
            ),
        ),
    );
    // Undo and redo are the session's (ADR 0026 §6): only your own newest change, while it is
    // still on top; the engine sends them as entries
    stops.push(
        setSessionHistoryPerformer(async (direction) => {
            // A watcher's ⌘Z is refused out loud, never a silent dead key
            if (refuseWhileWatching(direction)) return true;
            const status = engine.status();
            if (direction === "undo" ? !status.canUndo : !status.canRedo)
                return false;
            await (direction === "undo" ? engine.undo() : engine.redo());
            return true;
        }),
    );
    // Presence (who is where) reads the engine's members and sends this window's state
    connectCollabPresence(engine);
    stops.push(() => connectCollabPresence(null));
    // Comments (session data in the referee, not the show) read and send through the engine
    connectCollabComments(engine, info.clientId);
    stops.push(() => connectCollabComments(null));
    publish();
    void engine.start().catch((error: unknown) => {
        console.error("Collaboration: the session didn't start", error);
        publish();
    });

    return () => {
        stops.forEach((stop) => stop());
        engine.leave();
        useCollabStore.getState().setSession(null, null);
    };
}
