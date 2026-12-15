// @vitest-environment node
// cspell:words highp swiftshader blocklist
/**
 * The silk's GLSL against its TypeScript, by running both: the shader's
 * `silkPoint`, `silkPlanar`, `silkDriveAt` and `silkGround` compiled in a
 * headless Chromium's WebGL2 and read back through transform feedback, next
 * to `silkPoint`, `silkPlanar`, `readSilkDrive` and `silkGround` on the same
 * numbers. A typo in either copy, a constant that differs, or a drive texel
 * read from the wrong place shows up as a point that lands somewhere else.
 *
 * It does not cover what `silkMaterial` builds around them in three.js's
 * shader (the silk frame, the skinning, where the ground stop is applied:
 * `silkSet.test.ts` checks those lines are there), nor a real GPU's
 * precision. Without a Chromium to launch (Playwright's browsers not
 * installed), it is skipped and says so.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import {
    SILK_WAVE_SHADER,
    silkCutIndex,
    silkCutProfiles,
    silkGround,
    silkPlanar,
    silkPoint,
    SILK_PHYSICS,
    silkRestDrive,
    type SilkDriveInput,
} from "@/view3d/core/instruments/silkWave";
import {
    SILK_DRIVE_FLOATS,
    SILK_DRIVE_TEXELS,
    readSilkDrive,
    silkDriveShader,
    writeSilkDrive,
} from "@/view3d/core/instruments/silkDrive";
import { SILK_DRIVES_PER_ROW } from "../marchers/silkSet";

const VERTEX = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${SILK_WAVE_SHADER}
${silkDriveShader(SILK_DRIVES_PER_ROW)}
uniform highp sampler2D uDrive;
in vec4 aPoint; // u, v, the silk's place in the drive texture, its cut
in vec4 aSize; // fly, header, mirror, a height to stop at the ground
out vec3 oPos;
out vec3 oNormal;
out vec3 oMore;
void main() {
  vec2 phases;
  SilkDrive drive = silkDriveAt(uDrive, int(aPoint.z + 0.5), phases);
  silkPoint(aPoint.x, aPoint.y, aSize.xyz, phases, drive, aPoint.w, oPos, oNormal);
  oMore = vec3(silkPlanar(aPoint.x, aPoint.y, aPoint.w), silkGround(aSize.w));
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
out vec4 color;
void main() { color = vec4(0.0); }`;

interface Run {
    vertex: string;
    fragment: string;
    points: number[];
    sizes: number[];
    drives: number[];
    width: number;
    height: number;
}

/** Runs the shader over the points in the page; the feedback floats, or why it couldn't. */
function runInPage(r: Run): number[] | string {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return "no WebGL2";
    const shader = (type: number, source: string) => {
        const s = gl.createShader(type)!;
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
            throw new Error(`compile: ${gl.getShaderInfoLog(s)}`);
        return s;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, r.vertex));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, r.fragment));
    gl.transformFeedbackVaryings(
        program,
        ["oPos", "oNormal", "oMore"],
        gl.INTERLEAVED_ATTRIBS,
    );
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(`link: ${gl.getProgramInfoLog(program)}`);
    gl.useProgram(program);
    const attribute = (name: string, data: number[]) => {
        const at = gl.getAttribLocation(program, name);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, 4, gl.FLOAT, false, 0, 0);
    };
    attribute("aPoint", r.points);
    attribute("aSize", r.sizes);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32F,
        r.width,
        r.height,
        0,
        gl.RGBA,
        gl.FLOAT,
        new Float32Array(r.drives),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program, "uDrive"), 0);
    const n = r.points.length / 4;
    const feedback = gl.createBuffer();
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, feedback);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, n * 9 * 4, gl.STATIC_READ);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, feedback);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, n);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    const out = new Float32Array(n * 9);
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out);
    return Array.from(out);
}

const SIX_FT = { fly: 1.37, header: 0.9 };
const SWING = { fly: 66 * 0.0254, header: 44 * 0.0254 };

/** A pole that turned and traveled: nothing lined up, every term in play. `reach` is how far, m. */
/** `drive` with a performer 1.75 m tall standing where a six-foot mirror-image silk's middle would be, 0.9 m up them. */
function standingIn(drive: SilkDriveInput): SilkDriveInput {
    const p = [0, 0, 0];
    silkPoint(
        0.5,
        0.5,
        { ...SIX_FT, mirror: -1, wavePhase: 0, bellyPhase: 0, drive },
        p,
    );
    return {
        ...drive,
        body: [...p.map((x, k) => x + 0.9 * drive.down[k]), 1.75],
    };
}

