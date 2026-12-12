// cspell:words gpos
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { bakeChannels } from "@/view3d/render/channelBake";
import { SAMPLES_PER_COUNT } from "@/view3d/render/bakeLayout";
import { composeSetupOf, composeSlot } from "@/view3d/render/composeMath";
import {
    emptyState,
    writeChannelState,
    writeFeetState,
} from "@/view3d/render/channelState";
import {
    GUARD_FAMILIES,
    guardMoveById,
    holdOf,
    type GuardFamily,
    type GuardFamilyId,
    type HoldRef,
} from "@/view3d/core/guard";
import { holdId } from "@/view3d/core/instruments/holds";
import { frameOf, toFrame } from "@/view3d/core/guard/frame";
import { PALM } from "@/view3d/core/guard/pose";
import { moveSpan, playedLength, sampleMove } from "@/view3d/core/guard/sample";
import type { HornEvent } from "@/view3d/core/marchers/hornChannel";
import {
    changeRowName,
    holdRowName,
    hornPlay,
    hornRowSpec,
    hornRowsOf,
    workRowName,
} from "../hornRows";
import { restoreStillPose } from "../stillPose";

const root = path.resolve(__dirname, "../../../../assets/om-pose");

async function gltf(file: string) {
    const b = fs.readFileSync(path.join(root, file));
    const ab = new ArrayBuffer(b.byteLength);
    new Uint8Array(ab).set(b);
    return new GLTFLoader().parseAsync(ab, "");
}

async function fixture() {
    const body = await gltf("bodies/neutral-average.glb");
    let mesh: THREE.SkinnedMesh | null = null;
    body.scene.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh)
            mesh = o as THREE.SkinnedMesh;
    });
    const clips = new Map<string, THREE.AnimationClip>();
    for (const c of restoreStillPose(
        (await gltf("clips/clips-h100.glb")).animations,
    ))
        clips.set(c.name, c);
    return { scene: body.scene, mesh: mesh! as THREE.SkinnedMesh, clips };
}

const TOSS = "work:rifle:rifle.toss1:rifle.rightFlat>rifle.rightFlat:L2:a0.5";
const SPIN = "work:flag:flag.dropSpin:up>up:L4:a0";

/** A 2-count rifle toss released on count 5, over the rifle's "up". */
const toss = (over: Partial<HornEvent> = {}): HornEvent => ({
    from: 4.5,
    to: 8,
    state: "up",
    fromState: "up",
    work: { move: "rifle.toss1", release: 5, length: 2, airSeconds: 0.5 },
    ...over,
});

