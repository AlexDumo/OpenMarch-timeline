/** TEMPORARY (see host.ts). Opening a demo or a file the viewer chose. */
import type { Demo } from "./demos";
import { host } from "./host";
import { prepareShow } from "./embed/prepare";

/**
 * Older shows (OpenMarch 0.1) and fork builds' shows, the demos among them,
 * need the app's own open steps before the host can read them.
 */
const openBytes = async (bytes: Uint8Array, name: string) =>
    host.open(await prepareShow(bytes), name);

export async function openDemo(demo: Demo) {
    const response = await fetch(demo.file);
    if (!response.ok) throw new Error(`${demo.file}: ${response.status}`);
    await openBytes(new Uint8Array(await response.arrayBuffer()), demo.name);
    const url = new URL(window.location.href);
    url.searchParams.set("demo", demo.id);
    window.history.replaceState(null, "", url);
}

/** Reads the file in the browser; it is never uploaded. */
export async function openFile(file: File) {
    await openBytes(
        new Uint8Array(await file.arrayBuffer()),
        file.name.replace(/\.dots$/i, ""),
    );
    const url = new URL(window.location.href);
    url.searchParams.delete("demo");
    window.history.replaceState(null, "", url);
}
