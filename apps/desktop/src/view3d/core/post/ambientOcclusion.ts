// cspell:ignore highp fract McGuire Alchemy obscurance Obscurance occluder occluders
/**
 * Ambient occlusion for the post pass (`pipeline.ts`, fork #1267 item 6):
 * soft darkening where surfaces nearly touch, such as a marcher's shoes on
 * the turf, an instrument against a body, the crowd in its rows. It reads
 * the scene's own depth (the pipeline's resolved depth texture), so it sees
 * exactly what was drawn, skinned marchers included.
 *
 * It is made to add up over still frames, not to be cheap every frame: each
 * call takes a few samples at half resolution, turned by a different amount
 * every frame (`aoJitter`), and averages them into what the frames before
 * it found. A dozen frames converge to a smooth result; after that the
 * window stops asking for frames and the pass costs nothing
 * (`window/idleAo.ts`).
 *
 * The estimator is McGuire's "Alchemy" obscurance on a screen-space spiral
 * (as in Scalable Ambient Obscurance), with normals rebuilt from depth.
 * Kept modest on purpose (docs/3d/fidelity.md §3): a short radius, so it
 * grounds things instead of shading whole forms, and a lower weight on the
 * ground, which blob shadows and baked occlusion already darken.
 */
import {
    BufferGeometry,
    Float32BufferAttribute,
    HalfFloatType,
    Matrix4,
    Mesh,
    NearestFilter,
    OrthographicCamera,
    PerspectiveCamera,
    RawShaderMaterial,
    RGFormat,
    Vector2,
    Vector3,
    WebGLRenderTarget,
    type Camera,
    type Texture,
    type WebGLRenderer,
} from "three";

/** How the occlusion looks. Every field can change between frames. */
export interface AoSettings {
    /** World meters a surface reaches to occlude another. */
    radiusM: number;
    /** How dark full occlusion gets, 0..1+. */
    intensity: number;
    /** Weight on level ground near the field's height (0..1). */
    groundWeight: number;
    /** World height of the field surface, meters. */
    groundY: number;
}

export const DEFAULT_AO_SETTINGS: Readonly<AoSettings> = Object.freeze({
    radiusM: 0.5,
    intensity: 5.0,
    groundWeight: 0.55,
    groundY: 0.02,
});

/** Samples one frame takes per pixel. */
export const AO_SAMPLES_PER_FRAME = 8;
/** Turns of the sample spiral (prime against the sample count). */
const SPIRAL_TURNS = 5;
/** The widest sample spiral, in half-resolution pixels. */
const MAX_RADIUS_PX = 40;

/** The golden ratio's fraction: the most even 1D sequence. */
const GOLDEN = 0.6180339887498949;
/** R2's second coordinate (the plastic number's square's inverse). */
const R2_A2 = 0.5698402909980532;

/**
 * Frame `k`'s turn of the sample spiral (radians, 0..2π) and the offset of
 * its samples along it (0..1): additive low-discrepancy sequences, so any
 * run of frames from 0 spreads its samples evenly over angle and radius and
 * the average converges without visible banding.
 */
export function aoJitter(k: number): { angle: number; offset: number } {
    const n = Math.max(0, Math.floor(k));
    const u = (0.5 + GOLDEN * n) % 1;
    const v = (0.5 + R2_A2 * n) % 1;
    return { angle: u * Math.PI * 2, offset: v };
}

/** The occlusion targets' size: half the drawing buffer, rounded up. */
export function aoTargetSize(width: number, height: number): [number, number] {
    return [
        Math.max(1, Math.ceil(width / 2)),
        Math.max(1, Math.ceil(height / 2)),
    ];
}

/** True where the renderer can draw occlusion (two-channel half floats). */
export function supportsAmbientOcclusion(gl: WebGLRenderer): boolean {
    return (
        gl.capabilities.isWebGL2 && gl.extensions.has("EXT_color_buffer_float")
    );
}

const VERTEX = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * One frame's samples, averaged into the previous frames'. r is how open
 * the pixel is (1 = nothing near), g its view distance, for the depth-aware
 * upsample in the composite.
 */
const AO_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tDepth;
uniform sampler2D tPrevious;
uniform vec2 uDepthTexel;
uniform vec2 uSize;
uniform float uNear;
uniform float uFar;
uniform vec2 uTanHalf;
uniform float uProjScale;
uniform float uRadius;
uniform float uIntensity;
uniform float uBlend;
uniform float uAngle;
uniform float uOffset;
uniform vec3 uViewToWorldY;
uniform float uCameraY;
uniform float uGroundY;
uniform float uGroundWeight;
varying vec2 vUv;

const int SAMPLES = ${AO_SAMPLES_PER_FRAME};
const float TURNS = ${SPIRAL_TURNS.toFixed(1)};
const float MAX_PX = ${MAX_RADIUS_PX.toFixed(1)};
const float TAU = 6.28318530718;
const float COS_BIAS = 0.25;
const float NEAR_M = 0.06;

