/**
 * The 3D View scene (P3.1, design.md sections 4 to 6 and 9).
 *
 * Reads the show's venue settings, field properties and field image through
 * the window's query client, and assembles the field surface, the venue kit
 * (from the registry in `view3d/core/kits`), the shared environment and one
 * crowd. Each piece is built in its own effect, keyed only on the inputs it
 * uses, and is removed and disposed when those inputs change:
 *
 * - environment: the build quality;
 * - kit: kit id, field footprint, venue params, the build quality, and
 *   whether the show has its own podium item in front of the field (which
 *   hides the venue's);
 * - field surface: field properties, the kit's surface style, venue params,
 *   field image, renderer limits;
 * - crowd: kit, crowd toggle, team colors, the build quality;
 * - lighting: applied to the environment and the kit, never rebuilds.
 *
 * Quality follows the viewer's choice (`qualityPreference.ts`). The tier's
 * shadows, bloom, glare and pixel ratio apply live (`qualityTiers.ts`);
 * only the build quality, which Medium and High share, rebuilds. In `auto`
 * the scene steps along the ladder while it draws and logs each step
 * (`qualityLadder.ts`); a step never rebuilds.
 *
 * What it built is published in `useView3dSceneStore` (`sceneStore.ts`) for
 * the camera rig and the overlay. The camera rig (`camera/CameraRig.tsx`,
 * P3.2) places and moves the camera. Performers (`performers/`), props
 * (`props/PropBlocks.tsx`) and items with a built-in model
 * (`props/PitModels.tsx`) follow the editor's playback.
 */
// cspell:ignore frameloop
import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import DrawWhenNeeded from "./DrawWhenNeeded";
import { followsChained, requestDraw } from "./drawWake";
import { frameCapped } from "./drawPolicy";
import { useQuery } from "@tanstack/react-query";
import {
    fieldFootprint,
    pixelsToWorld,
    type FieldProperties,
} from "@openmarch/core";
import {
    ACESFilmicToneMapping,
    AgXToneMapping,
    NeutralToneMapping,
    PCFShadowMap,
    PerspectiveCamera,
    SRGBColorSpace,
    Vector3,
    WebGLRenderTarget,
    type Camera,
    type ToneMapping,
    type Vector3Tuple,
} from "three";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { useVenueSettings } from "@/hooks/queries/useVenueSettings";
import { useShowCameras } from "@/hooks/queries/useShowCameras";
import type { ShowVenueCameras } from "@/view3d/core/cameraList";
import {
    blobLightOf,
    buildCrowd,
    collectBlobLamps,
    createEnvironment,
    createEnvironmentMap,
    defaultCrowdPalette,
    lightingValues,
    includePoints,
    setGlareBloom,
    setKitShadows,
    shadowRegionForField,
    type Environment,
    type LightingValues,
} from "@/view3d/core/environment";
import {
    supportsAmbientOcclusion,
    supportsPostPipeline,
    type BloomSettings,
} from "@/view3d/core/post";
import { useCameraStore } from "./camera/cameraStore";
import { buildFieldSurface, venueFootprint } from "@/view3d/core/field";
import { syncLightPools } from "./fieldLightPools";
import {
    DEFAULT_CROWD_DENSITY,
    KIT_BUILDERS,
    KIT_FIELD_ART,
    KIT_FIELD_TURF,
    kitFieldProperties,
    placeKitField,
    kitFieldStyle,
} from "@/view3d/core/kits";
import type {
    CameraSeat,
    FieldFootprint,
    KitResult,
    VenueParams,
} from "@/view3d/core/types";
import { shownKit, type VenueSettings } from "@/view3d/core/venueSettings";
import CameraRig from "./camera/CameraRig";
import CameraPosePublisher from "./camera/CameraPosePublisher";
import { DEFAULT_NEAR } from "./camera/rigMath";
import { CROWD_CLEAR_RADIUS, useView3dSceneStore } from "./sceneStore";
import { useFieldImage } from "./useFieldImage";
import {
    LIGHTEN_LOG_MESSAGE,
    createLadderState,
    fallbackStep,
    ladderLogMessage,
    stepLadder,
    type LadderState,
} from "./qualityLadder";
import { saveLearnedRung } from "./qualityPreference";
import { TIER_SETTINGS, drawsShadows, pixelRatioFor } from "./qualityTiers";
import Performers from "./performers/Performers";
import PropBlocks from "./props/PropBlocks";
import PitModels from "./props/PitModels";
import { warmLightingPresets, warmVariants } from "./warmLighting";
import PostFx from "./PostFx";
import { idleAoAllowed, loadIdleAoSwitch } from "./idleAo";
import DebugGpuLoad, { gpuLoadFromUrl } from "./DebugGpuLoad";
import { allItemsQueryOptions } from "@/hooks/queries/useItems";
import { allMarcherRowsQueryOptions } from "@/hooks/queries/useMarchers";
import { hidesVenuePodium } from "@/view3d/core/pit/pitModels";
import { useView3dSyncStore } from "@/view3d/sync/view3dSyncStore";
import { maxPixelRatio } from "./renderPrefs";
import { FigureBakeApiInstaller } from "./figureBake/FigureBakeApi";

