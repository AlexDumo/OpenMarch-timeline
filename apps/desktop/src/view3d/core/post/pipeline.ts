// cspell:ignore tonemapping Jimenez prefilter prefiltered Cineon CINEON OETF Reinhard REINHARD AGX multisampling supersampled highp fract
/**
 * The 3D View's post pass: bloom and lens ghosts for venues whose lighting
 * asks for them (`LightingValues.bloom`), at high quality only, and depth of
 * field for a camera that focuses. Framework-free three.js (ADR 0010 D-1);
 * the window mounts it (`window/PostFx.tsx`).
 *
 * A venue without bloom, seen through a camera that doesn't focus, never
 * builds this, so its frame costs what it always did. With it, a frame is:
 *
 * 1. the scene, drawn in linear light into a half-float target with 4x
 *    multisampling, so a lamp keeps its real brightness instead of clipping
 *    at white;
 *    1b. with focus, the depth of field: each pixel gathers the pixels
 *    around it whose blur circle reaches it (a thin lens's circle of
 *    confusion from the depth buffer), along a golden-angle spiral, in
 *    linear light so bright lamps turn into discs. Nearer blur spreads over
 *    sharp things behind it; farther blur doesn't spread over sharp things
 *    in front;
 * 2. a bright pass at half resolution (a quarter for a 2x buffer, which
 *    also skips the multisampling in 1): what is over the threshold after
 *    exposure, with a soft knee;
 * 3. a mip chain down (13 taps a step) and back up (a 3x3 tent a step),
 *    which is a wide blur for about a third of a full-screen pass in pixels;
 * 4. one composite to the canvas: scene plus bloom plus ghosts, then the
 *    renderer's own tone mapping and color space, then a little dither so
 *    the dark hall doesn't band.
 *
 * With `ao`, step 1 is followed by one frame's ambient occlusion samples
 * from the resolved depth (`ambientOcclusion.ts`), averaged into the frames
 * before; the composite darkens the scene by it in linear light, before the
 * bloom is added.
 *
 * A frame with occlusion but no bloom and no focus takes a shorter way: the
 * scene is drawn to the canvas as without the post pass, and one pass
 * multiplies the occlusion over it. The depth comes from drawing the scene
 * once more into `depthTarget`, on the first still frame only, since
 * nothing moves until the occlusion starts over. So the window can draw a
 * moving view straight to the canvas and a still one through here, and the
 * two match pixel for pixel, edges included, but for the occlusion. The
 * average is the only state kept between frames, and
 * the window decides when it is drawn (`window/idleAo.ts`), so a paused show
 * with a still camera still draws nothing (`drawPolicy.ts`).
 */
import {
    AddEquation,
    AgXToneMapping,
    CustomBlending,
    NoBlending,
    SrcColorFactor,
    UnsignedByteType,
    ZeroFactor,
    ACESFilmicToneMapping,
    BufferGeometry,
    CineonToneMapping,
    Color,
    ColorManagement,
    CustomToneMapping,
    DepthTexture,
    Float32BufferAttribute,
    HalfFloatType,
    LinearFilter,
    LinearToneMapping,
    Mesh,
    NeutralToneMapping,
    NoToneMapping,
    OrthographicCamera,
    PerspectiveCamera,
    RawShaderMaterial,
    ReinhardToneMapping,
    SRGBTransfer,
    Vector2,
    WebGLRenderTarget,
    type Camera,
    type Scene,
    type Texture,
    type ToneMapping,
    type WebGLRenderer,
} from "three";
import { blurScalePx } from "../cameraSettings";
import {
    AO_COMPOSITE_PARS,
    createAoPass,
    type AoFrame,
    type AoPass,
} from "./ambientOcclusion";

/** How a venue's lamps bloom. Every field can change between frames. */
export interface BloomSettings {
    /** How much of the blurred light is added back. 0 turns bloom off. */
    strength: number;
    /**
     * How wide the glow is, 0 to 1: the weight each wider blur gets against
     * the one inside it.
     */
    radius: number;
    /**
     * Brightness, after exposure, where bloom starts. Over 1, so white
     * uniforms and yard lines never glow; only lamps and LED boards do.
     */
    threshold: number;
    /** Width of the soft start below the threshold. */
    knee: number;
    /**
     * Lens ghosts: a faint tinted copy of the hottest lamps, pushed out from
     * the middle of the picture, as a phone camera makes. 0 is none.
     */
    ghost: number;
    /** Brightness, after exposure, a lamp needs before it ghosts. */
    ghostThreshold: number;
    /** sRGB hex. */
    ghostTint: number;
}