describe("row names", () => {
    it("names and parses work, gpos and position hold rows", async () => {
        const { skeleton } = (await fixture()).mesh;
        expect(
            workRowName(
                "rifle",
                "rifle.toss1",
                "rifle.rightFlat",
                "rifle.rightFlat",
                2,
                0.5,
            ),
        ).toBe(TOSS);
        expect(
            changeRowName("rifle", "rifle.rightFlat", "rifle.vertical"),
        ).toBe("gpos:rifle:rifle.rightFlat>rifle.vertical");
        const work = hornRowSpec(TOSS, skeleton);
        const { total } = moveSpan(guardMoveById("rifle.toss1")!, 2);
        expect(work?.frames).toBe(total * SAMPLES_PER_COUNT);
        expect(work?.at).toBeTypeOf("function");
        expect(hornRowSpec(SPIN, skeleton)?.frames).toBe(5 * SAMPLES_PER_COUNT);
        const change = hornRowSpec(
            "gpos:rifle:rifle.rightFlat>rifle.vertical",
            skeleton,
        );
        expect(change?.at).toBeTypeOf("function");
        expect(change?.frames).toBeUndefined();
        const position = hornRowSpec("hold:rifle:rifle.vertical", skeleton);
        expect(position).not.toBeNull();
        expect(position?.at).toBeUndefined();
        // a horn-state transition is still two holds slerped
        const trans = hornRowSpec("trans:rifle:up>carry", skeleton);
        expect(trans?.to).toBeDefined();
        expect(trans?.at).toBeUndefined();
        for (const bad of [
            "work:rifle:rifle.toss1:up>up:L2", // no air time
            "work:rifle:rifle.toss1:up>up:Lx:a0.5",
            "work:rifle:rifle.toss1:up:L2:a0.5", // one position
            "work:rifle:rifle.nope:up>up:L2:a0.5", // no such move
            "work:flag:rifle.toss1:up>up:L2:a0.5", // a rifle's move on a flag
            "work:swingFlag:flag.dropSpin:up>up:L4:a0",
            "work:rifle:rifle.toss1:up>up:L0:a0.5",
            "gpos:rifle:rifle.vertical",
            "gpos:rifle:>rifle.vertical",
            "nope:rifle:up",
        ])
            expect(hornRowSpec(bad, skeleton), bad).toBeNull();
    });

    it("has a bake row for every registered position and move", async () => {
        const { skeleton } = (await fixture()).mesh;
        let rows = 0;
        const baked = (name: string) => {
            rows++;
            expect(hornRowSpec(name, skeleton), name).not.toBeNull();
        };
        for (const [family, { positions, moves }] of Object.entries(
            GUARD_FAMILIES,
        ) as [GuardFamilyId, GuardFamily][]) {
            const refs: HoldRef[] = [
                "up",
                ...(Object.keys(positions) as HoldRef[]),
            ];
            for (const ref of refs) {
                baked(holdRowName(holdId(family, ref)));
                baked(changeRowName(family, "up", ref));
                baked(changeRowName(family, ref, "up"));
            }
            for (const [id, move] of Object.entries(moves)) {
                expect(move.id, id).toBe(id);
                const length = playedLength(move, 4);
                for (const ref of refs) {
                    const name = workRowName(family, id, ref, ref, length, 0.5);
                    baked(name);
                    // and it is the move's row, at the length asked for
                    expect(hornRowSpec(name, skeleton)?.frames, name).toBe(
                        moveSpan(move, length).total * SAMPLES_PER_COUNT,
                    );
                }
            }
        }
        expect(rows).toBeGreaterThan(10);
    });

    it("parses ids with more dots, hyphens and underscores", async () => {
        const { skeleton } = (await fixture()).mesh;
        // an unknown position poses as the family's "up", so a name that
        // parses gives a spec and one that doesn't gives null
        for (const ref of [
            "rifle.right.shoulder",
            "rifle.flat-left_2",
        ] as HoldRef[])
            for (const name of [
                holdRowName(holdId("rifle", ref)),
                changeRowName("rifle", "up", ref),
                workRowName("rifle", "rifle.toss1", ref, "up", 2, 1),
            ])
                expect(hornRowSpec(name, skeleton), name).not.toBeNull();
        // ":" and ">" split the names, so an id can't hold them
        expect(hornRowSpec("hold:rifle:rifle.pre:sent", skeleton)).toBeNull();
        expect(hornRowSpec("hold:rifle:rifle.pre>sent", skeleton)).toBeNull();
    });

    it("names a move's row and the hold under it, a gpos row for a change of position, a trans row between horn states", () => {
        expect(hornRowsOf([toss()], "rifle").sort()).toEqual([
            "hold:rifle:up",
            "work:rifle:rifle.toss1:up>up:L2:a0.5",
        ]);
        // a move that settles into an arriving position: one row from the one to the other
        expect(
            hornRowsOf([toss({ state: "rifle.vertical" })], "rifle").sort(),
        ).toEqual([
            "hold:rifle:rifle.vertical",
            "hold:rifle:up",
            "work:rifle:rifle.toss1:up>rifle.vertical:L2:a0.5",
        ]);
        expect(
            hornRowsOf(
                [
                    {
                        from: 3,
                        to: 4,
                        state: "rifle.vertical",
                        fromState: "up",
                    },
                    {
                        from: 7,
                        to: 8,
                        state: "up",
                        fromState: "rifle.vertical",
                    },
                    { from: 9, to: 10, state: "carry", fromState: "up" },
                ],
                "rifle",
            ).sort(),
        ).toEqual([
            "gpos:rifle:rifle.vertical>up",
            "gpos:rifle:up>rifle.vertical",
            "hold:rifle:carry",
            "hold:rifle:rifle.vertical",
            "hold:rifle:up",
            "trans:rifle:up>carry",
        ]);
    });
});

