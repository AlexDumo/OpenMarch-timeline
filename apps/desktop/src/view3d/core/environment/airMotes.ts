// cspell:ignore tonemapping
import {
    AdditiveBlending,
    BufferGeometry,
    Float32BufferAttribute,
    Points,
    ShaderMaterial,
    Vector2,
    Vector3,
    Vector4,
} from "three";
import {
    MAX_BEAM_LIGHTS,
    beamCoreRadius,
    type BeamLight,
} from "../post/extraEffects";
import { createRng } from "./random";

/**
 * What hangs in the air under a venue's lamps, one of the viewer's extra
 * effects (`post/extraEffects.ts`; opt-in, high quality only): one `Points`
 * draw call, placed and lit in its vertex shader, so a frame costs a few
 * thousand vertices and no CPU work.
 *
 * - **Motes**: dust indoors, insects outdoors, drifting through the air near
 *   the camera. They are lit by the same lamps as the haze (`BeamLight`), so
 *   a mote only shows where a beam reaches it, and they wrap around the
 *   camera, so there are always some nearby and none are wasted out of view.
 * - **Swarms**, outdoors only: moths circling each lamp head, the specks a
 *   night game's lights always have around them.
 *
 * A mote is a centimeter or two across, the size that shows on camera. One that covers less than a pixel is drawn a
 * pixel wide and dimmer by the area it lost, so from the press box they fade
 * out instead of turning into noise over the drill (fidelity.md §3).
 *
 * They move with the time they are given, and only when a frame is drawn: a
 * paused show with a still camera draws nothing, and they hold still with it.
 */
export const AIR_MOTES = {
    /** Motes drifting near the camera. */
    drifting: 1600,
    /** Moths around each lamp head. */
    perSwarm: 90,
    /** The motes wrap in a box this wide round the camera, meters. */
    box: 40,
    /** How tall the layer of air they hang in is, meters. */
    height: 14,
    /** Where that layer starts: dust from the floor, insects from over the band's heads. */
    dustFloor: 0.2,
    insectFloor: 2.6,
    /** Brightness of a lit mote against a lit white surface, indoors and out. */
    dustLevel: 1.0,
    insectLevel: 1.4,
    /** A moth is right at the lamp: bright enough to pick up the glow. */
    swarmLevel: 2.4,
    /** How fast the air carries them: dust hangs, insects fly. */
    dustSpeed: 0.35,
    insectSpeed: 1.6,
} as const;

const VERTEX = /* glsl */ `
attribute vec4 aSeed;
uniform float uTime;
uniform float uBox;
uniform float uHeight;
uniform float uFloor;
uniform float uViewportHeight;
uniform float uSpeed;
uniform float uDrift;
uniform float uSwarm;
uniform int uCount;
uniform vec3 uPos[${MAX_BEAM_LIGHTS}];
uniform vec3 uAxis[${MAX_BEAM_LIGHTS}];
uniform vec4 uCone[${MAX_BEAM_LIGHTS}];
uniform vec3 uColor[${MAX_BEAM_LIGHTS}];
varying vec3 vColor;

void main() {
    float phase = aSeed.x * 6.2831853;
    vec3 p;
    vec3 light = vec3(0.0);
    if (aSeed.w < 0.0) {
        // Drifting: carried by slow air, with a wander of its own.
        float t = uTime * (0.5 + aSeed.y) * uSpeed;
        vec3 wander = 0.7 * vec3(
            sin(t * 0.7 + phase),
            sin(t * 0.5 + phase * 1.7),
            cos(t * 0.6 + phase * 2.3));
        vec3 q = position * vec3(uBox, uHeight, uBox) + wander +
            vec3(0.22, 0.03, 0.1) * uTime * uSpeed;
        p.xz = mod(q.xz - cameraPosition.xz + 0.5 * uBox, uBox) -
            0.5 * uBox + cameraPosition.xz;
        p.y = uFloor + mod(q.y, uHeight);
        for (int i = 0; i < ${MAX_BEAM_LIGHTS}; i++) {
            if (i >= uCount) break;
            vec3 d = p - uPos[i];
            float r = length(d);
            float cone = smoothstep(uCone[i].x, uCone[i].y, dot(d / max(r, 1e-3), uAxis[i]));
            // The lamp's own light, which carries to the field, not the
            // haze's, which is gone before it.
            float reach = uCone[i].z;
            light += uColor[i] * cone / (1.0 + 3.0 * r * r / (reach * reach));
        }
        light *= uDrift;
    } else {
        int lamp = int(aSeed.w + 0.5);
        if (lamp < uCount) {
            float t = uTime * (1.1 + 2.2 * aSeed.y);
            vec3 orbit = vec3(
                sin(t + phase) * cos(t * 0.37 + position.x * 6.0),
                0.6 * sin(t * 1.3 + phase * 2.1),
                cos(t * 0.9 + phase) * sin(t * 0.53 + position.y * 6.0));
            float radius = 0.5 + 3.2 * position.z * position.z;
            p = uPos[lamp] + uAxis[lamp] * (1.0 + 2.5 * position.x) + orbit * radius;
            light = uColor[lamp] * uSwarm;
        } else {
            p = vec3(0.0, -1000.0, 0.0);
        }
    }
    vec4 mv = viewMatrix * vec4(p, 1.0);
    float dist = max(-mv.z, 0.01);
    float px = aSeed.z * projectionMatrix[1][1] * uViewportHeight * 0.5 / dist;
    // Under a pixel: drawn a pixel wide, dimmer by the area it lost.
    float coverage = min(1.0, px * px / 1.69);
    float nearFade = smoothstep(0.8, 2.5, dist);
    float twinkle = 0.65 + 0.35 * sin(uTime * (2.0 + 3.0 * aSeed.y) + phase * 5.0);
    vColor = light * coverage * nearFade * twinkle;
    gl_PointSize = clamp(px, 1.3, 7.0);
    gl_Position = projectionMatrix * mv;
    // Too dim to see: not drawn at all.
    if (max(vColor.r, max(vColor.g, vColor.b)) < 0.004)
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
varying vec3 vColor;
void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    gl_FragColor = vec4(vColor * smoothstep(1.0, 0.25, r), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}
`;