/** A frame's depth of field: what the camera focuses on, and its lens. */
export interface FocusFrame {
    /** Meters from the camera to what is sharp. */
    focusM: number;
    focalMm: number;
    fStop: number;
    /** Caps the widest blur, px (lower quality); the pipeline's own cap otherwise. */
    maxRadiusPx?: number;
}

export interface PostPipeline {
    /** Live: change a field and the next frame uses it. */
    settings: BloomSettings;
    /**
     * Where the scene is drawn. Shaders compiled ahead of time must be
     * compiled with this bound, because a material compiles differently for
     * a target than for the canvas.
     */
    readonly sceneTarget: WebGLRenderTarget;
    /**
     * Draws one frame to the canvas, with depth of field when `focus` is
     * given, and ambient occlusion when `ao` is (not with `focus`).
     */
    render(
        scene: Scene,
        camera: Camera,
        focus?: FocusFrame | null,
        ao?: AoFrame | null,
    ): void;
    /** The occlusion pass, once a frame has asked for it. */
    readonly aoPass: AoPass | null;
    /** Debugging: draw only the occlusion, as gray (`?view3dAo=view`). */
    aoView: boolean;
    /**
     * Whether a frame needs the post pass at all: bloom, focus or occlusion.
     * Without, the caller draws straight to the canvas.
     */
    needed(focus: FocusFrame | null, ao: AoFrame | null): boolean;
    dispose(): void;
}

/** True where the renderer can draw into half-float targets. */
export function supportsPostPipeline(gl: WebGLRenderer): boolean {
    return (
        gl.capabilities.isWebGL2 &&
        (gl.extensions.has("EXT_color_buffer_float") ||
            gl.extensions.has("EXT_color_buffer_half_float"))
    );
}

/** The most blur steps; each one doubles the glow's reach. */
const MAX_LEVELS = 5;
/** The smallest blur target's short side, in pixels. */
const MIN_LEVEL_SIZE = 12;
/**
 * A lamp brighter than this (after exposure) blooms no wider. It keeps a
 * camera on the field, looking up into a whole row of beams, from whiting
 * out.
 */
const MAX_BRIGHT = 32;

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
 * The bright pass, at half resolution. rgb is the light over the threshold;
 * alpha is how far over the ghost threshold it is, for the lens ghosts.
 */
const PREFILTER = /* glsl */ `
precision highp float;
uniform sampler2D tSource;
uniform vec2 uTexel;
uniform float uExposure;
uniform float uThreshold;
uniform float uKnee;
uniform float uGhostThreshold;
varying vec2 vUv;

vec3 tap(vec2 offset) {
    return min(texture2D(tSource, vUv + offset * uTexel).rgb * uExposure, vec3(${MAX_BRIGHT.toFixed(1)}));
}

void main() {
    // Four bilinear taps over a 4x4 block: a lamp a pixel wide doesn't
    // flicker as it crosses pixel edges.
    vec3 color = 0.25 * (tap(vec2(-1.0, -1.0)) + tap(vec2(1.0, -1.0)) +
        tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, 1.0)));
    float brightness = max(color.r, max(color.g, color.b));
    float soft = clamp(brightness - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-4);
    float over = max(soft, brightness - uThreshold) / max(brightness, 1e-4);
    // Capped, so a whole cluster of lamps makes no more ghost than one.
    float hot = min(max(brightness - uGhostThreshold, 0.0), 4.0);
    gl_FragColor = vec4(color * over, hot);
}
`;

/** One step down: 13 taps (Jimenez, "Next Generation Post Processing"). */
const DOWN = /* glsl */ `
precision highp float;
uniform sampler2D tSource;
uniform vec2 uTexel;
varying vec2 vUv;

vec4 tap(float x, float y) {
    return texture2D(tSource, vUv + vec2(x, y) * uTexel);
}

void main() {
    vec4 a = tap(-2.0, 2.0), b = tap(0.0, 2.0), c = tap(2.0, 2.0);
    vec4 d = tap(-2.0, 0.0), e = tap(0.0, 0.0), f = tap(2.0, 0.0);
    vec4 g = tap(-2.0, -2.0), h = tap(0.0, -2.0), i = tap(2.0, -2.0);
    vec4 j = tap(-1.0, 1.0), k = tap(1.0, 1.0);
    vec4 l = tap(-1.0, -1.0), m = tap(1.0, -1.0);
    gl_FragColor = e * 0.125 + (a + c + g + i) * 0.03125 +
        (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
}
`;