/**
 * A six-foot silk's pole turning in its own plane about a point 0.5 m below
 * its hoist at `rate` rad/s, from `since` s ago (still before) until
 * `stopped` s ago, and how far the silk remembers that as a fast spin
 * (`remembered`, as the drive's own turning would say).
 */
function spun(
    rate: number,
    remembered: number,
    since = 10,
    stopped = 0,
): SilkDriveInput {
    const d = silkRestDrive(0.9);
    const end = (y: number, back: number) => {
        // where the pole's point `y` was `back` s ago, in the frame it is in now
        const a = rate * Math.max(Math.min(back, since) - stopped, 0);
        const r = y + 1.4;
        return [r * Math.sin(a), -1.4 + r * Math.cos(a), 0.02 * back];
    };
    return {
        ...d,
        tops: d.tops.map((_, j) => end(0, 0.12 * (j + 1))),
        bottoms: d.bottoms.map((_, j) => end(-0.9, 0.12 * (j + 1))),
        down: [0.6, -0.8, 0],
        spun: remembered,
    };
}

function tumbling(seed: number, header: number, reach = 0.25): SilkDriveInput {
    let x = seed;
    const r = () => {
        x = (x * 16807) % 2147483647;
        return (x / 2147483647) * 2 - 1;
    };
    const v = (scale: number) => [r() * scale, r() * scale, r() * scale];
    const down = v(1);
    const l = Math.hypot(...down) || 1;
    // farther back, farther off
    const tops = Array.from({ length: SILK_PHYSICS.reads }, (_, j) =>
        v(reach * (j + 1)),
    );
    return {
        tops,
        bottoms: tops.map((t, j) => [
            t[0] + r() * 0.2 * (j + 1),
            t[1] - header,
            t[2] + r() * 0.2 * (j + 1),
        ]),
        down: down.map((d) => d / l),
        drift: v(1.5),
    };
}

interface Case {
    name: string;
    size: { fly: number; header: number };
    mirror: number;
    cut: number;
    /** Its place in the drive texture: some past the first row. */
    silk: number;
    drive: SilkDriveInput;
    wavePhase: number;
    bellyPhase: number;
}

