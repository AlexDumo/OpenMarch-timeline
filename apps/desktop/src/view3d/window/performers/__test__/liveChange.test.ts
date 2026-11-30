// @vitest-environment node
/**
 * Live changes on the shipped assets: the same change om-pose builds
 * offline (`change_8to5__slideL8to5` is `body.change` between those loops)
 * comes out within a centimeter at every joint, traveling the same, and
 * ends exactly on its loops.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Manifest, ManifestClip } from "@/view3d/render/step-blend.js";
import { NJ } from "@/view3d/core/marchers/changeStep";
import type { LiveChangeRequest } from "@/view3d/core/marchers/planner";
import { restoreStillPose } from "../marchers/stillPose";
import {
    isLiveName,
    LiveChanges,
    LiveRig,
    liveName,
    parseLiveName,
} from "../marchers/liveChange";
import { ClipSet } from "../marchers/useMarcherBodies";

const ASSETS = path.resolve(__dirname, "../../../assets/om-pose");

const parse = (file: string) =>
    new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>(
        (resolve, reject) => {
            const b = fs.readFileSync(path.join(ASSETS, file));
            new GLTFLoader().parse(
                b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
                "",
                resolve as never,
                reject,
            );
        },
    );

const request = (
    a: string,
    b: string,
    fromCount: 1 | 2,
    more: Partial<LiveChangeRequest> = {},
): LiveChangeRequest => ({
    a,
    a2: null,
    wa: 0,
    b,
    b2: null,
    wb: 0,
    yawA: 0,
    yawB: 0,
    fromCount,
    corner: false,
    ...more,
});

async function setup() {
    const body = await parse("bodies/neutral-average.glb");
    const clips = [
        ...restoreStillPose((await parse("clips/clips-h100.glb")).animations),
        ...restoreStillPose((await parse("crab/clips-h100.glb")).animations),
    ];
    const read = (f: string) =>
        (
            JSON.parse(fs.readFileSync(path.join(ASSETS, f), "utf8")) as {
                clips: ManifestClip[];
            }
        ).clips;
    const manifest: Manifest = {
        clips: [...read("manifest.json"), ...read("crab/manifest.json")],
    };
    const set = new ClipSet(clips, manifest);
    const live = new LiveChanges(body.scene, set, manifest);
    set.resolve = live.clipFor;
    const rig = new LiveRig(body.scene);
    rig.calibrate(set.get("8to5")!);
    const entry = (n: string) =>
        (manifest as { clips: ManifestClip[] }).clips.find(
            (c) => c.name === n,
        )!;
    return { set, live, rig, entry };
}

describe("a live change", async () => {
    const { set, live, rig, entry } = await setup();

    it.each([
        ["8to5", "slideL8to5", 1],
        ["8to5", "slideL8to5", 2],
        ["back8to5", "8to5", 1],
        ["8to5", "marktime", 1],
    ] as const)(
        "is om-pose's own change from %s into %s (count %i)",
        (a, b, fc) => {
            const got = live.request(request(a, b, fc))!;
            const ref = `${fc === 2 ? "change2" : "change"}_${a}__${b}`;
            let worst = 0;
            for (let k = 0; k <= 30; k++) {
                const t = (k / 30) * 0.5;
                const x = rig.sample(set.get(got.name)!, t, 0).joints;
                const y = rig.sample(set.get(ref)!, t, 0).joints;
                for (let j = 0; j < NJ * 3; j++)
                    worst = Math.max(worst, Math.abs(x[j] - y[j]));
            }
            expect(worst).toBeLessThan(0.01);
            const mine = entry(got.name);
            const theirs = entry(ref);
            mine.root_x!.forEach((v, i) =>
                expect(v).toBeCloseTo(theirs.root_x![i], 3),
            );
            mine.root_z!.forEach((v, i) =>
                expect(v).toBeCloseTo(theirs.root_z![i], 3),
            );
        },
    );

    it("starts and ends exactly on its loops", () => {
        const got = live.request(request("crabL090_8to5", "crabL045_8to5", 2))!;
        const clip = set.get(got.name)!;
        const at = (c: THREE.AnimationClip, t: number) =>
            rig.sample(c, t, 0).joints;
        const close = (x: Float64Array, y: Float64Array) => {
            let m = 0;
            for (let j = 0; j < NJ * 3; j++)
                m = Math.max(m, Math.abs(x[j] - y[j]));
            return m;
        };
        expect(
            close(at(clip, 0), at(set.get("crabL090_8to5")!, 0.5)),
        ).toBeLessThan(1e-4);
        expect(
            close(at(clip, 0.5), at(set.get("crabL045_8to5")!, 0)),
        ).toBeLessThan(1e-4);
    });

    it("builds a right-foot move's mirrored partner by its name", () => {
        const name = liveName(
            request("8to5", "crabL045_8to5", 1, { yawA: 0.1 }),
        );
        const partner = name.replace("crabL", "crabR").replace("@L2", "@R2");
        expect(set.get(partner)).toBeDefined();
    });
});

describe("live change names", () => {
    it("say the request and read back", () => {
        const r = request("8to5", "slideL7to5", 2, {
            b2: "slideL8to5",
            wb: 0.3,
            yawA: (5 * Math.PI) / 180,
            corner: true,
        });
        const name = liveName(r);
        expect(name).toBe("live2_8to5@L2__slideL7to5+slideL8to5*0.3@0!c");
        expect(isLiveName(name)).toBe(true);
        expect(parseLiveName(name)).toEqual({
            ...r,
            yawA: (5 * Math.PI) / 180,
        });
        expect(isLiveName("place_8to5__slideL8to5")).toBe(false);
    });
});
