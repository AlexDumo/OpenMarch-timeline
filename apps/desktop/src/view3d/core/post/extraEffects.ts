// cspell:ignore Henyey Greenstein McGuire nappe airlight obscurance highp lowp fract
/**
 * Extra effects (docs/3d/fidelity.md §4, owner decision 2026-12-13): what the
 * post pass adds for a viewer who turned them on, on a computer with a strong
 * graphics card. Opt-in, never automatic, high quality only. This file holds
 * what a frame asks for, the shaders and the pure parts; `pipeline.ts` draws
 * them and `window/ExtraEffects.tsx` fills a frame in.
 *
 * - **Light in the air** (`BEAMS`): the haze a venue's lamps light up, as on
 *   a humid Friday night or in a hall with a little haze. Each lit spot is a
 *   cone of air; a pixel's ray is clipped to the cone and stepped through
 *   it, at half size, stopping at whatever the depth buffer says is in the
 *   way. Bright at the lamp and gone before the field, so it reads against
 *   the sky and the roof and adds next to nothing over the drill.
 * - **Contact shading** (`AO`): screen-space ambient occlusion from the
 *   depth buffer (McGuire's scalable ambient obscurance), at half size, so
 *   feet meet the turf, bodies shade each other and the stands' steps have
 *   depth. Its radius is in meters, so it fades out by itself where a
 *   performer is a few pixels tall: the press box picture stays as it was.
 * - **Vignette**: the corners a little darker, which holds the eye on the
 *   field.
 *
 * None of it keeps anything between frames, so a paused show with a still
 * camera still draws nothing (`window/drawPolicy.ts`).
 */

/** The most lamps the haze is drawn for; the dimmest past this are dropped. */
export const MAX_BEAM_LIGHTS = 8;

/** A lamp whose light the air shows, in world space. */
export interface BeamLight {
    position: [number, number, number];
    /** Unit vector along the beam. */
    axis: [number, number, number];
    /** Half-angle of the lit cone of air, radians. */
    halfAngle: number;
    /** The lamp's own half-angle: everything it lights, for the motes. */
    lampHalfAngle: number;
    /** How far the lit air reaches, meters. */
    range: number;
    /** Linear RGB, already weighted against the venue's brightest lamp. */
    color: [number, number, number];
}

/** What a frame's extra effects are. Every field can change between frames. */
export interface ExtraEffectsFrame {
    /** Lamps lighting the air; none draws no haze. */
    beams: readonly BeamLight[];
    /** Exposed brightness a meter of lit air adds right at a lamp. 0 is off. */
    beamStrength: number;
    /** Contact shading, 0 (off) to 1 (full). */
    ao: number;
    /** How much darker the corners get, 0 (off) to 1. */
    vignette: number;
}

/** The look, tuned on the three reference venues (docs/3d/findings.md, 2026-12-13). */
export const EXTRA_LOOK = {
    beamStrength: 0.03,
    /** The air's cone is narrower than the lamp's: a shaft, not a fog bank. */
    beamMaxHalfAngle: 0.46,
    beamAngleShare: 0.7,
    /** The cone of a kit's own haze lamp (`KitResult.hazeLamps`), radians. */
    hazeLampAngle: 0.34,
    /** Their shafts are short and thin beside a stadium's, so the air is thicker. */
    hazeLampGain: 3.5,
    ao: 0.9,
    /** How dark full contact shading gets (McGuire's intensity). */
    aoIntensity: 1.7,
    /** Meters: about a performer's shoulder width. */
    aoRadius: 0.55,
    vignette: 0.26,
} as const;

/**
 * The glow where a venue's own lighting asks for none (daylight, the shared
 * night): only what is far over white glows, which by day is the sun's
 * glint on brass and by night a lamp's face. No lens ghosts. A `BloomSettings`
 * (`pipeline.ts`).
 */
export const EXTRA_GLINT_BLOOM = Object.freeze({
    strength: 0.55,
    radius: 0.85,
    threshold: 1.9,
    knee: 0.35,
    ghost: 0,
    ghostThreshold: 9,
    ghostTint: 0xffffff,
});

