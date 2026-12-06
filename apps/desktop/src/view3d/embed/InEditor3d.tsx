/**
 * SPIKE (fork #1532), not for merge: the 3D View's scene inside the editor
 * window, where the field goes (`director3dFlag.ts` turns it on).
 *
 * It renders the window's `Scene` and (optionally) its overlay under the
 * editor's own providers: the editor's query client (so the scene reads the
 * editor's cache), Tolgee and theme. The in-page host
 * (`inEditorHost.ts`) stands in for main's relay.
 */
import { useEffect, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { useQueryClient } from "@tanstack/react-query";
import { probeWebGL } from "@/field/fieldQuality";
import Scene from "@/view3d/window/Scene";
import View3dOverlay from "@/view3d/window/overlay/View3dOverlay";
import {
    startPrefsSync,
    useView3dSceneStore,
} from "@/view3d/window/sceneStore";
import { startInEditorView3d } from "./inEditorHost";
import { useView3dSyncStore } from "@/view3d/sync/view3dSyncStore";
import { director3dStats, useDirector3dStore } from "./director3dFlag";

/** Counts the frames the in-editor canvas draws, for the spike's numbers */
function FrameStats() {
    const gl = useThree((s) => s.gl);
    useFrame(() => {
        director3dStats.frames3d++;
        // Read after the previous frame's render: close enough for a spike
        director3dStats.calls3d = gl.info.render.calls;
        director3dStats.triangles3d = gl.info.render.triangles;
        director3dStats.textures3d = gl.info.memory.textures;
        director3dStats.geometries3d = gl.info.memory.geometries;
        const sync = useView3dSyncStore.getState();
        director3dStats.playing = !!sync.clock?.playing;
        director3dStats.showMs = sync.showMs();
    });
    return null;
}

export default function InEditor3d() {
    const queryClient = useQueryClient();
    const overlay = useDirector3dStore((s) => s.overlay);
    const [started, setStarted] = useState(false);

    // Probed once, before the scene makes its context, like the window does
    useState(() => {
        const kind = probeWebGL().kind;
        useView3dSceneStore.getState()._setSoftwareGl(kind === "software");
        return kind;
    });

    useEffect(() => {
        const stopHost = startInEditorView3d(queryClient);
        const stopPrefs = startPrefsSync();
        setStarted(true);
        return () => {
            stopHost();
            stopPrefs();
        };
    }, [queryClient]);

    return (
        <div
            className="rounded-6 relative h-full min-h-0 w-full min-w-0 overflow-hidden"
            data-testid="director3d"
        >
            {started && (
                <Scene>
                    <FrameStats />
                </Scene>
            )}
            {started && overlay && <View3dOverlay />}
        </div>
    );
}