export interface AirMotes {
    object: Points<BufferGeometry, ShaderMaterial>;
    /** How many points it draws, for tests and the bench. */
    count: number;
    /**
     * A frame's lamps and time. `outdoors`: insects and swarms; otherwise
     * dust. No lamps hides it.
     */
    update(
        lights: readonly BeamLight[],
        timeS: number,
        outdoors: boolean,
    ): void;
    dispose(): void;
}

/** Each mote's seeds: a place in the unit box, then phase, speed, size (m) and its lamp (-1 drifts). */
export function airMoteSeeds(): { position: number[]; seed: number[] } {
    const rnd = createRng(20261213);
    const position: number[] = [];
    const seed: number[] = [];
    for (let i = 0; i < AIR_MOTES.drifting; i++) {
        position.push(rnd(), rnd(), rnd());
        seed.push(rnd(), rnd(), 0.012 + 0.02 * rnd(), -1);
    }
    for (let lamp = 0; lamp < MAX_BEAM_LIGHTS; lamp++)
        for (let i = 0; i < AIR_MOTES.perSwarm; i++) {
            position.push(rnd(), rnd(), rnd());
            seed.push(rnd(), rnd(), 0.025 + 0.03 * rnd(), lamp);
        }
    return { position, seed };
}

export function buildAirMotes(): AirMotes {
    const { position, seed } = airMoteSeeds();
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
    geometry.setAttribute("aSeed", new Float32BufferAttribute(seed, 4));
    const lights = <T>(make: () => T) =>
        Array.from({ length: MAX_BEAM_LIGHTS }, make);
    const material = new ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uBox: { value: AIR_MOTES.box },
            uHeight: { value: AIR_MOTES.height },
            uFloor: { value: AIR_MOTES.dustFloor },
            uViewportHeight: { value: 1080 },
            uSpeed: { value: 1 },
            uDrift: { value: 0 },
            uSwarm: { value: 0 },
            uCount: { value: 0 },
            uPos: { value: lights(() => new Vector3()) },
            uAxis: { value: lights(() => new Vector3(0, -1, 0)) },
            uCone: { value: lights(() => new Vector4(0, 1, 1, 1)) },
            uColor: { value: lights(() => new Vector3()) },
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        blending: AdditiveBlending,
        transparent: true,
        depthWrite: false,
        fog: false,
    });
    const object = new Points(geometry, material);
    object.name = "view3d.airMotes";
    // Placed in the shader, so the geometry has no bounds.
    object.frustumCulled = false;
    // With the lamps' glare, after the crowd's and the field's transparent bits.
    object.renderOrder = 3;
    object.visible = false;
    const size = new Vector2();
    object.onBeforeRender = (renderer) => {
        const target = renderer.getRenderTarget();
        material.uniforms.uViewportHeight.value = target
            ? target.height
            : renderer.getDrawingBufferSize(size).y;
    };
    return {
        object,
        count: position.length / 3,
        update(beams, timeS, outdoors) {
            const u = material.uniforms;
            const count = Math.min(beams.length, MAX_BEAM_LIGHTS);
            object.visible = count > 0;
            if (count === 0) return;
            for (let i = 0; i < count; i++) {
                const b = beams[i];
                (u.uPos.value[i] as Vector3).set(...b.position);
                (u.uAxis.value[i] as Vector3).set(...b.axis);
                (u.uCone.value[i] as Vector4).set(
                    // Lit wherever the lamp's own light falls, not only in its haze.
                    Math.cos(Math.min(b.lampHalfAngle, 1.5)),
                    Math.cos(Math.min(b.lampHalfAngle, 1.5) * 0.6),
                    b.range,
                    beamCoreRadius(b.range),
                );
                (u.uColor.value[i] as Vector3).set(...b.color);
            }
            u.uCount.value = count;
            u.uTime.value = timeS;
            u.uSpeed.value = outdoors
                ? AIR_MOTES.insectSpeed
                : AIR_MOTES.dustSpeed;
            u.uDrift.value = outdoors
                ? AIR_MOTES.insectLevel
                : AIR_MOTES.dustLevel;
            u.uFloor.value = outdoors
                ? AIR_MOTES.insectFloor
                : AIR_MOTES.dustFloor;
            u.uSwarm.value = outdoors ? AIR_MOTES.swarmLevel : 0;
        },
        dispose() {
            geometry.dispose();
            material.dispose();
        },
    };
}