describe("hornPlay", () => {
    const rows = {
        "hold:rifle:up": { row: 3, frames: 1, counts: 1 / 30 },
        "hold:rifle:rifle.vertical": { row: 5, frames: 1, counts: 1 / 30 },
        "work:rifle:rifle.toss1:up>up:L2:a0.5": {
            row: 7,
            frames: 105,
            counts: 3.5,
        },
        "gpos:rifle:up>rifle.vertical": { row: 113, frames: 30, counts: 1 },
    };
    /** Counts into the row that `play` shows at count clock `c`. */
    const rowTime = (play: { phase: number; rate: number }, c: number) =>
        c * play.rate + play.phase;

    it("plays a work row once from the event's start", () => {
        const play = hornPlay(toss(), "rifle", rows)!;
        expect(play).toMatchObject({
            row: 7,
            frames: 105,
            counts: 3.5,
            once: true,
            rate: 1,
            phase: -4.5,
        });
        // the row's start on the event's start, its release half a count in
        expect(rowTime(play, 4.5)).toBe(0);
        expect(rowTime(play, 5)).toBe(0.5);
    });

    it("plays a clipped move from partway into its row", () => {
        // its prep taken by the event before it: it starts on the release
        const play = hornPlay(toss({ from: 5 }), "rifle", rows)!;
        expect(play).toMatchObject({ once: true, rate: 1, phase: -4.5 });
        expect(rowTime(play, 5)).toBe(0.5);
        // trimmed at its end too: the phase doesn't change
        expect(hornPlay(toss({ to: 6 }), "rifle", rows)!.phase).toBe(-4.5);
    });

    it("plays the hold underneath while a move's row isn't baked", () => {
        expect(
            hornPlay(toss(), "rifle", {
                "hold:rifle:up": rows["hold:rifle:up"],
            }),
        ).toMatchObject({ row: 3, once: false });
    });

    it("plays a move that settles into another position from its own row, and the hold it left until that bakes", () => {
        const into = "work:rifle:rifle.toss1:up>rifle.vertical:L2:a0.5";
        const arriving = toss({
            state: "rifle.vertical",
            work: { ...toss().work!, arrives: 7 },
        });
        expect(
            hornPlay(arriving, "rifle", {
                ...rows,
                [into]: { row: 9, frames: 105, counts: 3.5 },
            }),
        ).toMatchObject({ row: 9, once: true, rate: 1, phase: -4.5 });
        // not the row of the toss that comes back to "up", and not present early
        expect(hornPlay(arriving, "rifle", rows)).toMatchObject({
            row: 3,
            once: false,
        });
    });

    it("bakes a move's row out of the position before and into the one after", async () => {
        const { skeleton } = (await fixture()).mesh;
        const row = hornRowSpec(
            "work:rifle:rifle.toss1:up>rifle.vertical:L2:a0.5",
            skeleton,
        )!;
        const grip = (name: string) =>
            hornRowSpec(name, skeleton)!.from.grip.elements;
        const close = (a: THREE.Matrix4, b: ArrayLike<number>) =>
            a.elements.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));
        close(row.at!(0).grip, grip("hold:rifle:up"));
        // settled by the cue's last click, two and a half counts into three and a half
        close(row.at!(2.5 / 3.5).grip, grip("hold:rifle:rifle.vertical"));
        close(row.at!(1).grip, grip("hold:rifle:rifle.vertical"));
    });

    it("plays the hold for a move cut down to nothing", () => {
        expect(hornPlay(toss({ from: 5, to: 5 }), "rifle", rows)).toMatchObject(
            { row: 3, once: false },
        );
    });

    it("plays a change of position like a transition: once, stretched to the event", () => {
        const play = hornPlay(
            { from: 2, to: 4, state: "rifle.vertical", fromState: "up" },
            "rifle",
            rows,
        )!;
        expect(play).toMatchObject({ row: 113, once: true, rate: 0.5 });
        expect(rowTime(play, 2)).toBe(0);
        expect(rowTime(play, 4)).toBe(1);
    });
});

