/**
 * Fills in a frame's extra effects (`core/post/extraEffects.ts`) for the
 * post pass, and keeps the motes (`core/environment/airMotes.ts`) in the
 * scene while the effects are on. `PostFx.tsx` calls `step` once a frame.
 *
 * The lamps are the kit's own lit spot lights, read every frame, so the haze
 * follows a lighting change, a dimmer or a sliding roof with nothing to
 * keep in step. With the effects off this builds and holds nothing.
 *
 * Nothing here asks for a frame: the haze is still and the motes move only
 * in frames drawn for another reason (playback, a moving camera), so a paused
 * show with a still camera draws nothing, as before (`drawPolicy.ts`).
 */
import { useEffect, useMemo, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { Vector3, type Object3D, type SpotLight } from "three";
import {
    buildAirMotes,
    lightingValues,
    type AirMotes,
} from "@/view3d/core/environment";
import {
    EXTRA_LOOK,
    beamLightsOf,
    type BeamSource,
    type ExtraEffectsFrame,
} from "@/view3d/core/post";
import type { FieldLamp } from "@/view3d/core/types";
import { requestDraw } from "./drawWake";
import { extraEffectsTime } from "./extraEffectsPreference";
import { useView3dSceneStore } from "./sceneStore";

const position = new Vector3();
const target = new Vector3();

/** The spot lights under `root`, lit or not. */
export function spotLightsOf(root: Object3D): SpotLight[] {
    const spots: SpotLight[] = [];
    root.traverse((o) => {
        if ((o as SpotLight).isSpotLight) spots.push(o as SpotLight);
    });
    return spots;
}

/** What the haze needs of each spot that is lit now, in world space. */
export function beamSourcesOf(spots: readonly SpotLight[]): BeamSource[] {
    const sources: BeamSource[] = [];
    for (const spot of spots) {
        if (!spot.visible || !(spot.intensity > 0)) continue;
        spot.getWorldPosition(position);
        spot.target.getWorldPosition(target);
        sources.push({
            position: [position.x, position.y, position.z],
            target: [target.x, target.y, target.z],
            angle: spot.angle,
            intensity: spot.intensity,
            color: [spot.color.r, spot.color.g, spot.color.b],
        });
    }
    return sources;
}

/**
 * The beams of a kit that names its own haze lamps (`KitResult.hazeLamps`):
 * each glows at its power, in the color of the brightest lit spot, while any
 * spot is lit.
 */
export function hazeLampSources(
    lamps: readonly FieldLamp[],
    lit: readonly BeamSource[],
): BeamSource[] {
    const key = lit.reduce<BeamSource | null>(
        (best, s) => (!best || s.intensity > best.intensity ? s : best),
        null,
    );
    if (!key) return [];
    return lamps.map((lamp) => ({
        position: [...lamp.position],
        target: [...lamp.target],
        angle: EXTRA_LOOK.hazeLampAngle,
        intensity: lamp.power,
        color: [...key.color],
    }));
}

export interface ExtraEffectsStep {
    /** This frame's effects, or null while they are off. `frameClockS` is the frame clock. */
    step(frameClockS: number): ExtraEffectsFrame | null;
}

export function useExtraEffects(active: boolean): ExtraEffectsStep {
    const scene = useThree((s) => s.scene);
    const kit = useView3dSceneStore((s) => s.kit);
    const spots = useMemo(
        () => (active && kit ? spotLightsOf(kit.root) : []),
        [active, kit],
    );
    const motes = useRef<AirMotes | null>(null);
    useEffect(() => {
        if (!active) return;
        const built = buildAirMotes();
        motes.current = built;
        scene.add(built.object);
        requestDraw(500);
        return () => {
            motes.current = null;
            scene.remove(built.object);
            built.dispose();
            requestDraw(500);
        };
    }, [active, scene]);

    return useMemo<ExtraEffectsStep>(() => {
        const frame: ExtraEffectsFrame = {
            beams: [],
            beamStrength: EXTRA_LOOK.beamStrength,
            ao: EXTRA_LOOK.ao,
            vignette: EXTRA_LOOK.vignette,
        };
        return {
            step(frameClockS) {
                if (!active) return null;
                const { lighting, kit: current } =
                    useView3dSceneStore.getState();
                const lit = beamSourcesOf(spots);
                frame.beams = beamLightsOf(
                    current?.hazeLamps
                        ? hazeLampSources(current.hazeLamps, lit)
                        : lit,
                );
                frame.beamStrength =
                    EXTRA_LOOK.beamStrength *
                    (current?.hazeLamps ? EXTRA_LOOK.hazeLampGain : 1);
                frame.ao = EXTRA_LOOK.ao;
                frame.vignette = EXTRA_LOOK.vignette;
                const values =
                    lighting && current
                        ? lightingValues(lighting, current.lightingVenue)
                        : null;
                // Insects where the lamps stand under an open sky.
                const outdoors =
                    !!values && values.skyVisible && values.kit.roofOpen;
                motes.current?.update(
                    frame.beams,
                    extraEffectsTime(frameClockS),
                    outdoors,
                );
                return frame;
            },
        };
    }, [active, spots]);
}