/** One step up: a 3x3 tent of the wider blur, added to this level's own. */
const UP = /* glsl */ `
precision highp float;
uniform sampler2D tSource;
uniform sampler2D tWider;
uniform vec2 uTexel;
uniform float uSpread;
varying vec2 vUv;

vec4 tap(float x, float y) {
    return texture2D(tWider, vUv + vec2(x, y) * uTexel);
}

void main() {
    vec4 wide = (tap(-1.0, 1.0) + tap(1.0, 1.0) + tap(-1.0, -1.0) + tap(1.0, -1.0)) * 0.0625 +
        (tap(0.0, 1.0) + tap(0.0, -1.0) + tap(-1.0, 0.0) + tap(1.0, 0.0)) * 0.125 +
        tap(0.0, 0.0) * 0.25;
    gl_FragColor = texture2D(tSource, vUv) + wide * uSpread;
}
`;

/** Scene plus bloom plus ghosts, then tone mapping and the color space. */
/** The most gather taps a pixel takes (the spiral stops at the widest blur first). */
const DOF_MAX_TAPS = 192;
/** The widest blur, as a share of the picture's height, and at most this many pixels. */
const DOF_MAX_SHARE = 0.02;
const DOF_MAX_PX = 32;

/** Depth and blur size, shared by the gather and the mix. Sizes are full-size pixels. */
const DOF_COMMON = /* glsl */ `
precision highp float;
uniform sampler2D tDepth;
uniform float uNear;
uniform float uFar;
uniform float uFocus;
uniform float uScale;
uniform float uMaxRadius;
varying vec2 vUv;
float viewZ(vec2 uv) {
    float z = texture2D(tDepth, uv).x * 2.0 - 1.0;
    return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
}
float blur(float z) {
    return min(uMaxRadius, uScale * abs(z - uFocus) / z);
}
`;

/**
 * Depth of field, drawn at half size: gathers along a golden-angle spiral
 * out to the widest blur, samples spaced for the half-size picture. A sample
 * counts where its own blur circle reaches this pixel; one behind a sharper
 * pixel only spreads as far as twice this pixel's blur, so the background
 * doesn't spill over a sharp performer. Alpha is how far nearer, blurred
 * things reach over this pixel (a share of the widest blur), so the mix can
 * soften a sharp background's edge behind them.
 */
const DEPTH_OF_FIELD = /* glsl */ `${DOF_COMMON}
uniform sampler2D tScene;
uniform vec2 uTexel;
const float GOLDEN_ANGLE = 2.39996323;
const float STEP = 3.0;
void main() {
    float z = viewZ(vUv);
    float size = blur(z);
    vec3 color = texture2D(tScene, vUv).rgb;
    float total = 1.0;
    float reach = 0.0;
    float radius = STEP * 0.5;
    float angle = 0.0;
    for (int i = 0; i < ${DOF_MAX_TAPS}; i++) {
        if (radius >= uMaxRadius) break;
        vec2 uv = vUv + vec2(cos(angle), sin(angle)) * uTexel * radius;
        vec3 tap = texture2D(tScene, uv).rgb;
        float sz = viewZ(uv);
        float sampleSize = blur(sz);
        if (sz > z) sampleSize = clamp(sampleSize, 0.0, size * 2.0);
        float m = smoothstep(radius - 1.0, radius + 1.0, sampleSize);
        if (sz < z) reach = max(reach, m * sampleSize);
        color += mix(color / total, tap, m);
        total += 1.0;
        radius += STEP / radius;
        angle += GOLDEN_ANGLE;
    }
    gl_FragColor = vec4(color / total, reach / uMaxRadius);
}
`;

/**
 * The full-size picture with the half-size blur laid over it where it's out
 * of focus: by this pixel's own blur, or how far a nearer blur reaches over
 * it. What's in focus keeps every pixel.
 */
const DEPTH_OF_FIELD_MIX = /* glsl */ `${DOF_COMMON}
uniform sampler2D tScene;
uniform sampler2D tBlur;
void main() {
    vec3 sharp = texture2D(tScene, vUv).rgb;
    vec4 blurred = texture2D(tBlur, vUv);
    float size = max(blur(viewZ(vUv)), blurred.a * uMaxRadius);
    gl_FragColor = vec4(mix(sharp, blurred.rgb, smoothstep(0.5, 1.5, size)), 1.0);
}
`;