/** A point through a column-major matrix of 16 at `o` in `m`. */
const through = (m: Float32Array, o: number, p: THREE.Vector3) =>
    p.clone().applyMatrix4(new THREE.Matrix4().fromArray(m, o));

describe("a work row composed onto a marching clip", () => {
    async function marching(names: string[]) {
        const f = await fixture();
        const { skeleton } = f.mesh;
        const bake = bakeChannels(f.scene, {
            feet: { "8to5": f.clips.get("8to5")! },
            horn: names.map((n) => hornRowSpec(n, skeleton)!),
        });
        const setup = composeSetupOf(bake.boneNames, bake.turn);
        const anim = {
            data: bake.texture.image.data as Float32Array,
            width: bake.layout.width,
            rowsPerColumn: bake.rowsPerColumn,
        };
        const state = emptyState(1);
        writeFeetState(state, 0, { row: bake.rows["8to5"] });
        const out = new Float32Array(bake.bones * 16);
        const bone = (name: string) => bake.boneNames.indexOf(name);
        const handR = bone("DEF-handR");
        // the right hand's grip point at bind: a palm's length up the hand from the wrist
        const bind = skeleton.boneInverses[handR].clone().invert();
        const palmAtBind = new THREE.Vector3()
            .setFromMatrixPosition(bind)
            .addScaledVector(
                new THREE.Vector3().setFromMatrixColumn(bind, 1).normalize(),
                PALM,
            );
        return {
            bake,
            /** Plays `event` and composes the performer at count clock `c`. */
            at(event: HornEvent, family: "rifle" | "flag", c: number) {
                writeChannelState(
                    state,
                    0,
                    "horn",
                    hornPlay(event, family, bake.rows),
                );
                composeSlot(anim, setup, state, 0, c, out, 0);
                return {
                    hand: through(out, handR * 16, palmAtBind),
                    prop: (p: THREE.Vector3) =>
                        through(out, bake.propBone * 16, p),
                    chest: new THREE.Matrix4().fromArray(
                        out,
                        bone("DEF-spine003") * 16,
                    ),
                };
            },
        };
    }

    /** The move's sample at `t` counts from its release, and where the right hand grips the piece. */
    function sampled(
        family: "rifle" | "flag",
        id: string,
        length: number,
        airSeconds: number,
        t: number,
    ) {
        const under = holdOf(family, "up");
        const s = sampleMove(
            guardMoveById(id)!,
            { length, airSeconds, from: under, to: under },
            t,
        );
        const { wrist, fingers } = s.hold.right;
        const f = Math.hypot(...fingers);
        const grip = toFrame(frameOf(s.hold.instrument), [
            wrist[0] + (fingers[0] / f) * PALM,
            wrist[1] + (fingers[1] / f) * PALM,
            wrist[2] + (fingers[2] / f) * PALM,
        ]);
        return { ...s, grip: new THREE.Vector3(...grip) };
    }

    it("keeps the piece in the hands on a marching clip", async () => {
        const spin = "work:flag:flag.dropSpin:up>up:L8:a0";
        const tossRow = "work:rifle:rifle.toss1:up>up:L2:a0.5";
        const m = await marching([spin, tossRow]);
        // a flag spun for 8 counts from count 3, sampled every 0.1 count
        const spinEvent: HornEvent = {
            from: 3,
            to: 12,
            state: "up",
            fromState: "up",
            work: {
                move: "flag.dropSpin",
                release: 3,
                length: 8,
                airSeconds: 0,
            },
        };
        let held = 0;
        let worst = 0;
        for (let k = 0; k <= 80; k++) {
            const t = k / 10;
            const s = sampled("flag", "flag.dropSpin", 8, 0, t);
            if (!s.on.right) continue;
            held++;
            const got = m.at(spinEvent, "flag", 3 + t);
            worst = Math.max(worst, got.hand.distanceTo(got.prop(s.grip)));
        }
        // the right hand lets go for part of each loop
        expect(held).toBeGreaterThan(40);
        expect(worst).toBeLessThan(0.01);
        // a rifle through its prep, to the release, and from the catch on
        worst = 0;
        held = 0;
        for (let k = -10; k <= 60; k++) {
            const t = k / 20;
            const s = sampled("rifle", "rifle.toss1", 2, 0.5, t);
            if (!s.on.right) continue;
            held++;
            const got = m.at(toss(), "rifle", 5 + t);
            worst = Math.max(worst, got.hand.distanceTo(got.prop(s.grip)));
        }
        expect(held).toBeGreaterThan(20);
        expect(worst).toBeLessThan(0.01);
    });

    it("carries a piece in the air with the chest the feet move", async () => {
        const m = await marching(["work:rifle:rifle.toss1:up>up:L2:a0.5"]);
        const origin = new THREE.Vector3();
        let inAir = 0;
        let worst = 0;
        let moved = 0;
        let first: THREE.Vector3 | null = null;
        for (let k = 1; k < 20; k++) {
            const t = k / 20;
            const s = sampled("rifle", "rifle.toss1", 2, 0.5, t);
            if (!s.inAir) continue;
            inAir++;
            const got = m.at(toss(), "rifle", 5 + t);
            // the chest's skinning matrix takes the rest body to where the
            // chest is now: the piece is where the move has it over the
            // rest body, moved as the chest is
            const want = new THREE.Vector3(
                ...s.hold.instrument.origin,
            ).applyMatrix4(got.chest);
            worst = Math.max(worst, got.prop(origin).distanceTo(want));
            // and the chest does move on this clip
            const chestAt = new THREE.Vector3(0, 1.3, 0).applyMatrix4(
                got.chest,
            );
            first ??= chestAt;
            moved = Math.max(moved, chestAt.distanceTo(first));
        }
        expect(inAir).toBeGreaterThan(10);
        expect(moved).toBeGreaterThan(0.005);
        expect(worst).toBeLessThan(0.005);
    });
});