/** A scene spot light as the haze needs it. */
export interface BeamSource {
    position: [number, number, number];
    target: [number, number, number];
    /** The light's own cone half-angle, radians. */
    angle: number;
    intensity: number;
    /** Linear RGB. */
    color: [number, number, number];
}

/**
 * The beams of a venue's lit spots: the brightest `MAX_BEAM_LIGHTS`, each
 * weighted against the brightest, so a venue lit in candela and one lit in
 * arbitrary units come out alike. A light that is off, or aims nowhere, has
 * no beam.
 */
export function beamLightsOf(sources: readonly BeamSource[]): BeamLight[] {
    const lit = sources
        .filter((s) => s.intensity > 0)
        .map((s) => {
            const d = s.target.map((t, i) => t - s.position[i]);
            return { s, d, range: Math.hypot(d[0], d[1], d[2]) };
        })
        .filter((b) => b.range > 1e-3)
        .sort((a, b) => b.s.intensity - a.s.intensity)
        .slice(0, MAX_BEAM_LIGHTS);
    const peak = lit[0]?.s.intensity ?? 1;
    return lit.map(({ s, d, range }) => {
        // The square root keeps a fill light's beam from vanishing beside a key's.
        const weight = Math.sqrt(s.intensity / peak);
        return {
            position: [...s.position],
            axis: [d[0] / range, d[1] / range, d[2] / range],
            halfAngle: Math.min(
                s.angle * EXTRA_LOOK.beamAngleShare,
                EXTRA_LOOK.beamMaxHalfAngle,
            ),
            lampHalfAngle: s.angle,
            range,
            color: [
                s.color[0] * weight,
                s.color[1] * weight,
                s.color[2] * weight,
            ],
        };
    });
}

/** Where a beam's brightness has halved, meters from the lamp. */
export function beamCoreRadius(range: number): number {
    return Math.min(14, Math.max(3, range * 0.14));
}

/**
 * How bright the air is `r` meters down a beam of `range`, against right at
 * the lamp: an inverse-square falloff with a soft core, faded out over the
 * last stretch so nothing is left where the beam meets the field.
 */
export function beamFalloff(r: number, range: number): number {
    const core = beamCoreRadius(range);
    const t = Math.min(1, Math.max(0, (r - 0.5 * range) / (0.45 * range)));
    const fade = 1 - t * t * (3 - 2 * t);
    return fade / (1 + (r * r) / (core * core));
}

const DEPTH_GLSL = /* glsl */ `
// highp: a sampler is lowp unless told, and at that precision (the Vulkan
// backend honors it) depth comes back in steps of centimeters.
uniform highp sampler2D tDepth;
uniform float uNear;
uniform float uFar;
/** View-space x and y per unit of depth at the picture's edge (1/P00, 1/P11). */
uniform vec2 uProj;
/** A depth texel. */
uniform vec2 uDepthTexel;
varying vec2 vUv;
float rawDepth(vec2 uv) {
    return texture2D(tDepth, uv).x;
}
float viewDepth(float raw) {
    float z = raw * 2.0 - 1.0;
    return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
}
vec3 viewPos(vec2 uv) {
    // At the middle of the depth texel it reads: a point placed anywhere
    // else in the texel is off its surface, which stripes ground seen at a
    // low angle.
    vec2 at = (floor(uv / uDepthTexel) + 0.5) * uDepthTexel;
    float z = viewDepth(rawDepth(at));
    return vec3((at * 2.0 - 1.0) * uProj * z, -z);
}
`;

/** Steps through each lamp's cone of air. */
export const BEAM_STEPS = 12;

/**
 * The lit air, at half size. rgb is exposed light to add. Each ray is
 * clipped to the lamp's reach (a sphere) and its cone (a quadratic), so the
 * steps all land in lit air; a per-pixel offset turns the steps' banding
 * into noise the composite's four taps average away.
 */
