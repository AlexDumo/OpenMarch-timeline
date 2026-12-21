import type {
    CollabEngineApi,
    CollabHost,
    CollabNotice,
    CollabTransport,
} from "../engine/contract";
import { createAppHost, type AppHostIpc } from "./appHost";
import { useCollabStore } from "./collabStore";
import type { CollabSessionInfo } from "./ipc";
import {
    setCollabSessionActive,
    setSessionRefusalNotifier,
} from "./sessionGuard";
import { createWsTransport, type CollabSocketIpc } from "./wsTransport";
import { setSessionHistoryPerformer } from "@/shortcuts/handlers/historyQueue";

/**
 * Runs the open show's collaborative session in this window (ADR 0026): builds the host and the
 * transport, starts the engine, keeps the store current, routes undo/redo to the engine and turns
 * on the session guard. Started by `CollabRoot` once main says the open show is a session's (after
 * the window reloads into it); stopped when the window leaves the show.
 */

/** What the engine is built from */
export interface CollabEngineDeps {
    readonly host: CollabHost;
    readonly transport: CollabTransport;
    readonly sessionId: string;
    readonly clientId: string;
    readonly user: { readonly name: string };
    readonly appVersion: string;
    readonly fileVersion: string;
}

export type CollabEngineFactory = (deps: CollabEngineDeps) => CollabEngineApi;

/** The engine builder's parts this file needs */
export interface CollabEngineModule {
    readonly create: CollabEngineFactory;
    /** ADR 0026 §8 checksum of the open show (`src/collab/checksum.ts`) */
    readonly checksum: () => Promise<string>;
}

/**
 * TODO(engine-merge): set from the engine's module once it is merged, e.g. in this file:
 * `registerCollabEngine({ create: (deps) => new CollabEngine(deps), checksum: () =>
 * showChecksum(db) })`. Until then a session's show opens and the chip says it is connecting,
 * but nothing is sent or received.
 */
let engineModule: CollabEngineModule | null = null;

export function registerCollabEngine(module: CollabEngineModule): void {
    engineModule = module;
}

/** The checksum, for Make collaborative (the copy main prepared), or null before the merge */
export function collabChecksum(): (() => Promise<string>) | null {
    return engineModule?.checksum ?? null;
}

export interface SessionRuntimeOptions {
    readonly ipc: CollabSocketIpc & AppHostIpc;
    /** Shows a notice as a toast */
    readonly notify: (notice: CollabNotice) => void;
    /** Says a write was refused in the session ("Not available in a collaborative session yet") */
    readonly refuse: (what: string) => void;
}

/** Starts the session for `info`; returns the stop */
export function startSessionRuntime(
    info: CollabSessionInfo,
    { ipc, notify, refuse }: SessionRuntimeOptions,
): () => void {
    const stops: (() => void)[] = [];
    setCollabSessionActive(true);
    stops.push(() => setCollabSessionActive(false));
    stops.push(setSessionRefusalNotifier(refuse));

    const store = useCollabStore.getState();
    if (!engineModule) {
        console.warn(
            "Collaboration: no engine is registered (TODO(engine-merge)); the session is offline",
        );
        store.setSession(info, null);
        return () => {
            stops.forEach((stop) => stop());
            useCollabStore.getState().setSession(null, null);
        };
    }

    const transport = createWsTransport(ipc);
    const host = createAppHost({ ipc, checksum: engineModule.checksum });
    const engine = engineModule.create({
        host,
        transport,
        sessionId: info.sessionId,
        clientId: info.clientId,
        user: { name: info.userName },
        appVersion: info.appVersion,
        fileVersion: info.fileVersion,
    });
    store.setSession(info, engine);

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
    publish();
    // Messages the engine sends before the socket opens wait for it
    transport.start();
    void engine.start().catch((error: unknown) => {
        console.error("Collaboration: the session didn't start", error);
        publish();
    });

    return () => {
        stops.forEach((stop) => stop());
        engine.leave();
        // The engine may already have closed it; closing again does nothing
        transport.close();
        useCollabStore.getState().setSession(null, null);
    };
}
