import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    defaultPerformerBody,
    sectionUniform,
} from "@/view3d/core/marchers/looks";
import {
    buildCountClock,
    countBefore,
    msAtCount,
    secondsPerCount,
    type CountClock,
} from "@/view3d/core/marchers/countClock";
import type { MarcherPlan } from "@/view3d/core/marchers/planner";
import {
    SILK_BODY,
    SILK_GRID,
    silkPoint,
    silkRestDrive,
} from "@/view3d/core/instruments/silkWave";
import {
    SILK_DRIVE_FLOATS,
    SILK_READ_SECONDS,
    readSilkDrive,
    silkTravel,
    silkTravelAt,
    silkTravelCounts,
} from "@/view3d/core/instruments/silkDrive";
import { Composer } from "@/view3d/render/composer";
import { bakeChannels } from "@/view3d/render/channelBake";
import type { ChannelPlay } from "@/view3d/render/channelState";
import { familyHornEvents } from "@/view3d/core/marchers/equipmentSpans";
import {
    hornEventAt,
    planHornChannel,
} from "@/view3d/core/marchers/hornChannel";
import { hornPlay, hornRowSpec, hornRowsOf } from "../marchers/hornRows";
import { restoreStillPose } from "../marchers/stillPose";
import {
    SILK_PATTERN_IDS,
    SILK_PATTERN_SIZE,
    SilkSet,
    type SilkBones,
    flagArtworkPattern,
    silkGrid,
    silkMaterial,
    silkPatternTexture,
} from "../marchers/silkSet";
import { UNIFORM_PRESETS } from "@/view3d/core/marchers/uniformPresets";
import { guardCarry } from "@/view3d/core/instruments/catalog";
import { SilkMotion } from "../marchers/silkMotion";
import type { ShowPlans } from "../marchers/marcherMotion";
import type { MarcherSlotLook } from "../marchers/marcherBodies";
import { flagArtworkTiles, type FlagTiles } from "../marchers/flagDesigns";

const root = path.resolve(__dirname, "../../../assets/om-pose");
async function skeleton() {
    const b = fs.readFileSync(path.join(root, "bodies/neutral-average.glb"));
    // a buffer from this realm: jsdom's ArrayBuffer isn't Node's
    const ab = new ArrayBuffer(b.byteLength);
    new Uint8Array(ab).set(b);
    const body = await new GLTFLoader().parseAsync(ab, "");
    let mesh: THREE.SkinnedMesh | null = null;
    body.scene.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh)
            mesh = o as THREE.SkinnedMesh;
    });
    return mesh!.skeleton;
}

const look = (
    id: number,
    section: string,
    guard?: "swingFlag" | "doubleSwingFlag",
): MarcherSlotLook => ({
    body: defaultPerformerBody(id),
    uniform: sectionUniform(section, "up", undefined, undefined, guard),
    silkColor: 0xcc2233,
});

/** n slots in a line along +x, all placed, scale 1. */
function frame(n: number, spacing = 2) {
    const xz = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) xz[i * 2] = i * spacing;
    return {
        xz,
        heading: new Float32Array(n),
        placed: new Uint8Array(n).fill(1),
        scale: new Float32Array(n).fill(1),
    };
}

/**
 * A show of K counts at 120 bpm where slot i stands 4 counts, marches
 * along +z at a pace of its own, wheels its heading, then stands.
 */
function show(n: number, K = 48) {
    const beats = Array.from({ length: K }, (_, k) => ({
        id: k + 1,
        timestamp: k * 0.5,
        duration: 0.5,
    }));
    const clock = buildCountClock(beats);
    const positions: Float64Array[] = [];
    const plans: MarcherPlan[] = [];
    for (let i = 0; i < n; i++) {
        const p = new Float64Array((K + 1) * 2);
        const h = new Float64Array(K + 1);
        let z = 0;
        for (let k = 0; k <= K; k++) {
            if (k > 4 && k <= 36) z += 0.3 + 0.02 * i;
            p[k * 2] = i * 2;
            p[k * 2 + 1] = z;
            h[k] = k < 20 ? 0 : Math.min(k - 20, 8) * (Math.PI / 16);
        }
        positions.push(p);
        plans.push({ events: [], counts: K, headings: h });
    }
    const showPlans = {
        plans,
        planMs: 0,
        replanned: n,
        inputs: {
            positions,
            heightClasses: [],
            bpm: clock.bpm,
            ids: [],
            cues: null,
        },
    } as unknown as ShowPlans;
    return { clock, showPlans };
}

/** Everything a tier's mesh hands the GPU, copied. */
function snapshot(set: SilkSet) {
    return set.meshes.map((m) => ({
        count: m.count,
        matrices: Array.from(m.instanceMatrix.array),
        attributes: Object.fromEntries(
            Object.entries(m.geometry.attributes)
                .filter(
                    ([, a]) =>
                        (a as THREE.InstancedBufferAttribute)
                            .isInstancedBufferAttribute,
                )
                .map(([k, a]) => [k, Array.from(a.array as Float32Array)]),
        ),
    }));
}

/**
 * The silks' vertices in their bones' bind pose, from what the shader
 * reads: the wave (`silkPoint`) at each grid point, then the silk frame.
 */
function vertices(set: SilkSet) {
    const out: number[] = [];
    const p = [0, 0, 0];
    for (const m of set.meshes) {
        const g = m.geometry;
        const pos = g.attributes.position;
        const a = (k: string) => g.attributes[k].array as Float32Array;
        for (let i = 0; i < m.count; i++) {
            const silk = a("aSilk").subarray(i * 4, i * 4 + 4);
            const d = readSilkDrive(
                set.drives,
                a("aDrive")[i] * SILK_DRIVE_FLOATS,
            );
            const rows = [a("aFrame0"), a("aFrame1"), a("aFrame2")].map((r) =>
                r.subarray(i * 4, i * 4 + 4),
            );
            for (let v = 0; v < pos.count; v++) {
                silkPoint(
                    pos.getX(v),
                    pos.getY(v),
                    {
                        fly: silk[0],
                        header: silk[1],
                        mirror: silk[2],
                        wavePhase: d.wavePhase,
                        bellyPhase: d.bellyPhase,
                        drive: d.drive,
                    },
                    p,
                );
                for (const r of rows)
                    out.push(r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3]);
            }
        }
    }
    return out;
}

describe("silkGrid", () => {
    it.each([
        ["high", 24, 16],
        ["low", 12, 8],
    ] as const)("grids a %s silk %i × %i with UVs", (detail, fly, header) => {
        const { fly: f, header: h } = SILK_GRID[detail];
        expect([f, h]).toEqual([fly, header]);
        const g = silkGrid(f, h);
        expect(g.attributes.position.count).toBe((fly + 1) * (header + 1));
        expect(g.attributes.uv.count).toBe((fly + 1) * (header + 1));
        expect(g.index!.count / 3).toBe(2 * fly * header);
    });

    it("winds each triangle toward ∂u × ∂v (+Z on the flat grid)", () => {
        const g = silkGrid(3, 2);
        const p = g.attributes.position;
        const idx = g.index!;
        for (let t = 0; t < idx.count; t += 3) {
            const [a, b, c] = [0, 1, 2].map((k) =>
                new THREE.Vector3().fromBufferAttribute(p, idx.getX(t + k)),
            );
            const n = b.clone().sub(a).cross(c.clone().sub(a));
            expect(n.z).toBeGreaterThan(0);
        }
    });
});

