/**
 * SPIKE (fork #1532), not for merge: the 3D View's host, in the editor's own
 * window.
 *
 * The 3D window talks to its host through `window.view3d` (`View3dApi`). In
 * Electron main relays it to the editor; on the web a BroadcastChannel does. In
 * the editor window there's nothing to relay: this loopback implements the same
 * API with an in-page bus, so `src/view3d/window` runs unchanged.
 *
 * What it does NOT do:
 * - `sqlRead`/`sqlReadBatch`: never called. `db.ts` picks `window.electron` when
 *   it exists, so the scene's queries read through the editor's own proxy and
 *   land in the editor's own TanStack cache. No IPC SQL, no second cache, no
 *   invalidation relay (the scene reads the same cache the editor invalidates).
 * - `autoOpen`: answers null, so the window's "keep opening" question never shows.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { View3dApi } from "../../../electron/preload/view3d";
import {
    VIEW3D_INVALIDATE_CHANNEL,
    showTimeAt,
    type View3dCameraPose,
    type View3dPayloads,
    type View3dPlaybackAction,
    type View3dPlaybackRequest,
    type View3dPublishChannel,
    type View3dVenueChangeRequest,
} from "../sync/protocol";
import { startView3dSync, useView3dSyncStore } from "../sync/view3dSyncStore";
import {
    getLivePlaybackPosition,
    playbackStartInfoRef,
} from "@/components/timeline/audio/AudioPlayer";

type Listener = (payload: unknown) => void;

/** Requests the 3D side sends, which the editor's publisher answers */
export interface LocalRequests {
    hello: undefined;
    "venue-change-request": View3dVenueChangeRequest;
    "playback-request": View3dPlaybackRequest;
    camera: View3dCameraPose;
}

const publishListeners = new Map<string, Set<Listener>>();
const requestListeners = new Map<string, Set<Listener>>();

function add(map: Map<string, Set<Listener>>, key: string, fn: Listener) {
    let set = map.get(key);
    if (!set) map.set(key, (set = new Set()));
    set.add(fn);
    return () => {
        set.delete(fn);
    };
}

/** Editor → in-page 3D: what `window.electron.publishToView3d` sends to the window */
export function publishLocally<C extends View3dPublishChannel>(
    channel: C,
    payload: View3dPayloads[C],
) {
    publishListeners.get(channel)?.forEach((fn) => fn(payload));
}

/** Editor side: listens to the in-page 3D's requests */
export function onLocalRequest<K extends keyof LocalRequests>(
    kind: K,
    fn: (payload: LocalRequests[K]) => void,
): () => void {
    return add(requestListeners, kind, fn as Listener);
}

function request<K extends keyof LocalRequests>(
    kind: K,
    payload: LocalRequests[K],
) {
    // Async, like IPC: a request never runs inside the 3D side's own handler
    queueMicrotask(() =>
        requestListeners.get(kind)?.forEach((fn) => fn(payload)),
    );
}

const loopbackApi: View3dApi = {
    isMacOS: window.electron?.isMacOS ?? false,
    sqlRead: () =>
        Promise.reject(new Error("in-editor 3D reads through window.electron")),
    sqlReadBatch: () =>
        Promise.reject(new Error("in-editor 3D reads through window.electron")),
    hello: () => request("hello", undefined),
    on: (channel, callback) =>
        add(publishListeners, channel, callback as Listener),
    requestVenueChange: (settings, base) =>
        request("venue-change-request", { settings, base }),
    requestCamerasChange: (cameras) =>
        request("venue-change-request", { cameras }),
    requestSilkArtwork: (silkArtwork) =>
        request("venue-change-request", { silkArtwork }),
    requestUniformPack: (uniformPack) =>
        request("venue-change-request", { uniformPack }),
    autoOpen: {
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(),
    },
    requestPlayback: (action: View3dPlaybackAction, release = false) =>
        request("playback-request", { action, release }),
    sendCamera: (pose) => request("camera", pose),
    requestPlaybackSpeed: (speed) =>
        request("playback-request", { action: "setPlaybackSpeed", speed }),
};

/**
 * Installs the loopback as `window.view3d` (the editor window has none) and
 * feeds the 3D side's sync store from the in-page bus.
 *
 * The clock: the editor already owns the audio, so while playing the scene
 * reads the live audio position every frame instead of extrapolating from a
 * clock message (no drift, no heartbeat needed). Paused, it keeps the
 * protocol's anchor, which is the playhead.
 *
 * @returns a function that stops it
 */
export function startInEditorView3d(queryClient: QueryClient): () => void {
    const hadApi = "view3d" in window && window.view3d !== undefined;
    if (!hadApi)
        (window as unknown as { view3d: View3dApi }).view3d = loopbackApi;

    // Generic invalidations would loop (same client); only the 3D-only keys
    // (timeline resolver, hold styles) come over the bus, and they apply to
    // the editor's own client.
    const stopSync = startView3dSync(
        {
            hello: loopbackApi.hello,
            on: ((channel: View3dPublishChannel, callback: Listener) =>
                add(publishListeners, channel, (payload) => {
                    if (channel !== VIEW3D_INVALIDATE_CHANNEL)
                        return callback(payload);
                    const keys = (
                        payload as View3dPayloads[typeof VIEW3D_INVALIDATE_CHANNEL]
                    ).queryKeys;
                    if (
                        keys.every(
                            (key) =>
                                typeof key[0] === "string" &&
                                key[0].startsWith("view3d_"),
                        )
                    )
                        callback(payload);
                })) as View3dApi["on"],
        },
        queryClient,
    );

    const originalShowMs = useView3dSyncStore.getState().showMs;
    useView3dSyncStore.setState({
        showMs: (nowWallMs) => {
            const { clock } = useView3dSyncStore.getState();
            if (!clock) return 0;
            if (clock.playing && playbackStartInfoRef.current)
                return getLivePlaybackPosition() * 1000;
            return showTimeAt(
                clock,
                nowWallMs ?? performance.timeOrigin + performance.now(),
            );
        },
    });

    return () => {
        stopSync();
        useView3dSyncStore.setState({ showMs: originalShowMs, clock: null });
        if (!hadApi && window.view3d === loopbackApi)
            delete (window as unknown as { view3d?: View3dApi }).view3d;
    };
}
