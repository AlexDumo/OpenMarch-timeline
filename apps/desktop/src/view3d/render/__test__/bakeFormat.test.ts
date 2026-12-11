import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
    BAKE_FORMAT,
    BAKE_GLSL,
    bakeCapacity,
    bakeImage,
    bakeTexture,
    boneElement,
    boneOffset,
    BONE_FLOATS,
    lerpBone,
    MAX_ROWS_PER_COLUMN,
    MAX_TEXTURE,
    newBakeData,
    readBone,
    readTurnData,
    rowTexel,
    rowTexels,
    TEXEL_FLOATS,
    TEXELS_PER_BONE,
    writeBone,
    writeTurnData,
    type BakeImage,
} from "../bakeFormat";
import { bakeLayout } from "../bakeLayout";
import { PASS_FRAG } from "../composer";

const BONES = 5;
const ROWS = 23;
const PER_COLUMN = 7;

/** A bake of ROWS rows wrapped into columns of PER_COLUMN, every float distinct. */
function image(): BakeImage {
    const columns = Math.ceil(ROWS / PER_COLUMN);
    const width = rowTexels(BONES) * columns;
    const img = {
        data: newBakeData(width, PER_COLUMN),
        width,
        rowsPerColumn: PER_COLUMN,
    };
    for (let row = 0; row < ROWS; row++)
        for (let bone = 0; bone < BONES; bone++)
            writeBone(
                img,
                BONES,
                row,
                bone,
                Array.from(
                    { length: BONE_FLOATS },
                    (_, k) => row * 1000 + bone * 100 + k,
                ),
            );
    return img;
}

describe("bakeFormat", () => {
    it("reads back every bone it writes, across columns", () => {
        const img = image();
        for (let row = 0; row < ROWS; row++)
            for (let bone = 0; bone < BONES; bone++) {
                const m = readBone(img, BONES, row, bone);
                expect(m.length).toBe(BONE_FLOATS);
                for (let k = 0; k < BONE_FLOATS; k++) {
                    expect(m[k]).toBe(row * 1000 + bone * 100 + k);
                    expect(boneElement(img, BONES, row, bone, k)).toBe(m[k]);
                }
            }
    });

    it("puts a bone's columns in consecutive texels at rowTexel", () => {
        const img = image();
        for (const [row, bone] of [
            [0, 0],
            [6, 4],
            [7, 0],
            [15, 2],
            [22, 4],
        ]) {
            const [x, y] = rowTexel(
                { bones: BONES, rowsPerColumn: PER_COLUMN },
                row,
                bone,
            );
            const o = boneOffset(img, BONES, row, bone);
            expect(o).toBe((y * img.width + x) * TEXEL_FLOATS);
            expect(x % TEXELS_PER_BONE).toBe(0);
            expect(y).toBe(row % PER_COLUMN);
        }
    });

    it("gives a view of the bake, not a copy", () => {
        const img = image();
        readBone(img, BONES, 9, 3)[5] = -1;
        expect(boneElement(img, BONES, 9, 3, 5)).toBe(-1);
    });

    it("blends a bone between two rows", () => {
        const img = image();
        const out = lerpBone(img, BONES, 2, 16, 0.25, 1, new Float32Array(16));
        for (let k = 0; k < 16; k++)
            expect(out[k]).toBeCloseTo(
                0.75 * (2000 + 100 + k) + 0.25 * (16000 + 100 + k),
                3,
            );
    });

    it("keeps the turn data in the root bone's fourth row, and only there", () => {
        const img = image();
        const before = readBone(img, BONES, 12, 2).slice();
        writeTurnData(img, BONES, 12, 2, 0.5, -0.25, 1.5);
        expect(
            [0, 1, 2].map((k) => readTurnData(img, BONES, 12, 2, k)),
        ).toEqual([0.5, -0.25, 1.5]);
        const after = readBone(img, BONES, 12, 2);
        // column-major: the fourth row is entries 3, 7 and 11 (15 stays)
        for (let k = 0; k < 16; k++)
            expect(after[k]).toBe(
                k === 3 ? 0.5 : k === 7 ? -0.25 : k === 11 ? 1.5 : before[k],
            );
        expect(readBone(img, BONES, 12, 1)[15]).toBe(12000 + 100 + 15);
    });

    it("holds exactly bakeCapacity rows within the texture limits", () => {
        const bones = 24;
        const cap = bakeCapacity(bones);
        expect(cap).toBe(
            MAX_ROWS_PER_COLUMN *
                Math.floor(MAX_TEXTURE / (bones * TEXELS_PER_BONE)),
        );
        const entry = (frames: number) => ({
            name: "all",
            channel: "feet" as const,
            frames,
        });
        expect(
            bakeLayout([entry(cap - 1)], { bones }).width,
        ).toBeLessThanOrEqual(MAX_TEXTURE);
        expect(() => bakeLayout([entry(cap)], { bones })).toThrow();
    });

    it("makes an RGBA float texture and reads it back through bakeImage", () => {
        const img = image();
        const texture = bakeTexture(THREE, img.data, img.width, PER_COLUMN);
        expect(texture.format).toBe(THREE.RGBAFormat);
        expect(texture.type).toBe(THREE.FloatType);
        const back = bakeImage({
            format: BAKE_FORMAT,
            texture,
            rowsPerColumn: PER_COLUMN,
        });
        expect(back.data).toBe(img.data);
        expect(back.width).toBe(img.width);
        expect(() =>
            bakeImage({
                format: "rgba16f-3x4" as typeof BAKE_FORMAT,
                texture,
                rowsPerColumn: PER_COLUMN,
            }),
        ).toThrow();
    });

    it("gives the compose pass its reads, from the same constants", () => {
        expect(PASS_FRAG).toContain(BAKE_GLSL);
        for (const fn of [
            "ivec2 bakedRow(int row)",
            "mat4 bakedBone(int bone, ivec2 at)",
            "mat4 sampleBone(",
            "vec3 turnData(ivec2 at)",
        ])
            expect(BAKE_GLSL).toContain(fn);
        expect(BAKE_GLSL).toContain(`bone * ${TEXELS_PER_BONE}`);
        expect(BAKE_GLSL).toContain(`uBones * ${TEXELS_PER_BONE}`);
        // the turn data's three fields, each a texel's w
        expect(BAKE_GLSL.match(/, 0\)\.w/g)).toHaveLength(3);
    });
});