export const BEAMS = /* glsl */ `
precision highp float;
${DEPTH_GLSL}
uniform int uCount;
uniform vec3 uPos[${MAX_BEAM_LIGHTS}];
uniform vec3 uAxis[${MAX_BEAM_LIGHTS}];
/** cos of the cone's edge, cos of its full-bright core, reach, core radius. */
uniform vec4 uCone[${MAX_BEAM_LIGHTS}];
uniform vec3 uColor[${MAX_BEAM_LIGHTS}];
uniform float uStrength;

float noise(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
    vec3 ray = vec3((vUv * 2.0 - 1.0) * uProj, -1.0);
    float stretch = length(ray);
    vec3 rd = ray / stretch;
    float raw = rawDepth(vUv);
    // The sky has no surface: the air goes on to each lamp's reach.
    float tMax = raw >= 0.999999 ? 1e5 : viewDepth(raw) * stretch;
    float jitter = noise(gl_FragCoord.xy);
    vec3 sum = vec3(0.0);
    for (int i = 0; i < ${MAX_BEAM_LIGHTS}; i++) {
        if (i >= uCount) break;
        // The camera, from the lamp.
        vec3 co = -uPos[i];
        float reach = uCone[i].z;
        float b = dot(co, rd);
        float cc = dot(co, co);
        float h = b * b - (cc - reach * reach);
        if (h <= 0.0) continue;
        h = sqrt(h);
        float t0 = max(-b - h, 0.0);
        float t1 = min(-b + h, tMax);
        // The cone: inside where A t^2 + B t + C > 0, on the lamp's side.
        float cosEdge = uCone[i].x;
        float c2 = cosEdge * cosEdge;
        float da = dot(rd, uAxis[i]);
        float ca = dot(co, uAxis[i]);
        float A = da * da - c2;
        float B = 2.0 * (da * ca - c2 * b);
        float C = ca * ca - c2 * cc;
        float disc = B * B - 4.0 * A * C;
        if (abs(A) > 1e-5) {
            if (disc <= 0.0) {
                if (A < 0.0) continue;
            } else {
                float s = sqrt(disc);
                float ta = (-B - s) / (2.0 * A);
                float tb = (-B + s) / (2.0 * A);
                float lo = min(ta, tb);
                float hi = max(ta, tb);
                if (A < 0.0) {
                    t0 = max(t0, lo);
                    t1 = min(t1, hi);
                } else if (da > 0.0) {
                    t0 = max(t0, hi);
                } else {
                    t1 = min(t1, lo);
                }
            }
        }
        if (t1 <= t0) continue;
        float dt = (t1 - t0) / ${BEAM_STEPS.toFixed(1)};
        float core2 = uCone[i].w * uCone[i].w;
        float lit = 0.0;
        for (int k = 0; k < ${BEAM_STEPS}; k++) {
            vec3 p = co + rd * (t0 + (float(k) + jitter) * dt);
            float r2 = dot(p, p);
            float r = sqrt(r2);
            vec3 along = p / max(r, 1e-3);
            float cone = smoothstep(cosEdge, uCone[i].y, dot(along, uAxis[i]));
            float fade = 1.0 - smoothstep(0.5 * reach, 0.95 * reach, r);
            // Haze throws light forward (Henyey-Greenstein, g = 0.45): a
            // beam is brighter looking up it than across it.
            float cosT = dot(along, -rd);
            float phase = 0.7975 / pow(1.2025 - 0.9 * cosT, 1.5);
            lit += cone * fade * phase / (1.0 + r2 / core2);
        }
        sum += uColor[i] * (lit * dt);
    }
    gl_FragColor = vec4(sum * uStrength, 1.0);
}
`;

/** Taps a pixel's contact shading takes. */
export const AO_TAPS = 12;

/**
 * Contact shading, at half size: r is how open the pixel is, 1 for nothing
 * near. The normal comes from the depth buffer (the nearer neighbor each
 * way, so an edge doesn't bend it). Taps turn by a 4x4 pattern that the
 * blur's 4x4 box removes exactly.
 */