const CASES: Case[] = [
    {
        name: "at rest on an upright pole",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 0,
        drive: silkRestDrive(0.9),
        wavePhase: 0,
        bellyPhase: 0,
    },
    {
        name: "at rest on a level pole",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 1,
        drive: silkRestDrive(0.9, [0, 0, 1]),
        wavePhase: 2.1,
        bellyPhase: 0.7,
    },
    {
        name: "marching",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 7,
        drive: { ...silkRestDrive(0.9), drift: [0.2, 0, 1.14], travel: 1 },
        wavePhase: 5.5,
        bellyPhase: 4,
    },
    {
        name: "a mirror image, tumbling",
        size: SIX_FT,
        mirror: -1,
        cut: 0,
        silk: SILK_DRIVES_PER_ROW - 1,
        drive: tumbling(11, 0.9),
        wavePhase: 1,
        bellyPhase: 3,
    },
    {
        name: "the swing cut, tumbling, in the texture's second row",
        size: SWING,
        mirror: 1,
        cut: silkCutIndex("swing"),
        silk: SILK_DRIVES_PER_ROW + 2,
        drive: tumbling(23, SWING.header),
        wavePhase: 4.2,
        bellyPhase: 1.1,
    },
    {
        name: "slow air: each stream for itself, and a hang of its own",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 9,
        drive: {
            ...tumbling(71, 0.9, 0.04),
            drift: [0.3, 0.1, -0.4],
            hang: [0.6, -0.64, 0.48],
        },
        wavePhase: 1.4,
        bellyPhase: 2.6,
    },
    {
        name: "a pole just stopped: the newest streams still, the oldest fast",
        size: SIX_FT,
        mirror: -1,
        cut: 0,
        silk: 10,
        drive: {
            ...silkRestDrive(0.9, [1, 0, 0]),
            tops: [0, 0, 0.3, 0.9, 1.5].map((d) => [-d, 0, 0.02 * d]),
            bottoms: [0, 0, 0.3, 0.9, 1.5].map((d) => [-d, -0.9, 0.02 * d]),
        },
        wavePhase: 0.2,
        bellyPhase: 4.4,
    },
    {
        name: "hanging from a level pole to the ground",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 12,
        drive: { ...silkRestDrive(0.9, [1, 0, 0]), height: 0.6 },
        wavePhase: 3.3,
        bellyPhase: 2,
    },
    {
        name: "tumbling close over the ground",
        size: SIX_FT,
        mirror: -1,
        cut: 0,
        silk: 40,
        drive: { ...tumbling(51, 0.9), height: 0.7 },
        wavePhase: 2.2,
        bellyPhase: 0.4,
    },
    {
        name: "hanging into its performer's body, the legs and the trunk",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 14,
        drive: {
            ...silkRestDrive(0.9),
            body: [0.5, -1.2, 0.06, 1.75],
            // shoulders askew of the silk
            side: [0.6, 0, 0.8],
        },
        wavePhase: 2.9,
        bellyPhase: 0.7,
    },
    {
        name: "a mirror image tumbling against its performer",
        size: SIX_FT,
        mirror: -1,
        cut: 0,
        silk: 15,
        drive: standingIn({ ...tumbling(11, 0.9), down: [0.6, -0.8, 0] }),
        wavePhase: 0.9,
        bellyPhase: 3.8,
    },
    {
        name: "laid out for a figure: level, fanned about a leaning pole",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 16,
        drive: {
            ...silkRestDrive(0.9, [0.3, -0.9, 0.316]),
            hang: [0.72, 0, -0.69],
            fan: 1.4,
            // its performer near enough that the symbol's reach draws it in
            body: [0.25, -1.3, 0.2, 1.75],
            side: [0.8, 0.267, 0.538],
        },
        wavePhase: 2.1,
        bellyPhase: 5.2,
    },
    {
        name: "spun fast and steadily: the air has all of it, read over the last read",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 17,
        drive: spun(11, 1),
        wavePhase: 1.3,
        bellyPhase: 2.6,
    },
    {
        name: "a spin just begun: the newest stream fast, the oldest still",
        size: SIX_FT,
        mirror: -1,
        cut: 0,
        silk: 18,
        drive: { ...spun(9, 0.4, 0.3), around: [-0.6, 0.8], travel: 1 },
        wavePhase: 4.1,
        bellyPhase: 0.2,
    },
    {
        name: "a fast spin just stopped: the air lets go with its newest stream",
        size: SIX_FT,
        mirror: 1,
        cut: 0,
        silk: 19,
        drive: spun(12, 1, 10, 0.17),
        wavePhase: 2.2,
        bellyPhase: 3.9,
    },
    {
        name: "wagging in fast air: each stream for itself all the same",
        size: SIX_FT,
        mirror: -1,
        cut: 0,
        silk: 20,
        drive: {
            ...tumbling(53, 0.9, 0.3),
            wag: 0.8,
            around: [0.5, -0.3],
        },
        wavePhase: 5.0,
        bellyPhase: 1.7,
    },
    ...(
        [
            [1, 0],
            [-1, 0],
            [0, -1],
            [0.2, 0.1],
        ] as const
    ).map((around, k) => ({
        // the air straight against its hang, or nearly: the turn's own way is all `around`'s
        name: `turned right over, around by ${around.join(", ")}`,
        size: SIX_FT,
        mirror: k % 2 ? -1 : 1,
        cut: 0,
        silk: 21 + k,
        drive: {
            ...silkRestDrive(0.9),
            hang: [0.6, -0.64, 0.48],
            drift: [2.4 + 0.3 * k, -2.5, 1.9],
            around,
            travel: k / 3,
        },
        wavePhase: 1.1,
        bellyPhase: 0.6,
    })),
    {
        name: "the swing cut's mirror image, tumbling, in the third row",
        size: SWING,
        mirror: -1,
        cut: silkCutIndex("swing"),
        silk: SILK_DRIVES_PER_ROW * 2 + 5,
        drive: tumbling(37, SWING.header),
        wavePhase: 0.3,
        bellyPhase: 5.9,
    },
];

// away from the cut profile's sample points, where a float's rounding picks the other segment
const US = [0, 0.03, 0.21, 0.34, 0.52, 0.77, 0.97];
const VS = [0, 0.26, 0.5, 0.81, 1];
/** Heights to stop at the ground, one a point: below, at and above it. */
const HEIGHTS = [-0.7, 0, 0.02, 0.011, 0.4, 2.2];