const COMPOSITE = /* glsl */ `
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tGhost;
uniform float uStrength;
uniform float uGhost;
uniform vec3 uGhostTint;
uniform float uInverseExposure;
varying vec2 vUv;

#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
${AO_COMPOSITE_PARS}

float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
    vec3 color = texture2D(tScene, vUv).rgb;
#ifdef AMBIENT_OCCLUSION
    color *= aoOpen(vUv);
#endif
#ifdef AO_VIEW
    // Debugging: the occlusion alone, as displayed gray, no tone mapping.
    gl_FragColor = vec4(vec3(aoOpen(vUv)), 1.0);
    return;
#endif
    // The blur is of exposed light; the scene is not exposed yet.
    vec3 glow = texture2D(tBloom, vUv).rgb * uStrength;
#ifdef LENS_GHOSTS
    // A lamp's ghost lands a little farther from the middle than the lamp,
    // and a fainter, larger one farther still.
    vec2 fromCenter = vUv - 0.5;
    float near = texture2D(tGhost, 0.5 + fromCenter / 1.055).a;
    float far = texture2D(tGhost, 0.5 + fromCenter / 1.16).a;
    glow += uGhostTint * uGhost * (near + 0.15 * far);
#endif
    gl_FragColor = vec4(color + glow * uInverseExposure, 1.0);

#ifdef LINEAR_TONE_MAPPING
    gl_FragColor.rgb = LinearToneMapping(gl_FragColor.rgb);
#elif defined(REINHARD_TONE_MAPPING)
    gl_FragColor.rgb = ReinhardToneMapping(gl_FragColor.rgb);
#elif defined(CINEON_TONE_MAPPING)
    gl_FragColor.rgb = CineonToneMapping(gl_FragColor.rgb);
#elif defined(ACES_FILMIC_TONE_MAPPING)
    gl_FragColor.rgb = ACESFilmicToneMapping(gl_FragColor.rgb);
#elif defined(AGX_TONE_MAPPING)
    gl_FragColor.rgb = AgXToneMapping(gl_FragColor.rgb);
#elif defined(NEUTRAL_TONE_MAPPING)
    gl_FragColor.rgb = NeutralToneMapping(gl_FragColor.rgb);
#elif defined(CUSTOM_TONE_MAPPING)
    gl_FragColor.rgb = CustomToneMapping(gl_FragColor.rgb);
#endif

#ifdef SRGB_TRANSFER
    gl_FragColor = sRGBTransferOETF(gl_FragColor);
#endif
    // Half a display step of noise: dark gradients don't band.
    gl_FragColor.rgb += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
}
`;

/**
 * The occlusion, multiplied over the canvas (blending: canvas times this).
 * The canvas holds display values and the occlusion is a share of light,
 * so it is raised to 1/2.2 to darken as it would in the linear composite.
 */
const OVERLAY = /* glsl */ `
precision highp float;
varying vec2 vUv;
${AO_COMPOSITE_PARS}
void main() {
#ifdef AO_VIEW
    gl_FragColor = vec4(vec3(aoOpen(vUv)), 1.0);
#else
    gl_FragColor = vec4(vec3(pow(aoOpen(vUv), 1.0 / 2.2)), 1.0);
#endif
}
`;

const TONE_DEFINES: Partial<Record<ToneMapping, string>> = {
    [LinearToneMapping]: "LINEAR_TONE_MAPPING",
    [ReinhardToneMapping]: "REINHARD_TONE_MAPPING",
    [CineonToneMapping]: "CINEON_TONE_MAPPING",
    [ACESFilmicToneMapping]: "ACES_FILMIC_TONE_MAPPING",
    [AgXToneMapping]: "AGX_TONE_MAPPING",
    [NeutralToneMapping]: "NEUTRAL_TONE_MAPPING",
    [CustomToneMapping]: "CUSTOM_TONE_MAPPING",
};

/**
 * A drawing buffer this big (pixels) is already supersampled: a pixel ratio
 * of 2 or so on a laptop screen. Past it the scene target skips its 4x
 * multisampling and the blur starts at a quarter of the size, which halved
 * bloom's cost at 2x on an M1 Pro (docs/3d/findings.md, 2026-11-29) for no
 * visible loss: the edges are already a quarter of the size they are at 1x.
 */
export const LARGE_BUFFER_PIXELS = 1920 * 1080 * 2;

