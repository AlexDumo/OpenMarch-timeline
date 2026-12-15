// @vitest-environment node
// cspell:words highp swiftshader blocklist
/**
 * The silk with momentum's GLSL against its TypeScript, by running both, as
 * `silkShader.test.ts` does today's: `silkNetLoad` and `silkNetPoint`
 * compiled in a headless Chromium's WebGL2 and read back through transform
 * feedback, next to `silkNetPoint` on the same texture. The silks are real
 * ones, caught in the middle of real moves, against the performer and on the
 * ground. Without a Chromium to launch it is skipped and says so.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import {
    SILK_WAVE_SHADER,
    silkCutIndex,
    silkCutProfiles,
} from "@/view3d/core/instruments/silkWave";
import {
    silkNetPoint,
    silkNetShader,
    silkNetTexels,
} from "@/view3d/core/instruments/silkNet";
import type { MarcherQuality } from "../marchers/marcherBodies";
import { SILK_NETS_PER_ROW, silkNetFor } from "../marchers/silkMomentum";
import { SilkStage, flagLook, type StageOptions } from "./silkStage";
import { stageAssets } from "./silkStageAssets";

const vertex = (quality: MarcherQuality) => /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${SILK_WAVE_SHADER}
${silkNetShader(silkNetFor(quality), SILK_NETS_PER_ROW)}
uniform highp sampler2D uDrive;
in vec4 aPoint; // u, v, the silk's place in the texture, its cut
in vec4 aSize; // fly, header, mirror
out vec3 oPos;
out vec3 oNormal;
void main() {
  silkNetLoad(uDrive, int(aPoint.z + 0.5));
  silkNetPoint(aPoint.x, aPoint.y, aSize.xyz, aPoint.w, oPos, oNormal);
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
}`;

interface Run {
    vertex: string;
    points: number[];
    sizes: number[];
    data: number[];
    width: number;
    height: number;
}

/** Runs the shader over the points in the page; the feedback floats, or why it couldn't. */
function runInPage(r: Run): number[] | string {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return "no WebGL2";
    const program = gl.createProgram()!;
    const fragment =
        "#version 300 es\nprecision highp float;\nout vec4 color;\nvoid main() { color = vec4(0.0); }";
    for (const [type, source] of [
        [gl.VERTEX_SHADER, r.vertex],
        [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
        const s = gl.createShader(type)!;
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
            throw new Error(`compile: ${gl.getShaderInfoLog(s)}`);
        gl.attachShader(program, s);
    }
    gl.transformFeedbackVaryings(
        program,
        ["oPos", "oNormal"],
        gl.INTERLEAVED_ATTRIBS,
    );
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(`link: ${gl.getProgramInfoLog(program)}`);
    gl.useProgram(program);
    for (const [name, data] of [
        ["aPoint", r.points],
        ["aSize", r.sizes],
    ] as const) {
        const at = gl.getAttribLocation(program, name);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, 4, gl.FLOAT, false, 0, 0);
    }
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
        new Float32Array(r.data),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program, "uDrive"), 0);
    const n = r.points.length / 4;
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, gl.createBuffer());
    const feedback = gl.createBuffer();
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, feedback);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, n * 6 * 4, gl.STATIC_READ);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, feedback);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, n);
    gl.endTransformFeedback();
    const out = new Float32Array(n * 6);
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out);
    return Array.from(out);
}