describe("the silk's shader, run", () => {
    let browser: Browser | null = null;
    let page: Page | null = null;
    let unavailable = "";

    beforeAll(async () => {
        try {
            browser = await chromium.launch({
                args: [
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-unsafe-swiftshader",
                    "--ignore-gpu-blocklist",
                ],
            });
            page = await browser.newPage();
        } catch (e) {
            unavailable = `no Chromium to run the shader in: ${String(e).split("\n")[0]}`;
        }
    }, 60000);
    afterAll(async () => {
        await browser?.close();
    });

    it("puts every point where the TypeScript does", async (ctx) => {
        if (!page) {
            // eslint-disable-next-line no-console -- a skipped check should say why
            console.warn(`silkShader.test.ts skipped: ${unavailable}`);
            ctx.skip();
            return;
        }
        const rows = 3;
        const drives = new Float32Array(
            SILK_DRIVES_PER_ROW * rows * SILK_DRIVE_FLOATS,
        );
        // a different drive in every other texel, so a wrong place reads wrong numbers
        for (let k = 0; k < drives.length; k++) drives[k] = 3 + (k % 17);
        for (const c of CASES)
            writeSilkDrive(
                drives,
                c.silk * SILK_DRIVE_FLOATS,
                c.drive,
                c.wavePhase,
                c.bellyPhase,
                c.mirror,
            );
        const points: number[] = [];
        const sizes: number[] = [];
        let n = 0;
        for (const c of CASES)
            for (const u of US)
                for (const v of VS) {
                    points.push(u, v, c.silk, c.cut);
                    sizes.push(
                        c.size.fly,
                        c.size.header,
                        c.mirror,
                        HEIGHTS[n++ % HEIGHTS.length],
                    );
                }
        const got = await page.evaluate(runInPage, {
            vertex: VERTEX,
            fragment: FRAGMENT,
            points,
            sizes,
            drives: Array.from(drives),
            width: SILK_DRIVES_PER_ROW * SILK_DRIVE_TEXELS,
            height: rows,
        });
        if (typeof got === "string") {
            // eslint-disable-next-line no-console -- a skipped check should say why
            console.warn(`silkShader.test.ts skipped: ${got}`);
            ctx.skip();
            return;
        }
        const profiles = silkCutProfiles();
        const p = [0, 0, 0];
        const normal = [0, 0, 0];
        let k = 0;
        let farthest = 0;
        let leastAgreement = 1;
        for (const c of CASES) {
            // the floats the shader was given
            const d = readSilkDrive(drives, c.silk * SILK_DRIVE_FLOATS);
            const cut = c.cut ? profiles[c.cut] : undefined;
            // points the performer's body moved: a case with a body has some
            let moved = 0;
            for (const u of US)
                for (const v of VS) {
                    const o = k * 9;
                    const where = `${c.name}, u ${u}, v ${v}`;
                    silkPoint(
                        u,
                        v,
                        { ...c.size, mirror: c.mirror, cut, ...d },
                        p,
                        normal,
                    );
                    if (c.drive.body) {
                        const free = [0, 0, 0];
                        silkPoint(
                            u,
                            v,
                            {
                                ...c.size,
                                mirror: c.mirror,
                                cut,
                                ...d,
                                drive: { ...d.drive, body: undefined },
                            },
                            free,
                        );
                        if (
                            Math.hypot(
                                free[0] - p[0],
                                free[1] - p[1],
                                free[2] - p[2],
                            ) > 0.01
                        )
                            moved++;
                    }
                    const off = Math.hypot(
                        got[o] - p[0],
                        got[o + 1] - p[1],
                        got[o + 2] - p[2],
                    );
                    farthest = Math.max(farthest, off);
                    // a millimeter: single floats against doubles, through the strip's sums
                    expect(off, where).toBeLessThan(1e-3);
                    const agree =
                        got[o + 3] * normal[0] +
                        got[o + 4] * normal[1] +
                        got[o + 5] * normal[2];
                    // cloth gathered on the ground is a point: it has no normal to compare
                    const beside = [0, 0, 0];
                    silkPoint(
                        Math.max(u - 0.03, 0),
                        v,
                        { ...c.size, mirror: c.mirror, cut, ...d },
                        beside,
                    );
                    const gathered =
                        u > 0 &&
                        Math.hypot(
                            beside[0] - p[0],
                            beside[1] - p[1],
                            beside[2] - p[2],
                        ) < 1e-4;
                    if (!gathered) {
                        leastAgreement = Math.min(leastAgreement, agree);
                        // 3 degrees: its slopes are differences over small steps
                        expect(agree, where).toBeGreaterThan(0.9986);
                    }
                    const flat = silkPlanar(u, v, cut);
                    expect(got[o + 6], where).toBeCloseTo(flat[0], 5);
                    expect(got[o + 7], where).toBeCloseTo(flat[1], 4);
                    expect(got[o + 8], where).toBeCloseTo(
                        silkGround(Math.fround(HEIGHTS[k % HEIGHTS.length])),
                        6,
                    );
                    k++;
                }
            if (c.drive.body)
                expect(moved, `${c.name}: points moved`).toBeGreaterThan(3);
        }
        expect(k).toBe(CASES.length * US.length * VS.length);
        // not vacuous: the cases differ, and the silk moved off the flat grid
        expect(farthest).toBeLessThan(1e-3);
        expect(leastAgreement).toBeGreaterThan(0.9986);
    }, 60000);
});
