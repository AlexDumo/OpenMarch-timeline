/**
 * Loads om-pose's marcher assets in the 3D View window (ADR 0010 D-7).
 *
 * Vite emits each GLB and the manifest as its own file (`?url`), so they stay
 * out of the JavaScript bundle and nothing is fetched until a show needs it.
 * The window loads them from the app's files (`app://openmarch` in the packaged app),
 * never from the network. Each load is cached for the window's lifetime.
 */
// cspell:ignore gltf
import type { AnimationClip, Group, SkinnedMesh } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import manifestUrl from "@/view3d/assets/om-pose/manifest.json?url";
import crabManifestUrl from "@/view3d/assets/om-pose/crab/manifest.json?url";
import turnsManifestUrl from "@/view3d/assets/om-pose/turns/manifest.json?url";
import type { Manifest } from "@/view3d/render/step-blend.js";
import {
    BODY_TYPES,
    classTag,
    type BodyType,
    type HeightClass,
} from "@/view3d/core/marchers/looks";
import { restoreStillPose } from "./stillPose";
import { fillMirrorTravel } from "./fillMirrorTravel";

const bodyUrls = import.meta.glob<string>(
    "../../../assets/om-pose/bodies/*.glb",
    { query: "?url", import: "default", eager: true },
);
const clipUrls = import.meta.glob<string>(
    "../../../assets/om-pose/clips/*.glb",
    { query: "?url", import: "default", eager: true },
);

const crabClipUrls = import.meta.glob<string>(
    "../../../assets/om-pose/crab/*.glb",
    { query: "?url", import: "default", eager: true },
);

const turnClipUrls = import.meta.glob<string>(
    "../../../assets/om-pose/turns/*.glb",
    { query: "?url", import: "default", eager: true },
);

const urlFor = (urls: Record<string, string>, file: string) => {
    const key = Object.keys(urls).find((k) => k.endsWith(`/${file}`));
    if (!key) throw new Error(`3D View: no bundled asset ${file}`);
    return urls[key];
};

export interface LoadedBody {
    scene: Group;
    mesh: SkinnedMesh;
}

let manifestPromise: Promise<Manifest> | null = null;
let bodiesPromise: Promise<Map<BodyType, LoadedBody>> | null = null;
const classPromises = new Map<HeightClass, Promise<AnimationClip[]>>();
let crabManifestPromise: Promise<Manifest> | null = null;
const crabPromises = new Map<HeightClass, Promise<AnimationClip[]>>();
let turnsManifestPromise: Promise<Manifest> | null = null;
const turnPromises = new Map<HeightClass, Promise<AnimationClip[]>>();

/** The clip manifest (what each clip is, how far it travels). */
export function loadManifest(): Promise<Manifest> {
    manifestPromise ??= fetch(manifestUrl).then((r) => {
        if (!r.ok) throw new Error(`3D View: manifest ${r.status}`);
        return r.json() as Promise<Manifest>;
    });
    return manifestPromise;
}

/** The crab clips' manifest: shows without percussion never fetch it. */
export function loadCrabManifest(): Promise<Manifest> {
    crabManifestPromise ??= fetch(crabManifestUrl).then((r) => {
        if (!r.ok) throw new Error(`3D View: crab manifest ${r.status}`);
        return r.json() as Promise<Manifest>;
    });
    return crabManifestPromise;
}

/**
 * The direction changes at every step size but 8-to-5 (those come with the
 * main clips): loaded only when a show needs one.
 */
export function loadTurnsManifest(): Promise<Manifest> {
    turnsManifestPromise ??= fetch(turnsManifestUrl)
        .then((r) => {
            if (!r.ok) throw new Error(`3D View: turns manifest ${r.status}`);
            return r.json() as Promise<Manifest>;
        })
        .then(fillMirrorTravel);
    return turnsManifestPromise;
}

/** Manifests as one, in order; null ones (a pack not loaded) are skipped. */
export function joinManifests(
    base: Manifest,
    ...more: (Manifest | null)[]
): Manifest {
    const extra = more.filter((m): m is Manifest => m !== null);
    if (extra.length === 0) return base;
    const clips = (m: Manifest) => (Array.isArray(m) ? m : m.clips);
    return {
        ...(Array.isArray(base) ? {} : base),
        clips: [...clips(base), ...extra.flatMap(clips)],
    };
}

/** Every direction change clip of one height class in the turns pack (one GLB). */
export function loadTurnClips(h: HeightClass): Promise<AnimationClip[]> {
    let p = turnPromises.get(h);
    if (!p) {
        p = new GLTFLoader()
            .loadAsync(urlFor(turnClipUrls, `clips-${classTag(h)}.glb`))
            .then((gltf) => restoreStillPose(gltf.animations));
        turnPromises.set(h, p);
    }
    return p;
}

/** Every crab clip of one height class (one packed GLB). */
export function loadCrabClips(h: HeightClass): Promise<AnimationClip[]> {
    let p = crabPromises.get(h);
    if (!p) {
        p = new GLTFLoader()
            .loadAsync(urlFor(crabClipUrls, `clips-${classTag(h)}.glb`))
            .then((gltf) => restoreStillPose(gltf.animations));
        crabPromises.set(h, p);
    }
    return p;
}

async function loadBody(type: BodyType): Promise<LoadedBody> {
    const gltf = await new GLTFLoader().loadAsync(
        urlFor(bodyUrls, `${type}.glb`),
    );
    let mesh: SkinnedMesh | null = null;
    gltf.scene.traverse((o) => {
        if (!mesh && (o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh;
    });
    if (!mesh) throw new Error(`3D View: body ${type} has no skinned mesh`);
    return { scene: gltf.scene, mesh };
}

const bodyPromises = new Map<BodyType, Promise<LoadedBody>>();

/** One body (about 250 KB), loaded once; a failed load lets the next ask try again. */
export function loadOneBody(type: BodyType): Promise<LoadedBody> {
    let p = bodyPromises.get(type);
    if (!p) {
        p = loadBody(type).catch((error: unknown) => {
            bodyPromises.delete(type);
            throw error;
        });
        bodyPromises.set(type, p);
    }
    return p;
}

/** All seven bodies (about 1.7 MB). */
export function loadBodies(): Promise<Map<BodyType, LoadedBody>> {
    bodiesPromise ??= Promise.all(BODY_TYPES.map(loadOneBody)).then(
        (bodies) => new Map(BODY_TYPES.map((t, i) => [t, bodies[i]])),
    );
    return bodiesPromise;
}

/** Every clip of one height class (one packed GLB, about 2 MB). */
export function loadClassClips(h: HeightClass): Promise<AnimationClip[]> {
    let p = classPromises.get(h);
    if (!p) {
        p = new GLTFLoader()
            .loadAsync(urlFor(clipUrls, `clips-${classTag(h)}.glb`))
            .then((gltf) => restoreStillPose(gltf.animations));
        classPromises.set(h, p);
    }
    return p;
}