/** True when a drawing buffer is big enough to be supersampled already. */
export function isLargeBuffer(width: number, height: number): boolean {
    return width * height > LARGE_BUFFER_PIXELS;
}

/** The scene target's multisampling for a drawing buffer. */
export function sceneSamples(width: number, height: number): number {
    return isLargeBuffer(width, height) ? 0 : 4;
}

/** The blur targets' sizes for a drawing buffer, widest blur last. */
export function bloomLevelSizes(
    width: number,
    height: number,
): [number, number][] {
    const sizes: [number, number][] = [];
    const first = isLargeBuffer(width, height) ? 4 : 2;
    let w = Math.max(1, Math.floor(width / first));
    let h = Math.max(1, Math.floor(height / first));
    for (let i = 0; i < MAX_LEVELS; i++) {
        sizes.push([w, h]);
        if (Math.min(w, h) < MIN_LEVEL_SIZE * 2) break;
        w = Math.floor(w / 2);
        h = Math.floor(h / 2);
    }
    return sizes;
}

function pass(fragmentShader: string, uniforms: Record<string, unknown>) {
    return new RawShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader,
        uniforms: Object.fromEntries(
            Object.entries(uniforms).map(([k, value]) => [k, { value }]),
        ),
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
}

// eslint-disable-next-line max-lines-per-function
export function createPostPipeline(
    gl: WebGLRenderer,
    settings: BloomSettings,
): PostPipeline {
    const size = gl.getDrawingBufferSize(new Vector2());
    const sceneTarget = new WebGLRenderTarget(size.x, size.y, {
        type: HalfFloatType,
        samples: sceneSamples(size.x, size.y),
        depthBuffer: true,
        stencilBuffer: false,
        // The depth of field reads the resolved depth.
        resolveDepthBuffer: true,
        depthTexture: new DepthTexture(size.x, size.y),
    });
    sceneTarget.texture.name = "view3d.post.scene";
    // The scene with depth of field (and its half-size blur), made only once a camera focuses.
    let focusTarget: WebGLRenderTarget | null = null;
    let focusBlurTarget: WebGLRenderTarget | null = null;
    const halfSize = (width: number, height: number): [number, number] => [
        Math.max(1, Math.ceil(width / 2)),
        Math.max(1, Math.ceil(height / 2)),
    ];

    const blurTarget = () =>
        new WebGLRenderTarget(1, 1, {
            type: HalfFloatType,
            minFilter: LinearFilter,
            magFilter: LinearFilter,
            depthBuffer: false,
            stencilBuffer: false,
        });
    // down[i] is the scene's bright light blurred i steps; up[i] is that
    // plus every wider blur. The widest level is its own `up`.
    let down: WebGLRenderTarget[] = [];
    let up: WebGLRenderTarget[] = [];
    let sizes: [number, number][] = [];
    const resize = (width: number, height: number) => {
        const samples = sceneSamples(width, height);
        if (samples !== sceneTarget.samples) {
            // three rebuilds a disposed target's buffers on its next use.
            sceneTarget.dispose();
            sceneTarget.samples = samples;
        }
        sceneTarget.setSize(width, height);
        focusTarget?.setSize(width, height);
        focusBlurTarget?.setSize(...halfSize(width, height));
        sizes = bloomLevelSizes(width, height);
        [...down, ...up].forEach((t) => t.dispose());
        down = sizes.map(blurTarget);
        up = sizes.slice(0, -1).map(blurTarget);
        down.forEach((t, i) => t.setSize(...sizes[i]));
        up.forEach((t, i) => t.setSize(...sizes[i]));
    };
    resize(size.x, size.y);

    const geometry = new BufferGeometry();
    geometry.setAttribute(
        "position",
        new Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3),
    );
    geometry.setAttribute(
        "uv",
        new Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2),
    );
    const prefilter = pass(PREFILTER, {
        tSource: null,
        uTexel: new Vector2(),
        uExposure: 1,
        uThreshold: 1,
        uKnee: 0.5,
        uGhostThreshold: 8,
    });
    const downsample = pass(DOWN, { tSource: null, uTexel: new Vector2() });
    const upsample = pass(UP, {
        tSource: null,
        tWider: null,
        uTexel: new Vector2(),
        uSpread: 1,
    });
    const dofUniforms = () => ({
        tScene: null,
        tDepth: null,
        uNear: 0.1,
        uFar: 1000,
        uFocus: 10,
        uScale: 0,
        uMaxRadius: 1,
    });
    const depthOfField = pass(DEPTH_OF_FIELD, {
        ...dofUniforms(),
        uTexel: new Vector2(),
    });
    const depthOfFieldMix = pass(DEPTH_OF_FIELD_MIX, {
        ...dofUniforms(),
        tBlur: null,
    });
    const composite = pass(COMPOSITE, {
        tScene: null,
        tBloom: null,
        tGhost: null,
        uStrength: 0,
        uGhost: 0,
        uGhostTint: new Color(),
        uInverseExposure: 1,
        tAo: null,
        tAoDepth: null,
        uAoSize: new Vector2(1, 1),
        uAoStrength: 0,
        uAoNear: 0.1,
        uAoFar: 1000,
    });
    let aoPass: AoPass | null = null;
    // The scene's depth for occlusion without bloom, drawn once per stop
    // (made on first use). `isXRRenderTarget` is three's one switch for
    // "draw into this target as into the canvas": the canvas's programs
    // (tone mapping, color space), so drawing it compiles nothing new.
    let depthTarget: WebGLRenderTarget | null = null;
    const makeDepthTarget = (width: number, height: number) => {
        const t = new WebGLRenderTarget(width, height, {
            type: UnsignedByteType,
            depthBuffer: true,
            stencilBuffer: false,
            depthTexture: new DepthTexture(width, height),
        });
        t.texture.name = "view3d.post.aoDepth";
        t.texture.colorSpace = gl.outputColorSpace;
        t.texture.internalFormat = "RGBA8";
        (
            t as WebGLRenderTarget & { isXRRenderTarget: boolean }
        ).isXRRenderTarget = true;
        return t;
    };
    const overlay = new RawShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: OVERLAY,
        uniforms: {
            tAo: { value: null },
            tAoDepth: { value: null },
            uAoSize: { value: new Vector2(1, 1) },
            uAoStrength: { value: 0 },
            uAoNear: { value: 0.1 },
            uAoFar: { value: 1000 },
        },
        defines: { AMBIENT_OCCLUSION: "" },
        blending: CustomBlending,
        blendEquation: AddEquation,
        blendSrc: ZeroFactor,
        blendDst: SrcColorFactor,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
    const quad = new Mesh(geometry, prefilter);
    quad.frustumCulled = false;
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const draw = (
        material: RawShaderMaterial,
        target: WebGLRenderTarget | null,
    ) => {
        quad.material = material;
        gl.setRenderTarget(target);
        gl.render(quad, camera);
    };

    /** Draws the scene with depth of field; returns it, or the plain scene when nothing blurs. */
    const applyFocus = (sceneCamera: Camera, focus: FocusFrame): Texture => {
        if (!(sceneCamera instanceof PerspectiveCamera))
            return sceneTarget.texture;
        const width = sceneTarget.width;
        const height = sceneTarget.height;
        const scale = blurScalePx(
            focus.focalMm,
            focus.fStop,
            focus.focusM,
            height,
        );
        if (scale <= 0.05) return sceneTarget.texture;
        const target = () =>
            new WebGLRenderTarget(1, 1, {
                type: HalfFloatType,
                minFilter: LinearFilter,
                magFilter: LinearFilter,
                depthBuffer: false,
                stencilBuffer: false,
            });
        if (!focusTarget || !focusBlurTarget) {
            focusTarget = target();
            focusTarget.texture.name = "view3d.post.focus";
            focusTarget.setSize(width, height);
            focusBlurTarget = target();
            focusBlurTarget.texture.name = "view3d.post.focusBlur";
            focusBlurTarget.setSize(...halfSize(width, height));
        }
        const maxRadius = Math.min(
            focus.maxRadiusPx ?? DOF_MAX_PX,
            DOF_MAX_PX,
            height * DOF_MAX_SHARE,
        );
        for (const material of [depthOfField, depthOfFieldMix]) {
            const u = material.uniforms;
            u.tScene.value = sceneTarget.texture;
            u.tDepth.value = sceneTarget.depthTexture;
            u.uNear.value = sceneCamera.near;
            u.uFar.value = sceneCamera.far;
            u.uFocus.value = focus.focusM;
            u.uScale.value = scale;
            u.uMaxRadius.value = maxRadius;
        }
        // Radii are full-size pixels, so the gather steps in those.
        depthOfField.uniforms.uTexel.value.set(1 / width, 1 / height);
        draw(depthOfField, focusBlurTarget);
        depthOfFieldMix.uniforms.tBlur.value = focusBlurTarget.texture;
        draw(depthOfFieldMix, focusTarget);
        return focusTarget.texture;
    };

    /**
     * Occlusion without bloom or focus: the scene to the canvas, its depth
     * once per stop, and the occlusion multiplied over it.
     */
    const renderOverlay = (
        scene: Scene,
        sceneCamera: Camera,
        ao?: AoFrame | null,
    ): boolean => {
        if (!ao || ao.strength <= 0) return false;
        if (!(sceneCamera instanceof PerspectiveCamera)) return false;
        const w = bufferSize.x;
        const h = bufferSize.y;
        gl.setRenderTarget(null);
        gl.render(scene, sceneCamera);
        if (
            depthTarget &&
            (depthTarget.width !== w || depthTarget.height !== h)
        )
            depthTarget.setSize(w, h);
        // The first frame after a change: nothing moves until the next one.
        if (!depthTarget || (ao.accumulate && ao.sample === 0)) {
            depthTarget ??= makeDepthTarget(w, h);
            gl.setRenderTarget(depthTarget);
            gl.render(scene, sceneCamera);
        }
        aoPass ??= createAoPass(gl);
        aoPass.setSize(w, h);
        if (ao.accumulate)
            aoPass.accumulate(
                depthTarget.depthTexture!,
                sceneCamera,
                ao.sample,
            );
        const view = pipeline.aoView;
        if ((overlay.defines.AO_VIEW !== undefined) !== view) {
            overlay.defines = view
                ? { AMBIENT_OCCLUSION: "", AO_VIEW: "" }
                : { AMBIENT_OCCLUSION: "" };
            overlay.blending = view ? NoBlending : CustomBlending;
            overlay.needsUpdate = true;
        }
        const u = overlay.uniforms;
        u.tAo.value = aoPass.texture;
        u.tAoDepth.value = depthTarget.depthTexture;
        u.uAoSize.value.copy(aoPass.size);
        u.uAoStrength.value = ao.strength;
        u.uAoNear.value = sceneCamera.near;
        u.uAoFar.value = sceneCamera.far;
        // Over what the canvas has: no clear.
        const autoClear = gl.autoClear;
        gl.autoClear = false;
        draw(overlay, null);
        gl.autoClear = autoClear;
        return true;
    };

    /** Rebuilds the composite's program when its tone mapping or its parts change. */
    const updateCompositeDefines = (
        withGhosts: boolean,
        occluding: boolean,
    ) => {
        const view = occluding && pipeline.aoView;
        if (
            toneMapping === gl.toneMapping &&
            colorSpace === gl.outputColorSpace &&
            ghosts === withGhosts &&
            occluded === occluding &&
            viewed === view
        )
            return;
        toneMapping = gl.toneMapping;
        colorSpace = gl.outputColorSpace;
        ghosts = withGhosts;
        occluded = occluding;
        viewed = view;
        const defines: Record<string, string> = {};
        if (ColorManagement.getTransfer(colorSpace) === SRGBTransfer)
            defines.SRGB_TRANSFER = "";
        const tone = TONE_DEFINES[toneMapping];
        if (tone && toneMapping !== NoToneMapping) defines[tone] = "";
        if (withGhosts) defines.LENS_GHOSTS = "";
        if (occluding) defines[view ? "AO_VIEW" : "AMBIENT_OCCLUSION"] = "";
        composite.defines = defines;
        composite.needsUpdate = true;
    };

    /** Occlusion in the linear path: adds this frame's samples; true when it shows. */
    const accumulateLinear = (sceneCamera: Camera, ao?: AoFrame | null) => {
        if (!ao || ao.strength <= 0) return false;
        if (!(sceneCamera instanceof PerspectiveCamera)) return false;
        if (ao.accumulate) {
            aoPass ??= createAoPass(gl);
            aoPass.setSize(sceneTarget.width, sceneTarget.height);
            aoPass.accumulate(
                sceneTarget.depthTexture!,
                sceneCamera,
                ao.sample,
            );
        }
        if (!aoPass) return false;
        const c = composite.uniforms;
        c.tAo.value = aoPass.texture;
        c.tAoDepth.value = sceneTarget.depthTexture;
        c.uAoSize.value.copy(aoPass.size);
        c.uAoStrength.value = ao.strength;
        c.uAoNear.value = sceneCamera.near;
        c.uAoFar.value = sceneCamera.far;
        return true;
    };

    let toneMapping: ToneMapping | null = null;
    let colorSpace: string | null = null;
    let ghosts: boolean | null = null;
    let occluded: boolean | null = null;
    let viewed: boolean | null = null;
    const bufferSize = new Vector2();

    const pipeline: PostPipeline = {
        settings,
        sceneTarget,
        aoView: false,
        get aoPass() {
            return aoPass;
        },
        needed(focus, ao) {
            const s = pipeline.settings;
            return (
                !!focus ||
                s.strength > 0 ||
                s.ghost > 0 ||
                (!!ao && ao.strength > 0)
            );
        },
        render(scene, sceneCamera, focus, ao) {
            const s = pipeline.settings;
            gl.getDrawingBufferSize(bufferSize);
            if (
                bufferSize.x !== sceneTarget.width ||
                bufferSize.y !== sceneTarget.height
            )
                resize(bufferSize.x, bufferSize.y);

            // Occlusion alone: the display-value path.
            if (!focus && s.strength <= 0 && s.ghost <= 0)
                if (renderOverlay(scene, sceneCamera, ao)) return;

            // 1. The scene, in linear light. Rendering to a target, three
            // leaves tone mapping and the color space to the composite.
            gl.setRenderTarget(sceneTarget);
            gl.render(scene, sceneCamera);

            // 1a. Ambient occlusion: this frame's samples, from the depth.
            const occluding = !focus && accumulateLinear(sceneCamera, ao);

            // 1b. Depth of field.
            const source = focus
                ? applyFocus(sceneCamera, focus)
                : sceneTarget.texture;

            const exposure = gl.toneMappingExposure;
            const glowing = s.strength > 0 || s.ghost > 0;
            if (glowing) {
                // 2. The bright pass.
                const u = prefilter.uniforms;
                u.tSource.value = source;
                u.uTexel.value.set(
                    1 / sceneTarget.width,
                    1 / sceneTarget.height,
                );
                u.uExposure.value = exposure;
                u.uThreshold.value = s.threshold;
                u.uKnee.value = s.knee;
                u.uGhostThreshold.value = s.ghostThreshold;
                draw(prefilter, down[0]);
                // 3. Down, then back up.
                for (let i = 1; i < down.length; i++) {
                    downsample.uniforms.tSource.value = down[i - 1].texture;
                    downsample.uniforms.uTexel.value.set(
                        1 / sizes[i - 1][0],
                        1 / sizes[i - 1][1],
                    );
                    draw(downsample, down[i]);
                }
                upsample.uniforms.uSpread.value = s.radius;
                for (let i = up.length - 1; i >= 0; i--) {
                    const wider = i === up.length - 1 ? down[i + 1] : up[i + 1];
                    upsample.uniforms.tSource.value = down[i].texture;
                    upsample.uniforms.tWider.value = wider.texture;
                    upsample.uniforms.uTexel.value.set(
                        1 / sizes[i + 1][0],
                        1 / sizes[i + 1][1],
                    );
                    draw(upsample, up[i]);
                }
            }

            // 4. The composite, with the renderer's tone mapping.
            const withGhosts = glowing && s.ghost > 0;
            updateCompositeDefines(withGhosts, occluding);
            const c = composite.uniforms;
            const bloom = up[0] ?? down[0];
            // The ghost is a soft disc: the hot light four blur steps down.
            const ghost = down[Math.min(3, down.length - 1)];
            // Each level adds `radius` of the next: keep the sum's weight 1.
            let weight = 0;
            for (let i = 0; i < down.length; i++) weight += s.radius ** i;
            c.tScene.value = source;
            c.tBloom.value = bloom.texture;
            c.tGhost.value = ghost.texture;
            c.uStrength.value = glowing ? s.strength / weight : 0;
            c.uGhost.value = s.ghost;
            c.uGhostTint.value.setHex(s.ghostTint);
            c.uInverseExposure.value = 1 / Math.max(exposure, 1e-4);
            draw(composite, null);
        },
        dispose() {
            sceneTarget.depthTexture?.dispose();
            sceneTarget.dispose();
            focusTarget?.dispose();
            focusBlurTarget?.dispose();
            [...down, ...up].forEach((t) => t.dispose());
            aoPass?.dispose();
            aoPass = null;
            depthTarget?.depthTexture?.dispose();
            depthTarget?.dispose();
            depthTarget = null;
            overlay.dispose();
            geometry.dispose();
            [
                prefilter,
                downsample,
                upsample,
                depthOfField,
                depthOfFieldMix,
                composite,
            ].forEach((m) => m.dispose());
        },
    };
    return pipeline;
}