/** Default vertical field of view, as in the reference demo. */
export const DEFAULT_FOV_DEG = 45;
/** Must exceed the sky dome's radius (`SKY_RADIUS`, 1524 m). */
export const CAMERA_FAR = 3000;
/** The near plane at a normal distance; the rig pulls it in for close-ups. */
export const CAMERA_NEAR = DEFAULT_NEAR;
/**
 * Passed to `kit.onFrame` as `dt` once after a kit or lighting change when
 * the viewer prefers reduced motion, so animated parts (the pro roof) snap.
 */
export const SNAP_DT = 1e4;

/** The tone curve a venue's lighting asks for; ACES unless it says otherwise. */
const TONE_MAPPING: Record<
    NonNullable<LightingValues["toneMapping"]>,
    ToneMapping
> = {
    aces: ACESFilmicToneMapping,
    agx: AgXToneMapping,
    neutral: NeutralToneMapping,
};

function prefersReducedMotion(): boolean {
    return (
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
}

/** Puts the camera at a seat, looking at its target. No animation. */
export function placeCamera(camera: Camera, seat: CameraSeat): void {
    camera.position.set(...seat.position);
    camera.lookAt(...seat.target);
    if (camera instanceof PerspectiveCamera) {
        camera.fov = seat.fovDeg ?? DEFAULT_FOV_DEG;
        camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
}

/**
 * Keeps one object identity for values whose `key` is unchanged, so effects
 * keyed on it don't rerun when a refetch returns an equal value.
 */
function useStable<T>(value: T, key: string): T {
    const ref = useRef<{ key: string; value: T } | null>(null);
    if (!ref.current || ref.current.key !== key) ref.current = { key, value };
    return ref.current.value;
}

/** The 3D View canvas, filling its parent. */
export default function Scene() {
    const venue = useVenueSettings();
    const showCameras = useShowCameras();
    const field = useQuery(fieldPropertiesQueryOptions());
    const fieldImage = useFieldImage();
    const kitId = useView3dSceneStore((s) => s.kitId);
    const lighting = useView3dSceneStore((s) => s.lighting);
    const tier = useView3dSceneStore((s) => s.tier);
    const buildQuality = useView3dSceneStore((s) => s.buildQuality);
    const renderScale = useView3dSceneStore((s) => s.renderScale);
    const onBattery = useView3dSceneStore((s) => s.onBattery);
    const resolution = useView3dSceneStore((s) => s.resolution);
    // Live: a new ratio resizes the canvas and rebuilds nothing.
    const dpr = pixelRatioFor({
        devicePixelRatio:
            typeof window === "undefined" ? 1 : window.devicePixelRatio,
        tier,
        renderScale,
        resolutionCap: maxPixelRatio(resolution),
        onBattery,
    });

    // Cameras load first too, so a venue opens on the show's first camera.
    const ready =
        venue.data && showCameras.data && field.data && fieldImage.loaded;
    return (
        <div
            className="absolute inset-0"
            data-testid="view3d-scene"
            data-kit={kitId ?? ""}
            data-lighting={lighting ?? ""}
            data-quality={tier}
            data-tier={tier}
            data-build={buildQuality}
            data-render-scale={renderScale}
        >
            <Canvas
                shadows
                // Draw only when something changes (`DrawWhenNeeded`).
                frameloop="demand"
                // The tier caps the pixel ratio (Low 1x, Medium 1.5x, High
                // 2x), as do battery power and the Resolution setting
                // (`renderPrefs.ts`); Automatic scales it (`qualityTiers.ts`).
                dpr={dpr}
                camera={{
                    fov: DEFAULT_FOV_DEG,
                    near: CAMERA_NEAR,
                    far: CAMERA_FAR,
                    position: [0, 60, 90],
                }}
                onCreated={({ gl }) => {
                    gl.toneMapping = ACESFilmicToneMapping;
                    gl.outputColorSpace = SRGBColorSpace;
                }}
            >
                {ready && (
                    <SceneContents
                        settings={venue.data!}
                        savedCameras={showCameras.data!.venues}
                        fieldProperties={field.data!}
                        image={fieldImage.image}
                    />
                )}
                {ready && <CameraRig />}
                {ready && <CameraPosePublisher />}
                {ready && <FigureBakeApiInstaller />}
                <DrawWhenNeeded />
            </Canvas>
        </div>
    );
}

interface SceneContentsProps {
    settings: VenueSettings;
    savedCameras: ShowVenueCameras;
    fieldProperties: FieldProperties;
    image: ImageBitmap | null;
}

/** How long the scene must add no shaders before the warm-up runs (ms). */
const WARM_AFTER_MS = 1000;

/** The post pass without bloom: depth of field alone. */
const NO_BLOOM: BloomSettings = Object.freeze({
    strength: 0,
    radius: 0,
    threshold: 1,
    knee: 0,
    ghost: 0,
    ghostThreshold: 8,
    ghostTint: 0,
}) as BloomSettings;

// eslint-disable-next-line max-lines-per-function
function SceneContents({
    settings,
    savedCameras,
    fieldProperties: fieldPropertiesIn,
    image,
}: SceneContentsProps) {
    const gl = useThree((s) => s.gl);
    const scene = useThree((s) => s.scene);
    const camera = useThree((s) => s.camera);
    // Effects below rebuild parts of the scene outside React's props: draw
    // the result after any render.
    useEffect(() => requestDraw(1000));
    const buildQuality = useView3dSceneStore((s) => s.buildQuality);
    const tier = useView3dSceneStore((s) => s.tier);
    const kit = useView3dSceneStore((s) => s.kit);
    const [env, setEnv] = useState<Environment | null>(null);
    // The `view3dAo` switch for idle ambient occlusion (`idleAo.ts`).
    const [aoSwitch] = useState(loadIdleAoSwitch);
    const snapRef = useRef(false);
    const litKitRef = useRef<KitResult | null>(null);

    const fieldProperties = useStable(
        fieldPropertiesIn,
        JSON.stringify(fieldPropertiesIn),
    );
    const paramsKey = JSON.stringify(settings.params);
    const params = useStable<VenueParams>(settings.params, paramsKey);
    // A fixed-floor venue the field has outgrown shows the indoor arena.
    const kitId = useMemo(
        () => shownKit(settings.kit, fieldProperties),
        [settings.kit, fieldProperties],
    );
    const fieldStyle = useMemo(
        () => kitFieldStyle(kitId, fieldProperties),
        [kitId, fieldProperties],
    );
    // The show's field, or the stadium's own lines when the show asks.
    const fieldLines = settings.fieldLines;
    const surfaceField = useMemo(
        () => kitFieldProperties(kitId, fieldProperties, fieldLines),
        [kitId, fieldProperties, fieldLines],
    );
    const footprintKey = useMemo(
        () => JSON.stringify(venueFootprint(fieldProperties, fieldStyle)),
        [fieldProperties, fieldStyle],
    );
    const { homeColor, awayColor } = params;

    // The shadow map is available wherever the build casts; whether any
    // light uses it follows the tier, live (below). A low build casts
    // nothing.
    useEffect(() => {
        gl.shadowMap.enabled = buildQuality === "high";
        gl.shadowMap.type = PCFShadowMap;
        gl.shadowMap.needsUpdate = true;
    }, [gl, buildQuality]);

    // Environment: sky, hemisphere light, sun and fog.
    useEffect(() => {
        const environment = createEnvironment({ quality: buildQuality });
        scene.add(environment.root);
        scene.fog = environment.fog;
        setEnv(environment);
        return () => {
            scene.remove(environment.root);
            if (scene.fog === environment.fog) scene.fog = null;
            environment.dispose();
            setEnv(null);
        };
    }, [scene, buildQuality]);

    // The sun's shadow map covers the field and the stands, about 6 cm a
    // texel where the old map was 12 (fidelity.md §6).
    useEffect(() => {
        if (!env || !kit) return;
        kit.root.updateMatrixWorld(true);
        const p = new Vector3();
        const seats = kit.seatRows.flatMap((row) =>
            row.points.map(
                (pt) =>
                    kit.root
                        .localToWorld(p.set(...pt))
                        .toArray() as Vector3Tuple,
            ),
        );
        env.setShadowRegion(
            includePoints(
                shadowRegionForField(
                    JSON.parse(footprintKey) as FieldFootprint,
                ),
                seats,
            ),
        );
    }, [env, kit, footprintKey]);

    // The show's camera lists. Set before the kit, so a new kit opens on
    // the show's first camera.
    useEffect(() => {
        useView3dSceneStore.getState()._setSavedCameras(savedCameras);
    }, [savedCameras]);

    // The venue's own podium, which stands in front of the field, hides when
    // the show has a podium item there (instruments.md §6). Equipment is
    // locked, so its home is where it stands.
    const { data: items } = useQuery(allItemsQueryOptions());
    const { data: rows } = useQuery(allMarcherRowsQueryOptions());
    const hiddenItemIds = useView3dSyncStore((s) => s.hiddenItemIds);
    const venuePodium = useMemo(() => {
        const homes = new Map((rows ?? []).map((m) => [m.id, m]));
        const footprint = fieldFootprint(fieldProperties);
        return !hidesVenuePodium(
            (items ?? []).map((item) => {
                const home = homes.get(item.marcher_id);
                return {
                    id: item.id,
                    model: item.model,
                    z: home
                        ? pixelsToWorld(fieldProperties, {
                              x: home.home_x,
                              y: home.home_y,
                          }).z
                        : null,
                };
            }),
            hiddenItemIds,
            (footprint.minZ + footprint.maxZ) / 2,
        );
    }, [items, rows, hiddenItemIds, fieldProperties]);

    // Kit: rebuilt only for a new kit id, footprint, params, quality or podium.
    useEffect(() => {
        const footprint = JSON.parse(footprintKey) as FieldFootprint;
        const built = KIT_BUILDERS[kitId]({
            footprint,
            params,
            quality: buildQuality,
            venuePodium,
            fieldStyle,
        });
        scene.add(built.root);
        useView3dSceneStore.getState()._setKit(kitId, built);
        return () => {
            scene.remove(built.root);
            const store = useView3dSceneStore.getState();
            if (store.kit === built) store._setKit(null, null);
            built.dispose();
        };
    }, [
        scene,
        kitId,
        footprintKey,
        params,
        buildQuality,
        venuePodium,
        fieldStyle,
    ]);

    // Field surface.
    useEffect(() => {
        const surface = buildFieldSurface({
            fieldProperties: surfaceField,
            theme: fieldProperties.theme,
            style: fieldStyle,
            centerArt: KIT_FIELD_ART[kitId],
            turf: KIT_FIELD_TURF[kitId],
            params,
            image,
            maxTextureSize: gl.capabilities.maxTextureSize,
            anisotropy: gl.capabilities.getMaxAnisotropy(),
        });
        placeKitField(
            surface.mesh,
            surfaceField,
            fieldProperties,
            JSON.parse(footprintKey) as FieldFootprint,
        );
        scene.add(surface.mesh);
        // The kit's lamps paint their pools of light on the field at night.
        const stopPools = syncLightPools(surface);
        return () => {
            stopPools();
            scene.remove(surface.mesh);
            surface.dispose();
        };
    }, [
        scene,
        gl,
        fieldProperties,
        surfaceField,
        footprintKey,
        fieldStyle,
        kitId,
        params,
        image,
    ]);

    // Crowd: one instanced mesh from the kit's seat rows.
    useEffect(() => {
        if (!kit || !settings.crowd || kit.seatRows.length === 0) return;
        const crowd = buildCrowd(kit.seatRows, {
            density: kit.crowdDensity ?? DEFAULT_CROWD_DENSITY,
            palette: defaultCrowdPalette({ homeColor, awayColor }),
            quality: buildQuality,
            ...kit.crowd,
        });
        // Seat rows are in kit-root space, so the crowd lives under the root.
        kit.root.add(crowd.object);
        clearAroundCamera(crowd, kit, camera);
        useView3dSceneStore.getState()._setCrowd(crowd);
        return () => {
            kit.root.remove(crowd.object);
            const store = useView3dSceneStore.getState();
            if (store.crowd === crowd) store._setCrowd(null);
            crowd.dispose();
        };
    }, [camera, kit, settings.crowd, homeColor, awayColor, buildQuality]);

    // Shadows, live: the sun and the kit's own shadowed lights cast while
    // the tier has shadows, the sun's map capped at the tier's size
    // (`qualityTiers.ts`). The blobs under the performers keep their sun
    // streak wherever the sun doesn't cast. Before the lighting below, so a
    // new environment or kit is lit with the tier's shadows.
    const shadows = drawsShadows(tier, buildQuality);
    const shadowMapMax = TIER_SETTINGS[tier].shadowMapMax;
    const litValuesRef = useRef<LightingValues | null>(null);
    useEffect(() => {
        if (!env || !kit) return;
        env.setShadows({ on: shadows, maxMapSize: shadowMapMax });
        setKitShadows(kit.root, shadows);
        gl.shadowMap.needsUpdate = true;
        if (litValuesRef.current)
            useView3dSceneStore
                .getState()
                ._setBlobLight(
                    blobLightOf(
                        litValuesRef.current,
                        collectBlobLamps(kit.root),
                        env.sun.castShadow,
                    ),
                );
        requestDraw(1000);
    }, [gl, env, kit, shadows, shadowMapMax]);

    // Lighting: drives the environment and the kit's own lights.
    useEffect(() => {
        if (!env || !kit) return;
        const preset = kit.lightingPresets.includes(settings.lighting)
            ? settings.lighting
            : kit.defaultLighting;
        env.setSurroundings(kit.surroundings !== false);
        env.setLandRoads(kit.landRoads ?? []);
        const values = env.setLighting(preset, kit.focus, kit.lightingVenue);
        litValuesRef.current = values;
        gl.toneMappingExposure = env.exposure;
        gl.toneMapping = TONE_MAPPING[values.toneMapping ?? "aces"];
        kit.setLighting(preset);
        // A new kit shows its lighting state at once (the pro roof doesn't
        // slide on load). Later changes animate unless the viewer prefers
        // reduced motion.
        if (kit !== litKitRef.current || prefersReducedMotion())
            snapRef.current = true;
        litKitRef.current = kit;
        const store = useView3dSceneStore.getState();
        store._setLighting(preset);
        // the performers' blob shadows fall from the sun or the lit lamps;
        // where the sun's shadow map is on, the marchers cast real sun
        // shadows and the blobs keep only their round contact patch
        store._setBlobLight(
            blobLightOf(values, collectBlobLamps(kit.root), env.sun.castShadow),
        );
    }, [gl, env, kit, settings.lighting]);

    // Shaders for the kit's other lighting presets, compiled in the
    // background once the scene stops adding shaders (`warmLighting.ts`).
    // New materials, such as rebuilt marchers, start the wait again. Only
    // where the GPU compiles in parallel: elsewhere the compile would block
    // the window, so it waits for the switch the viewer asked for.
    const envRef = useRef(env);
    envRef.current = env;
    const warmRef = useRef({ programs: -1, timer: 0 });
    useFrame(() => {
        if (!gl.extensions.has("KHR_parallel_shader_compile")) return;
        const warm = warmRef.current;
        const programs = gl.info.programs?.length ?? 0;
        if (programs === warm.programs) return;
        warm.programs = programs;
        window.clearTimeout(warm.timer);
        warm.timer = window.setTimeout(() => {
            const { kit, lighting } = useView3dSceneStore.getState();
            const environment = envRef.current;
            if (!kit || !environment || !lighting) return;
            // With the post pass on, the scene draws into its target, and a
            // material compiles differently for a target than for the canvas:
            // each preset compiles bound as it will draw (night has bloom).
            const drawingTo = gl.getRenderTarget();
            const stand = { target: null as WebGLRenderTarget | null };
            const post = supportsPostPipeline(gl);
            const focusing = useCameraStore.getState().focus !== null;
            const { tier, buildQuality } = useView3dSceneStore.getState();
            const bindTarget = (toTarget: boolean) => {
                if (!toTarget) return gl.setRenderTarget(null);
                // Any target compiles the same: a 1 px one, so the post
                // pass's own isn't bound (and allocated, 95 MB at 1x) when
                // it doesn't draw into it, as for idle occlusion by day.
                stand.target ??= new WebGLRenderTarget(1, 1);
                gl.setRenderTarget(stand.target);
            };
            const presetBlooms = (preset: typeof lighting, t: typeof tier) =>
                TIER_SETTINGS[t].bloom &&
                !!lightingValues(preset, kit.lightingVenue).bloom;
            // Occlusion without bloom draws into a target as into the
            // canvas, with the canvas's programs (`core/post/pipeline.ts`).
            const toTargetFor = (preset: typeof lighting, t: typeof tier) =>
                post && (focusing || presetBlooms(preset, t));
            void warmLightingPresets(gl, scene, camera, {
                env: environment,
                kit,
                current: lighting,
                bindTargetFor(preset) {
                    bindTarget(toTargetFor(preset, tier));
                },
            });
            // The other tiers' shaders for this preset (shadows on or off,
            // drawn to the canvas or the post pass), so a tier change, by
            // hand or by Automatic, compiles nothing (`qualityTiers.ts`).
            const setShadows = (on: boolean) => {
                environment.setShadows({
                    on,
                    maxMapSize: TIER_SETTINGS[tier].shadowMapMax,
                });
                setKitShadows(kit.root, on);
            };
            void warmVariants(
                gl,
                scene,
                camera,
                TIERS_TO_WARM.filter((t) => t !== tier).map((t) => () => {
                    setShadows(drawsShadows(t, buildQuality));
                    bindTarget(toTargetFor(lighting, t));
                }),
                () => setShadows(drawsShadows(tier, buildQuality)),
            );
            gl.setRenderTarget(drawingTo);
            stand.target?.dispose();
            // Lighting another preset can refit the sun's shadow and drop
            // its map (`rig.ts`); three only makes a new one when it draws
            // shadows, and a shadowed light without a map breaks every lit
            // draw (an empty texture where a depth one belongs). The shadow
            // map is otherwise drawn only after a change (`DrawWhenNeeded`),
            // and this runs whenever new shaders appear: draw it next frame.
            gl.shadowMap.needsUpdate = true;
            // What it just compiled doesn't start another wait.
            warm.programs = gl.info.programs?.length ?? 0;
        }, WARM_AFTER_MS);
    });
    useEffect(() => () => window.clearTimeout(warmRef.current.timer), []);

    // Environment map: what brass and glossy surfaces reflect, in the
    // preset's sky (instruments.md §4). Rebuilt for a new preset.
    const appliedLighting = useView3dSceneStore((s) => s.lighting);
    const lightingVenue = kit?.lightingVenue;
    useEffect(() => {
        if (!appliedLighting || !gl.capabilities.isWebGL2) return;
        const map = createEnvironmentMap(gl, appliedLighting, lightingVenue);
        scene.environment = map.texture;
        scene.environmentIntensity = 0.6;
        return () => {
            if (scene.environment === map.texture) scene.environment = null;
            map.dispose();
        };
    }, [gl, scene, appliedLighting, lightingVenue]);

    // Bloom and lens ghosts, for a venue whose lighting asks for them and
    // only on a tier with bloom (High, `PostFx.tsx`), and depth of field
    // while the view focuses, at any quality: the viewer asked for it.
    // Everything else draws straight to the canvas as before.
    const tierBlooms = TIER_SETTINGS[tier].bloom;
    const bloom = useMemo(
        () =>
            tierBlooms && appliedLighting && supportsPostPipeline(gl)
                ? lightingValues(appliedLighting, lightingVenue).bloom
                : undefined,
        [gl, tierBlooms, appliedLighting, lightingVenue],
    );
    // Without bloom the lamps' glare draws its own halo, live.
    const blooming = !!bloom;
    useEffect(() => {
        if (!kit) return;
        setGlareBloom(kit.root, blooming);
        requestDraw(300);
    }, [kit, blooming]);
    const focusing = useCameraStore((s) => s.focus !== null);
    // Ambient occlusion once the view holds still, on High (`idleAo.ts`).
    const onBattery = useView3dSceneStore((s) => s.onBattery);
    const ambientOcclusion = idleAoAllowed({
        tier,
        supported: supportsPostPipeline(gl) && supportsAmbientOcclusion(gl),
        switchedOn: aoSwitch,
        focusing,
        onBattery,
    });
    const post =
        bloom ??
        ((focusing || ambientOcclusion) && supportsPostPipeline(gl)
            ? NO_BLOOM
            : undefined);

    // Clear the store when the scene goes away.
    useEffect(
        () => () => useView3dSceneStore.getState()._setLighting(null),
        [],
    );

    // Automatic quality (fidelity.md §4): steps along the ladder of tiers and
    // render scales while frames are slow or fast, and saves the rung it
    // settles on. Only in `auto`, never on battery (the frame cap holds the
    // rate down on purpose) and only for frames that follow straight on
    // from the last (`followsChained`): a paused, still view samples
    // nothing. Choosing a mode, a new rung or the cap lifting measures
    // afresh. A step is live: it never rebuilds the scene.
    const ladderRef = useRef<LadderState | null>(null);
    const qualityMode = useView3dSceneStore((s) => s.qualityMode);
    const softwareGl = useView3dSceneStore((s) => s.softwareGl);
    const capped = useView3dSceneStore((s) => frameCapped(s.onBattery));
    useEffect(() => {
        const { rung } = useView3dSceneStore.getState();
        // Not when WebGL draws in software: a step only resizes the canvas,
        // and there a resize stalls playback for about half a second, so
        // Automatic stays on the rung it starts on (Low).
        ladderRef.current =
            qualityMode === "auto" && rung !== null && !softwareGl
                ? createLadderState(rung)
                : null;
    }, [qualityMode, softwareGl, capped]);
    useFrame(({ clock }, dt) => {
        const ladder = ladderRef.current;
        if (!ladder) return;
        const store = useView3dSceneStore.getState();
        if (store.qualityMode !== "auto" || store.rung === null) return;
        if (frameCapped(store.onBattery)) return;
        if (!followsChained(clock.elapsedTime)) return;
        const event = stepLadder(ladder, dt, {
            // Heavy imported models first (#1091): their Light copies, then
            // measure again.
            beforeStepDown: () => {
                if (fallbackStep(store) !== "lightenHeavyModels") return false;
                // eslint-disable-next-line no-console -- like the ladder's own line
                console.info(LIGHTEN_LOG_MESSAGE);
                store._lightenHeavyModels();
                return true;
            },
        });
        if (!event) return;
        if (event.kind === "learn") {
            saveLearnedRung(event.rung);
            return;
        }
        // eslint-disable-next-line no-console -- design.md §9 asks for a log line
        console.info(ladderLogMessage(event));
        store._setRung(event.to);
    });

    // `?view3dGpuLoad=<n>`: an artificial GPU cost, to watch the ladder.
    const [debugGpuLoad] = useState(() => {
        const n = gpuLoadFromUrl(window.location.search);
        if (n > 0) window.__view3dGpuLoad ??= n;
        return n > 0;
    });

    const cameraTuple = useRef<Vector3Tuple>([0, 0, 0]);
    useFrame((state, dt) => {
        const { kit: current, crowd } = useView3dSceneStore.getState();
        // The crowd's full figures follow the camera (kit-root frame).
        if (current && crowd) {
            current.root.worldToLocal(scratch.copy(state.camera.position));
            crowd.follow([scratch.x, scratch.y, scratch.z]);
        }
        if (!current?.onFrame) return;
        const p = state.camera.position;
        const tuple = cameraTuple.current;
        tuple[0] = p.x;
        tuple[1] = p.y;
        tuple[2] = p.z;
        current.onFrame({
            cameraPosition: tuple,
            dt: snapRef.current ? SNAP_DT : dt,
        });
        snapRef.current = false;
    });

    return (
        <>
            {post && (
                <PostFx settings={post} ambientOcclusion={ambientOcclusion} />
            )}
            {debugGpuLoad && <DebugGpuLoad />}
            <Performers fieldProperties={fieldProperties} />
            <PropBlocks fieldProperties={fieldProperties} />
            <PitModels fieldProperties={fieldProperties} />
        </>
    );
}

const scratch = new Vector3();

/** Every tier, for the background compile of the others' shaders. */
const TIERS_TO_WARM = ["low", "medium", "high"] as const;

/** Hides the people nearest the camera, in the crowd's (kit-root) frame. */
function clearAroundCamera(
    crowd: { clearAround(point: Vector3Tuple, radius: number): number },
    kit: KitResult,
    camera: Camera,
): void {
    kit.root.updateMatrixWorld();
    kit.root.worldToLocal(scratch.copy(camera.position));
    crowd.clearAround([scratch.x, scratch.y, scratch.z], CROWD_CLEAR_RADIUS);
}