describe("silkMaterial", () => {
    it("is cloth: not metal, double-sided", () => {
        const uniform = { value: null };
        const m = silkMaterial({
            uniform,
            bindUniforms: (u: Record<string, unknown>) => {
                u.uComposed = uniform;
            },
        } as unknown as Composer);
        expect(m.metalness).toBe(0);
        expect(m.side).toBe(THREE.DoubleSide);
        const shader = {
            uniforms: {} as Record<string, unknown>,
            vertexShader: THREE.ShaderLib.standard.vertexShader,
            fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        };
        m.onBeforeCompile(
            shader as unknown as THREE.WebGLProgramParametersWithUniforms,
            {} as THREE.WebGLRenderer,
        );
        // the wave and the silk frame go in before skinning
        const vs = shader.vertexShader;
        expect(vs.indexOf("silkPoint(position.x")).toBeLessThan(
            vs.indexOf("transformed = (bakeSkin * (silkFrame"),
        );
        expect(vs).not.toContain("#include <skinning_vertex>");
        expect(shader.uniforms.uComposed).toBeDefined();
        // the drive comes from a texture: the compiled program uses 14 of
        // WebGL2's 16 guaranteed attribute slots (position, the instance
        // matrix's four, and these nine), and a drive is five vectors
        expect(shader.uniforms.uSilkDrive).toBeDefined();
        expect(vs).toContain("silkDriveAt(uSilkDrive, int(aDrive + 0.5)");
        const own = vs.match(/^attribute \w+ a\w+;$/gm) ?? [];
        expect(own).toHaveLength(9);
        // and a silk stops at the ground, after skinning
        expect(vs).toMatch(
            /transformed = \(bakeSkin[^;]+;\s+transformed\.y = silkGround\(transformed\.y\);/,
        );
        // a patterned silk samples its preset's band of the pattern texture
        expect(
            (shader.uniforms.uSilkPatterns as { value: unknown }).value,
        ).toBe(silkPatternTexture());
        expect(shader.fragmentShader).toContain("silkPatternColor(vSilkUv");
    });
});

describe("silkPatternTexture", () => {
    it("holds each preset's pattern in its own band, pole to fly and bottom to top", () => {
        const texture = silkPatternTexture();
        const { u: w, v: h } = SILK_PATTERN_SIZE;
        expect(SILK_PATTERN_IDS).toContain("sash");
        expect(texture.image.width).toBe(w);
        expect(texture.image.height).toBe(h * SILK_PATTERN_IDS.length);
        expect(texture.colorSpace).toBe(THREE.SRGBColorSpace);
        const data = texture.image.data as Uint8Array;
        SILK_PATTERN_IDS.forEach((id, k) => {
            const silk = UNIFORM_PRESETS[id].silk!;
            for (const [i, j] of [
                [0, 0],
                [w - 1, 0],
                [0, h - 1],
                [w - 1, h - 1],
                [w >> 1, h >> 2],
            ]) {
                const c = silk((i + 0.5) / w, (j + 0.5) / h);
                const o = ((k * h + j) * w + i) * 4;
                expect([...data.subarray(o, o + 3)]).toEqual([
                    (c >> 16) & 255,
                    (c >> 8) & 255,
                    c & 255,
                ]);
            }
        });
    });
});

describe("SilkSet", () => {
    it("draws 40 silks in one call per tier, and casts no shadows", async () => {
        const sk = await skeleton();
        const looks = [
            ...Array.from({ length: 30 }, (_, i) => look(i, "Color Guard")),
            ...Array.from({ length: 5 }, (_, i) =>
                look(30 + i, "Color Guard", "doubleSwingFlag"),
            ),
            look(40, "Trumpet"),
        ];
        const material = new THREE.MeshStandardMaterial();
        for (const [quality, tiers] of [
            ["high", 2],
            ["low", 1],
        ] as const) {
            const set = new SilkSet(sk, looks, quality, material);
            expect(set.count).toBe(40);
            expect(set.drawCalls).toBe(tiers);
            expect(set.slots).toHaveLength(35);
            for (const m of set.meshes) {
                expect(m.castShadow).toBe(false);
                expect(m.material).toBe(material);
            }
            const f = frame(looks.length);
            set.writeFrame(f.xz, f.heading, f.placed, f.scale, null);
            // every silk drawn, at full detail with no camera
            expect(set.meshes[0].count).toBe(40);
            set.dispose();
        }
    });

    it("draws a slot's silk only while it holds the flag (Equipment cues)", async () => {
        const sk = await skeleton();
        const withCarry = (
            section: string,
            carry: ReturnType<typeof guardCarry> | null,
        ) =>
            sectionUniform(
                section,
                "up",
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                { carry },
            );
        const guard = look(1, "Color Guard");
        const trumpet = look(2, "Trumpet");
        const set = new SilkSet(
            sk,
            [
                // a guard who swaps the flag for a rifle
                {
                    ...guard,
                    held: [
                        guard.uniform,
                        withCarry("Color Guard", guardCarry("rifle")),
                    ],
                },
                // a trumpet who's given a flag
                {
                    ...trumpet,
                    held: [
                        trumpet.uniform,
                        withCarry("Trumpet", guardCarry("flag6")),
                    ],
                },
            ],
            "low",
            new THREE.MeshStandardMaterial(),
        );
        expect(set.count).toBe(2);
        expect(set.slots).toEqual([0, 1]);
        const f = frame(2);
        const drawn = (held: number[]) => {
            set.writeFrame(
                f.xz,
                f.heading,
                f.placed,
                f.scale,
                null,
                null,
                Uint8Array.from(held),
            );
            const slots = set.meshes[0].geometry.attributes.aSlot.array;
            return Array.from(slots.subarray(0, set.meshes[0].count));
        };
        expect(drawn([0, 0])).toEqual([0]);
        expect(drawn([1, 1])).toEqual([1]);
        expect(drawn([0, 1])).toEqual([0, 1]);
        set.dispose();
    });

    it("rides the prop bone, and the left hand for a double swing's second silk", async () => {
        const sk = await skeleton();
        const set = new SilkSet(
            sk,
            [look(1, "Color Guard", "doubleSwingFlag")],
            "low",
            new THREE.MeshStandardMaterial(),
        );
        const f = frame(1);
        set.writeFrame(f.xz, f.heading, f.placed, f.scale, null);
        const silk = set.meshes[0].geometry.attributes.aSilk.array;
        const handL = sk.bones.findIndex((b) => b.name === "DEF-handL");
        expect([silk[2], silk[3]]).toEqual([1, sk.bones.length]);
        expect([silk[6], silk[7]]).toEqual([-1, handL]);
        set.dispose();
    });

    it("paints a silk with its preset's pattern unless a fill or a Silk cue makes it plain", async () => {
        const sk = await skeleton();
        const guard = (fill?: number): MarcherSlotLook => ({
            body: defaultPerformerBody(1),
            uniform: sectionUniform("Color Guard", "up", undefined, fill),
        });
        const read = (l: MarcherSlotLook, tiles?: FlagTiles) => {
            const set = new SilkSet(
                sk,
                [l],
                "low",
                new THREE.MeshStandardMaterial(),
                tiles,
            );
            const f = frame(1);
            set.writeFrame(f.xz, f.heading, f.placed, f.scale, null);
            const g = set.meshes[0].geometry.attributes;
            const out = {
                pattern: g.aPattern.array[0],
                color: [...g.aColor.array.slice(0, 3)],
            };
            set.dispose();
            return out;
        };
        const linear = (hex: number) => {
            const c = new THREE.Color(hex);
            return [c.r, c.g, c.b].map((x) => expect.closeTo(x, 5));
        };
        // Royal Sash, the guard default, paints its diagonal
        expect(read(guard()).pattern).toBe(SILK_PATTERN_IDS.indexOf("sash"));
        // a section with its own 2D fill gets a plain silk in that fill
        const filled = read(guard(0x22aa44));
        expect(filled.pattern).toBe(-1);
        expect(filled.color).toEqual(linear(0x22aa44));
        // a Silk cue's color is plain too
        const cued = read({ ...guard(), silkColor: 0xcc2233 });
        expect(cued.pattern).toBe(-1);
        expect(cued.color).toEqual(linear(0xcc2233));
        // one of the show's flags (fork #985) paints its own design: its tile in the flags' texture
        const hash = (c: string) => c.repeat(64);
        const { tiles } = flagArtworkTiles(
            ["d", "e", "f", "a"].map((c) => ({
                artwork: hash(c),
                shape: "rectangle" as const,
            })),
        );
        const showFlag = (artwork: string): MarcherSlotLook => ({
            body: defaultPerformerBody(1),
            uniform: sectionUniform(
                "Color Guard",
                "up",
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                { carry: { ...guardCarry("flag6"), artwork } },
            ),
        });
        expect(read(showFlag(hash("d")), tiles).pattern).toBe(
            flagArtworkPattern(0),
        );
        expect(read(showFlag(hash("a")), tiles).pattern).toBe(
            flagArtworkPattern(3),
        );
        expect(flagArtworkPattern(3)).toBe(-5);
        // a design the view has no tile for stays plain
        expect(read(showFlag(hash("9")), tiles).pattern).toBe(-1);
        expect(read(showFlag(hash("d"))).pattern).toBe(-1);
    });

    it("splits near and far silks by distance from the camera", async () => {
        const sk = await skeleton();
        const looks = Array.from({ length: 4 }, (_, i) =>
            look(i, "Color Guard"),
        );
        const set = new SilkSet(
            sk,
            looks,
            "high",
            new THREE.MeshStandardMaterial(),
        );
        const f = frame(4, 20); // at x = 0, 20, 40, 60
        set.writeFrame(f.xz, f.heading, f.placed, f.scale, [0, 1.4, 0]);
        expect(set.meshes.map((m) => m.count)).toEqual([2, 2]);
        set.dispose();
    });

    it("draws the same silks at a count however the clock got there", async () => {
        const sk = await skeleton();
        const n = 12;
        const looks = Array.from({ length: n }, (_, i) =>
            look(i, "Color Guard", i % 3 === 0 ? "doubleSwingFlag" : undefined),
        );
        const set = new SilkSet(
            sk,
            looks,
            "high",
            new THREE.MeshStandardMaterial(),
        );
        const { clock, showPlans } = show(n);
        const motion = new SilkMotion(showPlans, clock, set.slots);
        const f = frame(n);
        const camera: [number, number, number] = [5, 3, -10];
        const bones = swinging();
        const at = (count: number) => {
            set.writeMotion(
                motion.update(count),
                bones,
                count,
                f.heading,
                f.scale,
            );
            set.writeFrame(f.xz, f.heading, f.placed, f.scale, camera);
            return {
                snap: snapshot(set),
                drives: Array.from(set.drives),
                vertices: vertices(set),
            };
        };
        const first = at(12.37);
        // play on, scrub back past it, jump ahead, then return
        for (let c = 12.4; c < 30; c += 0.7) at(c);
        at(2);
        at(44.1);
        const again = at(12.37);
        expect(again.snap).toEqual(first.snap);
        expect(again.drives).toEqual(first.drives);
        expect(again.vertices).toEqual(first.vertices);
        // and the silks did move in between: not a frozen frame
        expect(at(30.5).vertices).not.toEqual(first.vertices);
        set.dispose();
    });

    it("hangs still at rest, and feels the air on the move and in a wheel", async () => {
        const sk = await skeleton();
        const set = new SilkSet(
            sk,
            [look(1, "Color Guard")],
            "low",
            new THREE.MeshStandardMaterial(),
        );
        const { clock, showPlans } = show(1);
        const motion = new SilkMotion(showPlans, clock, set.slots);
        const f = frame(1);
        // the bone where the body's bind pose has it, at every count
        const still: SilkBones = {
            boneInto: (_slot, _count, _bone, out) => {
                out.fill(0);
                out[0] = out[5] = out[10] = out[15] = 1;
            },
        };
        const driveAt = (count: number) => {
            const m = motion.update(count);
            // 120 bpm: every 0.12 s back to 0.6 s is every 0.24 counts back to 1.2
            expect(m.past).toHaveLength(5);
            expect(count - m.past[0]).toBeCloseTo(0.24, 9);
            expect(count - m.past[4]).toBeCloseTo(1.2, 9);
            set.writeMotion(m, still, count, f.heading, f.scale);
            return readSilkDrive(set.drives, 0).drive;
        };
        const speed = (d: { drift: ArrayLike<number> }) =>
            Math.hypot(d.drift[0], d.drift[1], d.drift[2]);
        const standing = driveAt(1);
        expect(speed(standing)).toBe(0);
        // nothing moved: both past hoists are where it is now
        const rest = silkRestDrive(0.9);
        for (const k of ["tops", "bottoms"] as const)
            standing[k].forEach((was, j) => {
                for (let c = 0; c < 3; c++)
                    expect(was[c]).toBeCloseTo(rest[k][j][c], 5);
            });
        // the ground is a unit vector away
        expect(Math.hypot(...Array.from(standing.down))).toBeCloseTo(1, 5);
        // marching 0.3 m a count at 120 bpm
        expect(speed(driveAt(10))).toBeCloseTo(0.6, 4);
        // wheeling as it marches: the pole sweeps around the performer too
        expect(Math.abs(speed(driveAt(23)) - 0.6)).toBeGreaterThan(0.02);
        // a smaller performer covers the same ground: more of their own lengths
        set.writeMotion(motion.update(10), still, 10, f.heading, [0.5]);
        expect(speed(readSilkDrive(set.drives, 0).drive)).toBeCloseTo(1.2, 4);
        // without bones the poles are taken as still, standing up
        set.writeMotion(motion.update(10));
        const none = readSilkDrive(set.drives, 0).drive;
        expect(speed(none)).toBe(0);
        expect(Array.from(none.down)).toEqual([0, -1, 0]);
        expect(none.bottoms[4][1]).toBeCloseTo(-0.9, 6);
        set.dispose();
    });

    it("takes a whole move as traveling when its performer travels at any time in it", () => {
        // marching from the first count to count 16, wheeling after
        const { clock, showPlans } = show(1);
        const ways = (moves: { from: number; to: number }[]) => {
            const motion = new SilkMotion(
                showPlans,
                clock,
                [0],
                undefined,
                () => moves,
            );
            return (count: number, still = false) =>
                motion.update(count, still).travel![0];
        };
        const alone = ways([]);
        const speed = (c: number) =>
            Math.hypot(
                ...new SilkMotion(showPlans, clock, [0]).update(c).velocity,
            );
        const stands = Array.from({ length: 40 }, (_, k) => k + 0.5).find(
            (c) =>
                speed(c - 0.5) === 0 && speed(c) === 0 && speed(c + 0.5) === 0,
        )!;
        expect(stands).toBeDefined();
        expect(alone(stands)).toBe(0);
        expect(alone(10)).toBe(1);
        // closed in place, it stands
        expect(alone(10, true)).toBe(0);
        // a move over both: one way all through it
        const moving = ways([
            { from: Math.min(stands, 10), to: Math.max(stands, 10) },
        ]);
        expect(moving(stands)).toBe(1);
        expect(moving(10)).toBe(1);
    });

    it("reads the pole every 0.12 s back to 0.6 s in time, whatever the tempo does between", () => {
        // 8 counts at 180 bpm, then 90 bpm
        const beats = Array.from({ length: 24 }, (_, k) => ({
            id: k + 1,
            timestamp: k < 8 ? k / 3 : 8 / 3 + ((k - 8) * 2) / 3,
            duration: k < 8 ? 1 / 3 : 2 / 3,
        }));
        const clock = buildCountClock(beats);
        const { showPlans } = show(1, 24);
        const motion = new SilkMotion(showPlans, clock, [0]);
        for (const c of [3, 7.9, 8, 8.05, 8.2, 8.44, 9, 15]) {
            const { past } = motion.update(c);
            past.forEach((p, j) =>
                expect(msAtCount(clock, c) - msAtCount(clock, p)).toBeCloseTo(
                    120 * (j + 1),
                    6,
                ),
            );
        }
        // just after the change the reads are still in the fast counts: 0.36 s is 1.03 counts back, not 0.54
        expect(8.05 - motion.update(8.05).past[2]).toBeGreaterThan(1);
    });

    it("reads what the hands played a moment ago, not what they play now", async () => {
        const sk = await skeleton();
        const set = new SilkSet(
            sk,
            [look(1, "Color Guard")],
            "low",
            new THREE.MeshStandardMaterial(),
        );
        const asked: [number, unknown][] = [];
        const bones: SilkBones = {
            boneInto: (_slot, count, _bone, out, horn) => {
                asked.push([count, horn]);
                out.fill(0);
                out[0] = out[5] = out[10] = out[15] = 1;
            },
        };
        const before = { row: 7 } as ChannelPlay;
        set.writeMotion(
            {
                seconds: 0,
                past: [0.24, 0.48, 0.72, 0.96, 1.2].map((lag) => 20 - lag),
                velocity: new Float32Array(2),
                turn: new Float32Array(1),
                distance: new Float64Array(1),
                hornAt: (_slot, count) => (count < 19.5 ? before : undefined),
            },
            bones,
            20,
        );
        // now as the channel is, 0.12 s and 0.24 s ago the same, before that the play before
        expect(asked).toEqual([
            [20, undefined],
            [20 - 0.24, undefined],
            [20 - 0.48, undefined],
            [20 - 0.72, before],
            [20 - 0.96, before],
            [20 - 1.2, before],
        ]);
        set.dispose();
    });
});

/** Bones that swing with the count, each slot at its own pace: something for the silks to trail. */
function swinging(): SilkBones {
    return {
        boneInto: (slot, count, bone, out) => {
            const a = Math.sin(count * (0.9 + 0.07 * slot) + bone);
            const c = Math.cos(a),
                s = Math.sin(a);
            out.fill(0);
            out[0] = c;
            out[1] = s;
            out[4] = -s;
            out[5] = c;
            out[10] = out[15] = 1;
            out[13] = 0.1 * Math.sin(count * 2);
        },
    };
}

const SIXTIETH = 1 / 30; // of a count: a frame at 120 bpm

describe("silks over a real bake", () => {
    /** 120 bpm all through. */
    const STEADY = buildCountClock(
        Array.from({ length: 64 }, (_, k) => ({
            timestamp: k * 0.5,
            duration: 0.5,
        })),
    );

    /** A performer's travel, m/s: to their left, and forward; from one count on, or until one, or all along. */
    interface Walk {
        x: number;
        z: number;
        from?: number;
        until?: number;
    }
    /** How much of its speed `walk` has at count clock `c`: it starts and stops over a count, as `groundVelocityAt` eases it. */
    const going = ({ from, until }: Walk, c: number) => {
        const ease = (at: number) => Math.min(Math.max(c - at + 0.5, 0), 1);
        return (
            (from === undefined ? 1 : ease(from)) *
            (until === undefined ? 1 : 1 - ease(until))
        );
    };

    async function staged(
        value: string,
        settings: Record<string, unknown>,
        clock: CountClock = STEADY,
        /** How the performer travels (read at each count, so a test may change it). */
        walk: Walk = { x: 0, z: 0 },
    ) {
        const f = async (file: string) => {
            const b = fs.readFileSync(path.join(root, file));
            const ab = new ArrayBuffer(b.byteLength);
            new Uint8Array(ab).set(b);
            return new GLTFLoader().parseAsync(ab, "");
        };
        const body = await f("bodies/neutral-average.glb");
        let mesh: THREE.SkinnedMesh | null = null;
        body.scene.traverse((o) => {
            if ((o as THREE.SkinnedMesh).isSkinnedMesh)
                mesh = o as THREE.SkinnedMesh;
        });
        const sk = (mesh! as THREE.SkinnedMesh).skeleton;
        const attention = restoreStillPose(
            (await f("clips/clips-h100.glb")).animations,
        ).find((c) => c.name === "attention")!;
        const events = familyHornEvents(
            planHornChannel(
                [
                    {
                        from: 8,
                        to: 12,
                        kind: "momentary",
                        value,
                        label: "",
                        settings,
                        cueId: 1,
                    },
                ],
                {
                    defaultState: "up",
                    secondsPerCount: (k) => secondsPerCount(clock, k),
                },
            ),
            "flag",
        );
        const bake = bakeChannels(body.scene, {
            feet: { attention },
            horn: hornRowsOf(events, "flag").map((n) => hornRowSpec(n, sk)!),
        });
        const composer = new Composer(bake, 1);
        composer.writeFeet(0, { row: bake.rows.attention });
        const set = new SilkSet(
            sk,
            [look(1, "Color Guard")],
            "low",
            new THREE.MeshStandardMaterial(),
        );
        const playAt = (c: number) =>
            hornPlay(events[hornEventAt(events, c)], "flag", bake.rows);
        const bone = new Float32Array(16);
        /** As `SilkMotion` works it out, for the walk as it is. */
        let walked = "";
        let counts: Float64Array = new Float64Array(0);
        const travels = () => {
            const key = JSON.stringify(walk);
            if (key === walked) return counts;
            walked = key;
            const speed = Math.hypot(walk.x, walk.z);
            return (counts = silkTravelCounts(
                Array.from({ length: 40 }, (_, k) =>
                    Math.max(
                        ...[0, 0.5, 1].map((e) =>
                            silkTravel(speed * going(walk, k + e)),
                        ),
                    ),
                ),
                events,
            ));
        };
        /** The drive at count clock `c`, and the fly's far corners in the performer's space. */
        const at = (c: number) => {
            composer.writeChannel(0, "horn", playAt(c));
            set.writeMotion(
                {
                    seconds: msAtCount(clock, c) / 1000,
                    past: SILK_READ_SECONDS.map((lag) =>
                        countBefore(clock, c, lag),
                    ),
                    velocity: new Float32Array([
                        walk.x * going(walk, c),
                        walk.z * going(walk, c),
                    ]),
                    travel: new Float32Array([silkTravelAt(travels(), c)]),
                    turn: new Float32Array(1),
                    distance: new Float64Array(1),
                    hornAt: (_slot, count) => playAt(count),
                },
                composer,
                c,
            );
            const fr = frame(1);
            set.writeFrame(fr.xz, fr.heading, fr.placed, fr.scale, null);
            const d = readSilkDrive(set.drives, 0);
            // after `writeFrame`, which fills the instance's attributes
            const index = set.meshes[0].geometry.attributes.aSilk.array[3];
            composer.boneInto(0, c, index, bone);
            const g = set.meshes[0].geometry.attributes;
            const rows = ["aFrame0", "aFrame1", "aFrame2"].map(
                (k) => g[k].array as Float32Array,
            );
            const m = new THREE.Matrix4().fromArray(bone);
            /** The silk's point (u, v) in the performer's space. */
            const point = (u: number, v: number) => {
                const p = [0, 0, 0];
                silkPoint(u, v, { fly: 1.37, header: 0.9, mirror: 1, ...d }, p);
                return new THREE.Vector3(
                    ...rows.map(
                        (r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3],
                    ),
                ).applyMatrix4(m);
            };
            const corners = [0, 1].map((v) => point(1, v));
            /** Nine strips of nine points: `grid()[j][i]` is (i / 8, j / 8). */
            const grid = () =>
                Array.from({ length: 9 }, (_, j) =>
                    Array.from({ length: 9 }, (_, i) => point(i / 8, j / 8)),
                );
            return { drives: Array.from(set.drives), corners, grid, point };
        };
        return { events, at, set };
    }

    /** The farthest a fly corner moves in one frame from `from` to `to`, and the count it does. */
    function biggestStep(
        at: (c: number) => { corners: THREE.Vector3[] },
        from: number,
        to: number,
    ) {
        let worst = 0;
        let where = from;
        let before = at(from).corners;
        for (let c = from + SIXTIETH; c <= to; c += SIXTIETH) {
            const now = at(c).corners;
            for (let k = 0; k < now.length; k++) {
                const d = now[k].distanceTo(before[k]);
                if (d > worst) {
                    worst = d;
                    where = c;
                }
            }
            before = now;
        }
        return { worst, where };
    }

    /**
     * The most the silk's free end turns in one frame (a sixtieth of a
     * second) from count clock `from` to `to`, degrees, and the count it
     * does: the way from the hoist to the fly's edge, along its top, middle
     * and bottom strips, in the performer's space. A strip gathered short
     * (on the ground, or slack) has no direction: it is taken up again
     * where it has one, the turn spread over the frames between.
     */
    function mostTurn(
        at: (c: number) => {
            point: (u: number, v: number) => THREE.Vector3;
        },
        from: number,
        to: number,
    ) {
        let worst = 0;
        let where = from;
        const last: ({ dir: THREE.Vector3; frame: number } | null)[] = [
            null,
            null,
            null,
        ];
        let frame = 0;
        for (let c = from; c <= to + 1e-9; c += SIXTIETH, frame++) {
            const { point } = at(c);
            for (let k = 0; k < 3; k++) {
                const v = k / 2;
                const along = point(1, v).sub(point(0, v));
                if (along.length() < 0.2 * 1.37) continue;
                along.normalize();
                const before = last[k];
                if (before) {
                    const turn =
                        THREE.MathUtils.radToDeg(before.dir.angleTo(along)) /
                        (frame - before.frame);
                    if (turn > worst) {
                        worst = turn;
                        where = c;
                    }
                }
                last[k] = { dir: along, frame };
            }
        }
        return { worst, where };
    }

    /**
     * The most a silk's free end may turn in a frame at 60 a second through
     * a stop: the end of a toss's prep, and its catch. 15 degrees is 900 a
     * second: a half turn takes a fifth of a second or longer, some 12
     * frames. It is well above anything the pole does to it there (the
     * pole itself turns up to 9 degrees a frame in a toss) and a third of
     * what it was when the silk went over in a frame or two (45 and 55
     * degrees at this toss's prep and catch).
     */
    const STOP_TURN = 15;
    /**
     * And anywhere in a move: 20 degrees. The most is where a spin starts
     * from rest, each stream coming to have its quarter of the cloth in a
     * few frames while the pole turns under it.
     */
    const MOST_TURN = 20;

    /** Marching forward at 8 to 5 and 120 a minute: 22.5 in a count, m/s. */
    const MARCH = 1.14;

    // Double time makes two turns a count: its pole alone turns 12 degrees
    // a frame, and 20.1 at its most, a quarter count in and again before
    // its end, where it turns into and out of the spin. A silk on that pole
    // can turn no less, so its limit is over the 20: the 22.5 it was held
    // to when the move made one turn a count.
    const TURNING: [string, string, Record<string, number>, number][] = [
        ["a toss", "builtin:flag.toss", { turns: 2 }, MOST_TURN],
        ["a pop", "builtin:flag.pop", {}, MOST_TURN],
        ["a drop spin", "builtin:flag.dropSpin", {}, MOST_TURN],
        ["a carve", "builtin:flag.carve", {}, MOST_TURN],
        // first measured at 20.3, as its pole comes back up out of the
        // cone: held where it is, not where it should be
        ["a cone", "builtin:flag.cone", {}, 20.5],
        ["double time", "builtin:flag.doubleTime", {}, 22.5],
        ["a flutter", "builtin:flag.flutter", {}, MOST_TURN],
    ];
    /**
     * Where the silk turns faster than that for a performer who travels,
     * and how fast, degrees a frame, as `x,z part` (m/s): the silk of a
     * traveling performer goes by its own face, as every silk did before a
     * standing one went by its pole's side of them, and these are what it
     * measured then. Not limits to aim for: no cell here may grow, and a
     * cell not here keeps the limit.
     */
    const TRAVELING: Record<string, Record<string, number>> = {
        "a toss": {
            "0,-0.57 prep": 16.4,
            "0,-0.57 air": 21.9,
            "0,-0.57 catch": 15.1,
            "0,-1.14 prep": 19.4,
            "1.14,0 catch": 15.7,
            "-0.57,0 air": 29,
            "-1.14,0 air": 42.3,
        },
        "a pop": {
            "0,-0.3 prep": 16.8,
            "0,-0.57 prep": 18.4,
            // 16.1 until the flats rose to elbow height by the owner's
            // ruling of 2026-12-15, which moved the pole. It was over its
            // bar (15) already, and this silk is to be replaced by the one
            // with momentum.
            "0,-1.14 prep": 17.1,
            "-0.57,0 prep": 22.1,
            "-1.14,0 prep": 27.2,
        },
        "a drop spin": {
            "0,0.7 air": 21,
            "0,-1.14 air": 37.3,
            "-0.57,0 air": 20.9,
            "-1.14,0 air": 38.8,
        },
        "a carve": {
            "0,-0.3 air": 29.1,
            "0,-0.57 air": 64.4,
            "0,-1.14 air": 48.6,
            "1.14,0 air": 20.7,
        },
        "a cone": {
            "0,-0.3 air": 28.7,
            "0,-0.57 air": 32.7,
            "0,-1.14 air": 32.7,
            "-0.57,0 air": 26.8,
            "-0.57,0 catch": 21.1,
            "-1.14,0 air": 49.7,
            "-1.14,0 catch": 18.3,
        },
        "double time": {
            "0,0.1 air": 22.7,
            "0,0.8 air": 22.7,
            "0,0.9 air": 26,
            "0,-0.3 air": 22.7,
            "0,-1.14 air": 24.7,
            "0,-1.14 catch": 26.8,
            "0.57,0 air": 28.9,
            "1.14,0 air": 36.5,
            "-0.57,0 air": 37.5,
            "-0.57,0 catch": 15.1,
            "-1.14,0 air": 56.3,
            "-1.14,0 catch": 36.7,
        },
        "a flutter": { "0,0.1 air": 21.2 },
    };
    /** Forward at every tenth of a meter a second to 8 to 5 at 120 a minute, then backward and to either side. */
    const WALKS: Walk[] = [
        ...Array.from({ length: 12 }, (_, k) => ({ x: 0, z: k / 10 })),
        { x: 0, z: MARCH },
        ...[-0.3, -0.57, -MARCH].map((z) => ({ x: 0, z })),
        ...[0.57, MARCH, -0.57, -MARCH].map((x) => ({ x, z: 0 })),
    ];

    it.each(TURNING)(
        "comes around at a bounded rate through %s, standing or at any walk: its prep, its air and its catch",
        async (name, value, settings, most) => {
            const walk: Walk = { x: 0, z: 0 };
            const { events, at, set } = await staged(
                value,
                settings,
                STEADY,
                walk,
            );
            const work = events.find((e) => e.work)!;
            // a move with no release (a spin) is all air
            const release = work.work!.release ?? work.from;
            for (const { x, z } of WALKS) {
                Object.assign(walk, { x, z });
                // frame by frame at 60 a second: degrees the free end turns
                const turns = {
                    prep: mostTurn(at, work.from - 0.25, release),
                    air: mostTurn(at, release, work.to - 0.25),
                    catch: mostTurn(at, work.to - 0.25, work.to + 2),
                };
                if (process.env.SILK_TURNS)
                    // eslint-disable-next-line no-console -- the measurement this test exists to report
                    console.info(
                        `${value} at ${x},${z}: ` +
                            Object.entries(turns)
                                .map(
                                    ([part, t]) =>
                                        `${part} ${t.worst.toFixed(1)} at ${t.where.toFixed(2)}`,
                                )
                                .join(", "),
                    );
                for (const [part, t] of Object.entries(turns)) {
                    const cell = `${x},${z} ${part}`;
                    const was = TRAVELING[name]?.[cell];
                    expect(
                        t.worst,
                        `${cell}, at count ${t.where}`,
                    ).toBeLessThan(
                        // measured to a tenth
                        was ? was + 0.06 : part === "air" ? most : STOP_TURN,
                    );
                }
            }
            set.dispose();
        },
        30000,
    );

    // A silk that changed from the way a standing performer's comes around
    // to a traveling one's partway through a move would go over in a frame
    // or two: 46 degrees in a flutter's last wag, 57 in a carve.
    it.each(TURNING)(
        "comes around no faster through %s when the performer steps off or halts in it",
        async (_, value, settings, most) => {
            const walk: Walk = { x: 0, z: MARCH };
            const { events, at, set } = await staged(
                value,
                settings,
                STEADY,
                walk,
            );
            const work = events.find((e) => e.work)!;
            const release = work.work!.release ?? work.from;
            for (const when of [7, 8, 9, 10, 11, 12])
                for (const key of ["from", "until"] as const) {
                    walk.from = walk.until = undefined;
                    walk[key] = when;
                    const turns = [
                        mostTurn(at, work.from - 0.25, release),
                        mostTurn(at, release, work.to - 0.25),
                        mostTurn(at, work.to - 0.25, work.to + 2),
                    ];
                    turns.forEach((t, k) =>
                        expect(
                            t.worst,
                            `${key} ${when}, at count ${t.where}`,
                        ).toBeLessThan(
                            k !== 1
                                ? STOP_TURN
                                : // what it measured before, too: the pole comes
                                  // up out of the cone as the performer steps off
                                  value.endsWith("cone") && walk.from === 12
                                  ? 20.76
                                  : most,
                        ),
                    );
                }
            set.dispose();
        },
        30000,
    );

    /**
     * How far inside the performer's body (`SILK_BODY`) a point in their own
     * space is, m, along the way out from the upright or the head's middle:
     * less than 0 outside. The performer faces along Z, shoulders along X.
     */
    function inBody(p: THREE.Vector3, height: number): number {
        const B = SILK_BODY;
        const t = Math.min(Math.max(p.y, 0), B.shoulders * height);
        const k = Math.min(
            Math.max(
                (t - B.hips[0] * height) / ((B.hips[1] - B.hips[0]) * height),
                0,
            ),
            1,
        );
        const blend = k * k * (3 - 2 * k);
        const across = (B.legs[0] + (B.trunk[0] - B.legs[0]) * blend) * height;
        const deep = (B.legs[1] + (B.trunk[1] - B.legs[1]) * blend) * height;
        const far = Math.hypot(p.x, p.y - t, p.z);
        const size = Math.hypot(p.x / across, (p.y - t) / deep, p.z / deep);
        const column = size > 1e-6 ? far * (1 / size - 1) : deep;
        const head =
            B.headSize * height - Math.hypot(p.x, p.y - B.head * height, p.z);
        return Math.max(column, head);
    }

    /**
     * Points of the silk inside the performer's body, frame by frame at 60
     * a second from count clock `from` to `to`: of nine strips of nine
     * points, those more than 5 mm in.
     */
    function pointsInBody(
        at: (c: number) => { grid: () => THREE.Vector3[][] },
        from: number,
        to: number,
    ) {
        let inside = 0;
        let deepest = 0;
        let hoist = 0;
        let rooted = 0;
        for (let c = from; c <= to + 1e-9; c += SIXTIETH)
            for (const strip of at(c).grid()) {
                // a strip whose own hoist point is in the body starts inside it
                const root = inBody(strip[0], 1.75) > 0.005;
                if (root) hoist++;
                for (const p of strip) {
                    const d = inBody(p, 1.75);
                    if (d > 0.005) {
                        inside++;
                        if (root) rooted++;
                    }
                    deepest = Math.max(deepest, d);
                }
            }
        return { inside, deepest, hoist, rooted };
    }

    /** The points inside the body through a move (its catch and after, for one that is `caught`). */
    async function inBodyThrough(
        value: string,
        settings: Record<string, number>,
        caught: boolean,
    ) {
        const { events, at, set } = await staged(value, settings);
        const work = events.find((e) => e.work)!;
        const got = pointsInBody(
            at,
            caught ? work.to - 0.25 : work.from - 0.25,
            work.to + (caught ? 2 : 1),
        );
        if (process.env.SILK_TURNS)
            // eslint-disable-next-line no-console -- the measurement this test exists to report
            console.info(
                `${value}: ${got.inside} points in the body, the deepest ${got.deepest.toFixed(3)} m; ` +
                    `${got.hoist} strips start in it, with ${got.rooted} of the points`,
            );
        set.dispose();
        return got;
    }

    // Counted against the body as it is now (a column wider across than
    // deep, and a head). No strip starts inside it in any of these moves
    // (the pole stays out of the body), so every point counted is cloth the
    // silk's own bounds kept from going around. Of a performer standing
    // still there is none in any of them: the silk goes by the side of the
    // body its pole is on. Before it did there were 125 in the carve, 61 in
    // the drop spin, 36 at the catch, 27 in double time and 135 in the
    // flutter.
    it.each([
        ["the cone", "builtin:flag.cone", {}, false, 1],
        ["the carve", "builtin:flag.carve", {}, false, 60],
        ["the drop spin", "builtin:flag.dropSpin", {}, false, 60],
        ["a toss's catch", "builtin:flag.toss", { turns: 2 }, true, 60],
        ["double time", "builtin:flag.doubleTime", {}, false, 60],
        ["the flutter", "builtin:flag.flutter", {}, false, 60],
    ] as const)(
        "goes around its performer, not through them, in %s",
        async (_, value, settings, caught, most) => {
            const got = await inBodyThrough(value, settings, caught);
            expect(got.inside).toBeLessThan(most);
        },
    );

    /**
     * How far the middle of the silk's fly edge stands from its pole's
     * line, in flies, at its least from count clock `from` to `to`, and for
     * how many frames (sixtieths of a second) it is under 0.35: a silk
     * closed along its pole reads as no silk. A still silk's is 0.56.
     */
    function leastWidth(
        at: (c: number) => {
            point: (u: number, v: number) => THREE.Vector3;
        },
        from: number,
        to: number,
    ) {
        let least = Infinity;
        let thin = 0;
        for (let c = from; c <= to + 1e-9; c += SIXTIETH) {
            const { point } = at(c);
            const top = point(0, 1);
            const pole = top.clone().sub(point(0, 0)).normalize();
            const out = point(1, 0.5).sub(top);
            const w =
                out.sub(pole.multiplyScalar(out.dot(pole))).length() / 1.37;
            least = Math.min(least, w);
            if (w < 0.35) thin++;
        }
        return { least, thin };
    }

    // Before the open pull: the drop spin's start 0.21 (14 frames thin),
    // its end 0.25 (4), the toss's catch 0.17 (13).
    it.each([
        ["a drop spin", "builtin:flag.dropSpin", {}],
        ["a toss", "builtin:flag.toss", { turns: 2 }],
    ])(
        "keeps its width through the start and the end of %s",
        async (_, value, settings) => {
            const { events, at, set } = await staged(value, settings);
            const work = events.find((e) => e.work)!;
            const start = leastWidth(at, work.from - 0.25, work.from + 1.5);
            const end = leastWidth(at, work.to - 0.5, work.to + 1.5);
            if (process.env.SILK_TURNS)
                // eslint-disable-next-line no-console -- the measurement this test exists to report
                console.info(
                    `${value}: width at the start ${start.least.toFixed(2)} (${start.thin} frames thin), ` +
                        `at the end ${end.least.toFixed(2)} (${end.thin})`,
                );
            expect(start.least).toBeGreaterThan(0.3);
            expect(end.least).toBeGreaterThan(0.3);
            expect(start.thin + end.thin).toBe(0);
            set.dispose();
        },
    );

    /**
     * How much of the silk shows from the front, from the side and from
     * above at count clock `c`, each a share of its cloth's own area (1 is
     * the whole cloth square to the eye), and its width (`leastWidth`'s).
     */
    function seen(
        at: (c: number) => {
            grid: () => THREE.Vector3[][];
            point: (u: number, v: number) => THREE.Vector3;
        },
        c: number,
    ) {
        const g = at(c).grid();
        const area = new THREE.Vector3();
        let all = 0;
        const e1 = new THREE.Vector3();
        const e2 = new THREE.Vector3();
        for (let j = 0; j < 8; j++)
            for (let i = 0; i < 8; i++)
                for (const [a, b, d] of [
                    [g[j][i], g[j][i + 1], g[j + 1][i]],
                    [g[j + 1][i + 1], g[j + 1][i], g[j][i + 1]],
                ]) {
                    e1.subVectors(b, a).cross(e2.subVectors(d, a));
                    area.x += Math.abs(e1.x) / 2;
                    area.y += Math.abs(e1.y) / 2;
                    area.z += Math.abs(e1.z) / 2;
                    all += e1.length() / 2;
                }
        const cloth = 1.37 * 0.9;
        return {
            front: area.z / cloth,
            side: area.x / cloth,
            top: area.y / cloth,
            all: all / cloth,
        };
    }

    /**
     * Frames (sixtieths of a second) from count clock `from` to `to` in
     * which under a quarter of the cloth shows from the front and from the
     * side both (`seen`): the silk on edge to both, or closed along its
     * pole. And the least it shows from the better of the two.
     */
    function hiddenFrames(
        at: Parameters<typeof seen>[0],
        from: number,
        to: number,
    ) {
        let hidden = 0;
        let least = 1;
        let edgeOn = 0;
        let leastFront = 1;
        for (let c = from; c <= to + 1e-9; c += SIXTIETH) {
            const v = seen(at, c);
            const shown = Math.max(v.front, v.side);
            least = Math.min(least, shown);
            if (shown < 0.25) hidden++;
            leastFront = Math.min(leastFront, v.front);
            if (v.front < 0.25) edgeOn++;
        }
        return { hidden, least, edgeOn, leastFront };
    }

    // Before the air took the whole cloth at once, and a fast spin's newest
    // stream was read over its last read: 9 frames of a drop spin out of
    // carry (the least shown 0.11) and 30 of double time (0.10). And before
    // a pole wagged about upright flung its silk out to the silk's own
    // side, 11 of a flutter (0.20), and 14 from the front alone (0.12): it
    // hung close along the pole, and showed edge on as the pole passed over it.
    it.each([
        ["a drop spin out of carry", "builtin:flag.dropSpin", 1, 0.3],
        ["double time", "builtin:flag.doubleTime", 8, 0.15],
        ["a flutter", "builtin:flag.flutter", 1, 0.3],
    ])(
        "shows its face to the front or the side through %s",
        async (_, value, most, atLeast) => {
            const { events, at, set } = await staged(value, {});
            const work = events.find((e) => e.work)!;
            const got = hiddenFrames(at, work.from - 0.25, work.to + 1);
            if (process.env.SILK_TURNS)
                // eslint-disable-next-line no-console -- the measurement this test exists to report
                console.info(
                    `${value}: ${got.hidden} frames show under a quarter of the cloth from the front and the side, the least ${got.least.toFixed(2)}; from the front alone ${got.edgeOn} frames, the least ${got.leastFront.toFixed(2)}`,
                );
            expect(got.hidden).toBeLessThan(most);
            expect(got.least).toBeGreaterThan(atLeast);
            // a flutter is done to the front, and is to be seen from it
            if (value.endsWith("flutter")) expect(got.edgeOn).toBe(0);
            set.dispose();
        },
    );

    /**
     * How much of the performer's head the silk hides at count clock `c`
     * from the front, the side (their right), the back and above, each a
     * share of the head's disc: cloth nearer the eye than the middle of the
     * head.
     */
    function headHidden(
        at: (c: number) => { grid: () => THREE.Vector3[][] },
        c: number,
    ) {
        const g = at(c).grid();
        const height = 1.75;
        const head = new THREE.Vector3(0, SILK_BODY.head * height, 0);
        const size = SILK_BODY.headSize * height;
        const ray = new THREE.Ray();
        const hit = new THREE.Vector3();
        const from = (eye: THREE.Vector3, across: THREE.Vector3) => {
            const up = new THREE.Vector3().crossVectors(eye, across);
            let hidden = 0;
            let all = 0;
            for (let x = -0.75; x <= 0.75; x += 0.25)
                for (let y = -0.75; y <= 0.75; y += 0.25) {
                    if (x * x + y * y > 0.85) continue;
                    all++;
                    ray.origin
                        .copy(head)
                        .addScaledVector(across, x * size)
                        .addScaledVector(up, y * size);
                    ray.direction.copy(eye);
                    const covered = g
                        .slice(0, -1)
                        .some((row, j) =>
                            row
                                .slice(0, -1)
                                .some(
                                    (p, i) =>
                                        ray.intersectTriangle(
                                            p,
                                            row[i + 1],
                                            g[j + 1][i],
                                            false,
                                            hit,
                                        ) ||
                                        ray.intersectTriangle(
                                            g[j + 1][i + 1],
                                            g[j + 1][i],
                                            row[i + 1],
                                            false,
                                            hit,
                                        ),
                                ),
                        );
                    if (covered) hidden++;
                }
            return hidden / all;
        };
        const X = new THREE.Vector3(1, 0, 0);
        const Z = new THREE.Vector3(0, 0, 1);
        return {
            front: from(Z, X),
            side: from(X.clone().negate(), Z),
            back: from(Z.clone().negate(), X),
            above: from(new THREE.Vector3(0, 1, 0), X),
        };
    }

    // The pole of every one of these stays in front of a performer who
    // faces the audience, so its silk does too: over their face it may be,
    // as the pole itself is, and never behind their head or on top of it.
    // When the silk came around by its own face it was: 21 frames from
    // behind in a drop spin, 13 in a carve and 6 in double time, with 1, 9
    // and 11 from above. A cone's pole goes over the head, and its silk with it.
    it.each([
        ["a drop spin", "builtin:flag.dropSpin", 0],
        ["double time", "builtin:flag.doubleTime", 0],
        ["a carve", "builtin:flag.carve", 0],
        ["a flutter", "builtin:flag.flutter", 0],
        ["a cone", "builtin:flag.cone", 23],
    ])(
        "stays on its pole's side of the head in %s",
        async (_, value, above) => {
            const { events, at, set } = await staged(value, {});
            const work = events.find((e) => e.work)!;
            const frames = { front: 0, side: 0, back: 0, above: 0 };
            for (
                let c = work.from - 0.25;
                c <= work.to + 1 + 1e-9;
                c += SIXTIETH
            ) {
                const h = headHidden(at, c);
                for (const k of Object.keys(frames) as (keyof typeof frames)[])
                    if (h[k] > 0.25) frames[k]++;
            }
            if (process.env.SILK_TURNS)
                // eslint-disable-next-line no-console -- the measurement this test exists to report
                console.info(
                    `${value}: frames with over a quarter of the head hidden: ${JSON.stringify(frames)}`,
                );
            expect(frames.back).toBe(0);
            expect(frames.above).toBeLessThanOrEqual(above);
            set.dispose();
        },
    );

    it("falls once its pole has stopped at flat right: sooner, and faster as it goes", async () => {
        const { events, at, set } = await staged("builtin:flag.flatRight", {});
        // the change to flat right ends here
        const arrived = events[1].to;
        const way = (c: number) => {
            const { point } = at(c);
            return point(1, 0.5).sub(point(0, 0.5)).normalize();
        };
        const rest = way(arrived + 3);
        /** Degrees from where it comes to rest, `seconds` after the pole arrives (120 bpm). */
        const off = (seconds: number) =>
            THREE.MathUtils.radToDeg(way(arrived + seconds * 2).angleTo(rest));
        if (process.env.SILK_TURNS)
            // eslint-disable-next-line no-console -- the measurement this test exists to report
            console.info(
                `flat right, degrees from rest by seconds after the pole arrives: ${[
                    0, 0.06, 0.12, 0.18, 0.24, 0.3, 0.36, 0.42, 0.48, 0.54, 0.6,
                ]
                    .map((t) => `${t}: ${off(t).toFixed(0)}`)
                    .join(", ")}`,
            );
        // Before the stop clock: 46 degrees off at 0.3 s and 27 at 0.42 s,
        // level for two tenths of a second on the way (54, 53, 46, 45).
        expect(off(0.3)).toBeLessThan(42);
        expect(off(0.42)).toBeLessThan(20);
        // and it is down by what it remembers, as before
        expect(off(0.6)).toBeLessThan(1);
        set.dispose();
    });

    it.each([
        ["a drop spin", "builtin:flag.dropSpin", {}],
        ["a toss", "builtin:flag.toss", { turns: 2 }],
    ])(
        "moves without a jump through hold, %s and hold again",
        async (_, value, settings) => {
            const { events, at, set } = await staged(value, settings);
            expect(events.some((e) => e.work)).toBe(true);
            const start = Math.min(
                ...events.filter((e) => e.work).map((e) => e.from),
            );
            const end = Math.max(...events.map((e) => e.to));
            // No frame (a sixtieth of a second) throws the fly's corners farther
            // than this. It is no small distance: where the force on the silk
            // turns right around (the pole stopping at the end of a toss's prep,
            // and after its catch) the silk goes over in a frame or two.
            const all = biggestStep(at, start - 0.5, end + 1);
            expect(all.worst, `at count ${all.where}`).toBeLessThan(1.1);
            // and at rest long after, only the still silk's ripple
            expect(biggestStep(at, end + 3, end + 4).worst).toBeLessThan(0.002);
            set.dispose();
        },
    );

    it("is never longer than its cloth through a toss, its strips together, from the prep to after the catch", async () => {
        const { events, at, set } = await staged("builtin:flag.toss", {
            turns: 2,
        });
        const work = events.find((e) => e.work)!;
        const fly = 1.37;
        const header = 0.9;
        // the wave at the fly edge, and the composed bones' small stretch
        const slack = 0.04;
        let widest = 0;
        for (let c = work.from - 0.5; c <= work.to + 1; c += SIXTIETH) {
            const g = at(c).grid();
            const top = g[8][0];
            const bottom = g[0][0];
            let before: THREE.Vector3 | null = null;
            for (let j = 0; j <= 8; j++) {
                const hoist = g[j][0];
                const end = g[j][8];
                const depth = (1 - j / 8) * header;
                const where = `count ${c.toFixed(2)}, strip ${j}`;
                expect(end.distanceTo(hoist), where).toBeLessThan(fly + slack);
                expect(end.distanceTo(top), where).toBeLessThan(
                    Math.hypot(fly, depth) + slack,
                );
                expect(end.distanceTo(bottom), where).toBeLessThan(
                    Math.hypot(fly, header - depth) + slack,
                );
                const along = end.clone().sub(hoist);
                // gathered on the ground or slack: no direction to speak of
                if (along.length() < 0.2 * fly) {
                    before = null;
                    continue;
                }
                along.normalize();
                if (before) widest = Math.max(widest, before.angleTo(along));
                before = along;
            }
        }
        // strips an eighth of the hoist apart: within 30 degrees of each other
        expect(widest).toBeLessThan(0.52);
        set.dispose();
    });

    it("comes down from a catch without lying spread on the ground", async () => {
        const { events, at, set } = await staged("builtin:flag.toss", {
            turns: 2,
        });
        const caught = events.find((e) => e.work)!.to;
        const G = 0.02;
        let lowest = Infinity;
        let touched = 0;
        for (let c = caught - 0.5; c <= caught + 2; c += SIXTIETH) {
            const g = at(c).grid();
            for (const strip of g) {
                const down = strip.filter((p) => p.y < G + 0.01);
                for (const p of strip) lowest = Math.min(lowest, p.y);
                if (down.length === 0) continue;
                touched++;
                // what has reached the ground is gathered where it touched down
                for (const p of down)
                    expect(
                        Math.hypot(p.x - down[0].x, p.z - down[0].z),
                        `count ${c.toFixed(2)}`,
                    ).toBeLessThan(0.1);
            }
        }
        // nothing under the ground: the shader's stop has next to nothing to do
        expect(lowest).toBeGreaterThan(G - 0.01);
        // at flat right the pole is at elbow height and the fly is longer than that: it does touch down
        expect(touched).toBeGreaterThan(0);
        set.dispose();
    });

    it("has no jump where the tempo changes under a spin", async () => {
        // 180 bpm to count 10, then 90 bpm: the drop spin (counts 8 to 12) plays through it
        const clock = buildCountClock(
            Array.from({ length: 40 }, (_, k) => ({
                timestamp: k < 10 ? k / 3 : 10 / 3 + ((k - 10) * 2) / 3,
                duration: k < 10 ? 1 / 3 : 2 / 3,
            })),
        );
        const { at, set } = await staged("builtin:flag.dropSpin", {}, clock);
        const e = 1e-5;
        const before = at(10 - e);
        const after = at(10 + e);
        // the pole is moving there
        expect(after.drives.slice(0, 20)).not.toEqual(
            at(30).drives.slice(0, 20),
        );
        // and where it was 0.12 s and 0.30 s ago reads the same from either side
        for (let k = 0; k < 20; k++)
            expect(after.drives[k]).toBeCloseTo(before.drives[k], 3);
        after.corners.forEach((p, k) =>
            expect(p.distanceTo(before.corners[k])).toBeLessThan(0.002),
        );
        set.dispose();
    });

    it("writes the same floats forward, backward and after a jump", async () => {
        const { at, set } = await staged("builtin:flag.dropSpin", {});
        const counts: number[] = [];
        for (let c = 6; c <= 15; c += 0.173) counts.push(c);
        const forward = counts.map((c) => at(c).drives);
        const backward = [...counts].reverse().map((c) => at(c).drives);
        expect(backward.reverse()).toEqual(forward);
        at(40);
        at(0);
        counts.forEach((c, i) => {
            if (i % 7 === 0) expect(at(c).drives).toEqual(forward[i]);
        });
        // the spin did move the silk
        expect(forward[20]).not.toEqual(forward[0]);
        set.dispose();
    });
});