/** Silks to compare: where each goes in the texture, past the first row too, and what it is doing. */
const CASES: {
    name: string;
    at: number;
    stage: Omit<StageOptions, "assets">;
    count: number;
    silk?: number;
    cut?: "swing";
}[] = [
    { name: "a carry, still", at: 0, stage: {}, count: 12 },
    {
        name: "a drop spin, marching",
        at: 7,
        stage: {
            cues: [{ from: 8, to: 12, value: "dropSpin" }],
            path: (k) => [0, 0.57 * k],
        },
        count: 9.4,
    },
    {
        name: "flat right, its fly on the ground",
        at: SILK_NETS_PER_ROW - 1,
        stage: { start: "flatRight" },
        count: 12,
    },
    {
        name: "a double toss, turned over",
        at: SILK_NETS_PER_ROW + 2,
        stage: {
            cues: [{ from: 8, to: 12, value: "toss", settings: { turns: 2 } }],
        },
        count: 9,
    },
    {
        name: "a carve over the head",
        at: 12,
        stage: {
            start: "slam",
            cues: [{ from: 8, to: 12, value: "carve" }],
        },
        count: 11.07,
    },
    {
        name: "the left of two swing flags, a mirror image",
        at: SILK_NETS_PER_ROW * 2 + 5,
        stage: {
            look: flagLook("doubleSwingFlag"),
            cues: [{ from: 8, to: 12, value: "dropSpin" }],
        },
        count: 10.2,
        silk: 1,
        cut: "swing",
    },
];
const US = [0, 0.03, 0.21, 0.34, 0.52, 0.77, 0.97];
const VS = [0, 0.26, 0.5, 0.81, 1];

describe("the silk with momentum's shader, run", () => {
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

    it.for(["high", "low"] as const)(
        "puts every point where the TypeScript does, at %s quality",
        { timeout: 60000 },
        async (quality, ctx) => {
            const assets = await stageAssets();
            const net = silkNetFor(quality);
            const floats = silkNetTexels(net) * 4;
            const rows = 3;
            const data = new Float32Array(SILK_NETS_PER_ROW * rows * floats);
            // other numbers in every other texel, so a wrong place reads wrong ones
            for (let k = 0; k < data.length; k++) data[k] = 3 + (k % 17);
            const points: number[] = [];
            const sizes: number[] = [];
            const silks = CASES.map((c) => {
                const stage = new SilkStage({ assets, quality, ...c.stage });
                stage.set(c.count);
                const { momentum, meshes } = stage.bodies.silkSet!;
                const i = c.silk ?? 0;
                const from = i * floats;
                data.set(
                    momentum!.data.subarray(from, from + floats),
                    c.at * floats,
                );
                const a = meshes[0].geometry.attributes.aSilk.array;
                const [fly, header, mirror] = Array.from(a).slice(i * 4);
                stage.dispose();
                const cut = c.cut ? silkCutIndex(c.cut) : 0;
                for (const u of US)
                    for (const v of VS) {
                        points.push(u, v, c.at, cut);
                        sizes.push(fly, header, mirror, 0);
                    }
                return { fly, header, mirror, cut };
            });
            expect(silks.at(-1)!.mirror).toBe(-1);
            const got = page
                ? await page.evaluate(runInPage, {
                      vertex: vertex(quality),
                      points,
                      sizes,
                      data: Array.from(data),
                      width: SILK_NETS_PER_ROW * silkNetTexels(net),
                      height: rows,
                  })
                : unavailable;
            if (typeof got === "string") {
                // eslint-disable-next-line no-console -- a skipped check should say why
                console.warn(`silkNetShader.test.ts skipped: ${got}`);
                ctx.skip();
                return;
            }
            const profiles = silkCutProfiles();
            const p = [0, 0, 0];
            const n = [0, 0, 0];
            let k = 0;
            CASES.forEach((c, i) => {
                const { cut, ...size } = silks[i];
                for (const u of US)
                    for (const v of VS) {
                        silkNetPoint(
                            u,
                            v,
                            { ...size, cut: cut ? profiles[cut] : undefined },
                            data,
                            c.at * floats,
                            net,
                            p,
                            n,
                        );
                        const o = k++ * 6;
                        const where = `${c.name}, u ${u}, v ${v}`;
                        expect(
                            Math.hypot(
                                got[o] - p[0],
                                got[o + 1] - p[1],
                                got[o + 2] - p[2],
                            ),
                            where,
                        ).toBeLessThan(1e-3);
                        expect(
                            got[o + 3] * n[0] +
                                got[o + 4] * n[1] +
                                got[o + 5] * n[2],
                            where,
                        ).toBeGreaterThan(0.9986);
                    }
            });
            expect(k).toBe(CASES.length * US.length * VS.length);
        },
    );
});
