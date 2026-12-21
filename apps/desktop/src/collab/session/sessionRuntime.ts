import { refuse } from "@/commands/runCommand";
import type { CommandResult } from "@/commands/result";
import { setSessionHistoryPerformer } from "@/shortcuts/handlers/historyQueue";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { useIsolationPlanStore } from "@/timeline/timelineIsolationPlan";
import type { CollabNotice } from "../engine/contract";
import { createCollabEngine } from "../engine/engine";
import { startSessionHooks } from "../engine/sessionWiring";
import { connectCollabComments } from "../comments/commentsStore";
import { connectCollabPresence } from "../presence/collabPresenceStore";
import { createAppHost, type AppHostIpc } from "./appHost";
import { useCollabStore } from "./collabStore";
import type { CollabSessionInfo } from "./ipc";
import {
    setCollabSessionActive,
    setSessionRefusalNotifier,
} from "./sessionGuard";
import { collabWritePolicy } from "./writePolicy";
import { createEngineTransport, type CollabSocketIpc } from "./wsTransport";

/**
 * Runs the open show's collaborative session in this window (ADR 0026): builds the host, starts
 * the engine (which opens a socket through main for each connection), hooks the app's write
 * paths to it, routes undo/redo to it, keeps the store current and turns on the session guard.
 * Started by `CollabRoot` once main says the open show is a session's (after the window reloads
 * into it); stopped when the window leaves the show.
 */

type Translate = (key: string) => string;

export interface SessionRuntimeOptions {
    readonly ipc: CollabSocketIpc & AppHostIpc;
    /** Shows a notice as a toast */
    readonly notify: (notice: CollabNotice) => void;
    /** Says a write was refused in the session ("Not available in a collaborative session yet") */
    readonly refuse: (what: string) => void;
    /** The app language, for refusals a command's caller shows */
    readonly t: Translate;
}

/** Why the session couldn't take or run a command, as a refusal the person's surface shows */
export function sessionRefusal(reason: string, t: Translate): CommandResult {
    switch (reason) {
        case "ended":
            return refuse("not_ready", t("collab.refusal.ended"));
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
        case "pending":
            return refuse("busy", t("collab.refusal.busy"));
        default:
            return refuse("edit_refused", t("collab.refusal.failed"));
    }
}

/** An isolated move's edits read a plan only this window has: isolation ends as a session starts */
function endIsolation(): void {
    const timeline = useTimelineSelectionStore.getState();
    if (timeline.isolation) timeline.exitIsolation();
    if (useIsolationPlanStore.getState().current)
        useIsolationPlanStore.getState().set(null);
}

/** Starts the session for `info`; returns the stop */
export function startSessionRuntime(
    info: CollabSessionInfo,
    { ipc, notify, refuse: refused, t }: SessionRuntimeOptions,
): () => void {
    const stops: (() => void)[] = [];
    setCollabSessionActive(true);
    stops.push(() => setCollabSessionActive(false));
    stops.push(setSessionRefusalNotifier(refused));
    endIsolation();

    const engine = createCollabEngine({
        host: createAppHost({ ipc }),
        connect: () => createEngineTransport(ipc),
        clientId: info.clientId,
        user: { name: info.userName },
        appVersion: info.appVersion,
        fileVersion: info.fileVersion,
        log: (message, detail) =>
            detail === undefined
                ? // eslint-disable-next-line no-console
                  console.info(`Collaboration: ${message}`)
                : console.warn(`Collaboration: ${message}`, detail),
    });
    useCollabStore.getState().setSession(info, engine);

    // Writing commands go to the engine; writes that aren't commands are replaced or blocked
    // (docs/collaboration/write-policy.md). A blocked one says so where it was tried
    stops.push(
        startSessionHooks(engine, {
            policy: (funcName) => {
                const policy = collabWritePolicy(funcName);
                if (policy === "block") refused(funcName);
                return policy;
            },
            refusal: (reason) => sessionRefusal(reason, t),
        }),
    );

    const publish = () =>
        useCollabStore
            .getState()
            .setEngineState(engine.status(), engine.members());
    stops.push(engine.subscribe(publish));
    stops.push(engine.onNotice(notify));
    // Undo and redo are the session's (ADR 0026 §6): only your own newest change, while it is
    // still on top; the engine sends them as entries
    stops.push(
        setSessionHistoryPerformer(async (direction) => {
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