export const AO = /* glsl */ `
precision highp float;
${DEPTH_GLSL}
/** A texel of this half-size target. */
uniform vec2 uTexel;
uniform float uRadius;
uniform float uIntensity;
/** Pixels of this target a meter spans, one meter away. */
uniform float uProjScale;

void main() {
    float raw = rawDepth(vUv);
    if (raw >= 0.999999) {
        gl_FragColor = vec4(1.0);
        return;
    }
    // This pixel sits on the line between two depth texels: pick one, and
    // step from its middle, or a neighbor can come out as the same texel.
    vec2 at = (floor(vUv / uDepthTexel) + 0.5) * uDepthTexel;
    vec3 P = viewPos(at);
    float z = -P.z;
    float radiusPx = uRadius * uProjScale / z;
    // Too small to see: a performer a few pixels tall keeps a clean edge.
    if (radiusPx < 2.0) {
        gl_FragColor = vec4(1.0);
        return;
    }
    radiusPx = min(radiusPx, 56.0);
    vec3 right = viewPos(at + vec2(uDepthTexel.x, 0.0));
    vec3 left = viewPos(at - vec2(uDepthTexel.x, 0.0));
    vec3 up = viewPos(at + vec2(0.0, uDepthTexel.y));
    vec3 down = viewPos(at - vec2(0.0, uDepthTexel.y));
    vec3 dx = abs(right.z - P.z) < abs(P.z - left.z) ? right - P : P - left;
    vec3 dy = abs(up.z - P.z) < abs(P.z - down.z) ? up - P : P - down;
    vec3 N = normalize(cross(dx, dy));

    vec2 cell = mod(floor(gl_FragCoord.xy), 4.0);
    float turn = (mod((cell.x + 4.0 * cell.y) * 7.0, 16.0) + 0.5) / 16.0;
    float r2 = uRadius * uRadius;
    // Depth is coarser far away: the bias grows with it, or flat ground shades itself.
    float bias = 0.012 + 0.0025 * z;
    float sum = 0.0;
    for (int i = 0; i < ${AO_TAPS}; i++) {
        float a = (float(i) + 0.5) / ${AO_TAPS.toFixed(1)};
        float angle = 6.2831853 * (a * 5.0 + turn);
        vec2 uv = at + vec2(cos(angle), sin(angle)) * (a * radiusPx) * uTexel;
        vec3 v = viewPos(uv) - P;
        float vv = dot(v, v);
        float vn = dot(v, N);
        float f = max(r2 - vv, 0.0);
        sum += f * f * f * max((vn - bias) / (0.01 + vv), 0.0);
    }
    float open = max(0.0, 1.0 - sum * uIntensity * 5.0 / (r2 * r2 * r2 * ${AO_TAPS.toFixed(1)}));
    open = mix(1.0, open, smoothstep(2.0, 5.0, radiusPx));
    gl_FragColor = vec4(open, 0.0, 0.0, 1.0);
}
`;

/** The shading's 4x4 box blur, which doesn't cross a depth edge. */
export const AO_BLUR = /* glsl */ `
precision highp float;
${DEPTH_GLSL}
uniform sampler2D tAo;
uniform vec2 uTexel;

void main() {
    float raw = rawDepth(vUv);
    if (raw >= 0.999999) {
        gl_FragColor = vec4(1.0);
        return;
    }
    float z = viewDepth(raw);
    float total = 0.0;
    float weight = 0.0;
    for (int y = 0; y < 4; y++) {
        for (int x = 0; x < 4; x++) {
            vec2 uv = vUv + (vec2(float(x), float(y)) - 1.5) * uTexel;
            float tz = viewDepth(rawDepth(uv));
            float w = max(0.0, 1.0 - abs(tz - z) / (0.04 * z + 0.08)) + 1e-3;
            total += texture2D(tAo, uv).r * w;
            weight += w;
        }
    }
    gl_FragColor = vec4(total / weight, 0.0, 0.0, 1.0);
}
`;