describe("the bake time of a sampled row", () => {
    // BAKE_TIMES=1 prints the times
    it("bakes a toss and a spin, and logs the time when asked", async () => {
        const f = await fixture();
        const { skeleton } = f.mesh;
        const feet = { attention: f.clips.get("attention")! };
        // once without a sampled row, for the time the rest of the bake takes
        const base = () => {
            const t0 = performance.now();
            bakeChannels(f.scene, { feet });
            return performance.now() - t0;
        };
        base();
        const empty = base();
        for (const name of [
            "work:rifle:rifle.toss1:up>up:L2:a0.5",
            "work:flag:flag.dropSpin:up>up:L4:a0",
        ]) {
            const times: number[] = [];
            let frames = 0;
            for (let i = 0; i < 3; i++) {
                const t0 = performance.now();
                const spec = hornRowSpec(name, skeleton)!;
                const bake = bakeChannels(f.scene, { feet, horn: [spec] });
                times.push(performance.now() - t0 - empty);
                frames = bake.rows[name].frames;
            }
            expect(frames).toBeGreaterThan(0);
            if (!process.env.BAKE_TIMES) continue;
            // eslint-disable-next-line no-console -- the measurement this test exists to report
            console.info(
                `bake ${name}: ${frames} frames, ` +
                    `${Math.min(...times).toFixed(1)} ms ` +
                    `(best of 3, over a ${empty.toFixed(1)} ms bake without it)`,
            );
        }
    });
});