float viewZ(vec2 uv) {
    float z = texture2D(tDepth, uv).x * 2.0 - 1.0;
    return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
}
vec3 viewPos(vec2 uv) {
    float z = viewZ(uv);
    return vec3((uv * 2.0 - 1.0) * uTanHalf * z, -z);
}
// The neighbor nearer in depth on each side, so an edge doesn't bend the normal.
vec3 nearer(vec3 p, vec3 a, vec3 b) {
    return abs(a.z - p.z) < abs(p.z - b.z) ? a - p : p - b;
}

void main() {
    // The full-size depth texel this half-size pixel stands for: its top-left
    // one, chosen by integer pixel, since vUv sits exactly on a texel edge
    // and a nearest read there flips between columns (vertical stripes).
    vec2 uv0 = (floor(gl_FragCoord.xy) * 2.0 + 0.5) * uDepthTexel;
    float raw = texture2D(tDepth, uv0).x;
    vec4 previous = texture2D(tPrevious, vUv);
    if (raw >= 1.0) {
        gl_FragColor = vec4(1.0, uFar, 0.0, 1.0);
        return;
    }
    vec3 p = viewPos(uv0);
    vec3 dx = nearer(p, viewPos(uv0 + vec2(uDepthTexel.x, 0.0)), viewPos(uv0 - vec2(uDepthTexel.x, 0.0)));
    vec3 dy = nearer(p, viewPos(uv0 + vec2(0.0, uDepthTexel.y)), viewPos(uv0 - vec2(0.0, uDepthTexel.y)));
    vec3 n = normalize(cross(dx, dy));

    float pixels = min(MAX_PX, uProjScale * uRadius / -p.z);
    float open = 1.0;
    if (pixels >= 1.0) {
        // A different turn per pixel (interleaved gradient noise) and per frame.
        float spin = TAU * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) + uAngle;
        float sum = 0.0;
        for (int i = 0; i < SAMPLES; i++) {
            float alpha = (float(i) + uOffset) / float(SAMPLES);
            float angle = alpha * TURNS * TAU + spin;
            vec2 uv = uv0 + vec2(cos(angle), sin(angle)) * alpha * pixels / uSize;
            uv = (floor(uv / uDepthTexel) + 0.5) * uDepthTexel;
            vec3 v = viewPos(uv) - p;
            float d = length(v);
            // How far the occluder rises over this pixel's tangent plane,
            // past a small angle (depth steps, gentle folds).
            float rise = dot(v, n) / max(d, 1e-4) - COS_BIAS;
            // Fades out toward the radius, and for occluders nearer than
            // NEAR_M, so a silk's pleats or a sleeve's crease stay clean.
            float reach = max(0.0, 1.0 - d / uRadius);
            float near = smoothstep(NEAR_M, 2.0 * NEAR_M, d);
            sum += max(rise, 0.0) * reach * near;
        }
        open = max(0.0, 1.0 - uIntensity * sum / (float(SAMPLES) * (1.0 - COS_BIAS)));
        // Level ground near the field's height: blob shadows and the baked
        // occlusion already darken it, and the drill is read off it.
        float worldY = uCameraY + dot(uViewToWorldY, p);
        float up = dot(uViewToWorldY, n);
        float ground = step(0.9, up) * (1.0 - smoothstep(0.1, 0.3, abs(worldY - uGroundY)));
        open = mix(1.0, open, mix(1.0, uGroundWeight, ground));
    }
    gl_FragColor = vec4(mix(previous.r, open, uBlend), -p.z, 0.0, 1.0);
}
`;

/**
 * The composite's part (`pipeline.ts`): how open a full-size pixel is, from
 * the 3x3 half-size texels around it, weighted by distance (a small blur
 * that takes out what is left of the per-pixel noise) and by how close each
 * one's depth is to this pixel's, so occlusion doesn't bleed across a
 * silhouette.
 */
export const AO_COMPOSITE_PARS = /* glsl */ `
#if defined(AMBIENT_OCCLUSION) || defined(AO_VIEW)
uniform sampler2D tAo;
uniform sampler2D tAoDepth;
uniform vec2 uAoSize;
uniform float uAoStrength;
uniform float uAoNear;
uniform float uAoFar;
float aoOpen(vec2 uv) {
    float z = texture2D(tAoDepth, uv).x * 2.0 - 1.0;
    float zc = 2.0 * uAoNear * uAoFar / (uAoFar + uAoNear - z * (uAoFar - uAoNear));
    vec2 at = uv * uAoSize - 0.5;
    vec2 center = floor(at + 0.5);
    float total = 0.0;
    float weights = 0.0;
    for (int y = -1; y <= 1; y++)
        for (int x = -1; x <= 1; x++) {
            vec2 texel = center + vec2(float(x), float(y));
            vec4 t = texture2D(tAo, (texel + 0.5) / uAoSize);
            vec2 d = texel - at;
            float w = exp(-dot(d, d)) / (1e-3 + abs(t.g - zc) / (0.02 * zc));
            total += t.r * w;
            weights += w;
        }
    float open = weights > 0.0 ? total / weights : 1.0;
    return mix(1.0, open, uAoStrength);
}
#endif
`;

/** One frame's occlusion work: the sample index for the jitter. */
export interface AoFrame {
    /** Frames already averaged (0 starts afresh). */
    sample: number;
    /** Draw a new sample this frame; false reuses what is averaged. */
    accumulate: boolean;
    /** How much of the occlusion shows, 0..1 (it fades in as it settles). */
    strength: number;
}

export interface AoPass {
    settings: AoSettings;
    /** The averaged occlusion so far (r open, g view distance). */
    readonly texture: Texture;
    readonly size: Vector2;
    /** Adds one frame's samples from `depth`; `sample` 0 starts afresh. */
    accumulate(depth: Texture, camera: Camera, sample: number): void;
    setSize(width: number, height: number): void;
    dispose(): void;
}

const viewToWorld = new Matrix4();
const column = new Vector3();

// eslint-disable-next-line max-lines-per-function
export function createAoPass(
    gl: WebGLRenderer,
    settings: AoSettings = { ...DEFAULT_AO_SETTINGS },
): AoPass {
    const target = () => {
        const t = new WebGLRenderTarget(1, 1, {
            type: HalfFloatType,
            format: RGFormat,
            minFilter: NearestFilter,
            magFilter: NearestFilter,
            depthBuffer: false,
            stencilBuffer: false,
        });
        t.texture.name = "view3d.post.ao";
        return t;
    };
    // Ping-pong: each frame reads what the last one averaged.
    const targets = [target(), target()];
    let current = 0;
    const size = new Vector2(1, 1);

    const geometry = new BufferGeometry();
    geometry.setAttribute(
        "position",
        new Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3),
    );
    geometry.setAttribute(
        "uv",
        new Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2),
    );
    const material = new RawShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: AO_FRAGMENT,
        uniforms: {
            tDepth: { value: null },
            tPrevious: { value: null },
            uDepthTexel: { value: new Vector2() },
            uSize: { value: new Vector2() },
            uNear: { value: 0.1 },
            uFar: { value: 1000 },
            uTanHalf: { value: new Vector2(1, 1) },
            uProjScale: { value: 1 },
            uRadius: { value: settings.radiusM },
            uIntensity: { value: settings.intensity },
            uBlend: { value: 1 },
            uAngle: { value: 0 },
            uOffset: { value: 0.5 },
            uViewToWorldY: { value: new Vector3(0, 1, 0) },
            uCameraY: { value: 0 },
            uGroundY: { value: settings.groundY },
            uGroundWeight: { value: settings.groundWeight },
        },
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
    const quad = new Mesh(geometry, material);
    quad.frustumCulled = false;
    const screenCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const pass: AoPass = {
        settings,
        get texture() {
            return targets[current].texture;
        },
        size,
        setSize(width, height) {
            const [w, h] = aoTargetSize(width, height);
            if (w === size.x && h === size.y) return;
            size.set(w, h);
            targets.forEach((t) => t.setSize(w, h));
        },
        accumulate(depth, camera, sample) {
            if (!(camera instanceof PerspectiveCamera)) return;
            const image = depth.image as { width: number; height: number };
            const u = material.uniforms;
            const read = targets[current];
            const write = targets[1 - current];
            const s = pass.settings;
            const tanY = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
            u.tDepth.value = depth;
            u.tPrevious.value = read.texture;
            u.uDepthTexel.value.set(1 / image.width, 1 / image.height);
            u.uSize.value.copy(size);
            u.uNear.value = camera.near;
            u.uFar.value = camera.far;
            u.uTanHalf.value.set(tanY * camera.aspect, tanY);
            // Half-size pixels per meter, one meter from the camera.
            u.uProjScale.value = size.y / (2 * tanY);
            u.uRadius.value = s.radiusM;
            u.uIntensity.value = s.intensity;
            u.uGroundY.value = s.groundY;
            u.uGroundWeight.value = s.groundWeight;
            u.uBlend.value = 1 / (Math.max(0, sample) + 1);
            const { angle, offset } = aoJitter(sample);
            u.uAngle.value = angle;
            u.uOffset.value = offset;
            // World y of a view-space point: the camera's height plus the
            // second row of its rotation.
            viewToWorld.copy(camera.matrixWorld);
            const e = viewToWorld.elements;
            u.uViewToWorldY.value.set(e[1], e[5], e[9]);
            u.uCameraY.value = column.setFromMatrixPosition(viewToWorld).y;
            gl.setRenderTarget(write);
            gl.render(quad, screenCamera);
            current = 1 - current;
        },
        dispose() {
            targets.forEach((t) => t.dispose());
            geometry.dispose();
            material.dispose();
        },
    };
    return pass;
}
