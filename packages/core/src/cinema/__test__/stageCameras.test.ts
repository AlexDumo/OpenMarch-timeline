import { describe, expect, it } from "vitest";
import {
    STAGE_CAMERA_STARTS,
    UNRESOLVED_CAMERA_SHOT,
    basePose,
    cameraAt,
    lerpPose,
    parseStageCameraRig,
    resolveCameraRigs,
    stageCameraPose,
    stageCameraRigSchema,
    type CameraPose,
    type CinemaContext,
    type CinemaShot,
    type StageCameraRig,
} from "../../index";

const footprint = { minX: -54.86, maxX: 54.86, minZ: -48.77, maxZ: 0 };
const ctx: CinemaContext = {
    footprint,
    stepMeters: 0.5715,
    aspect: 16 / 9,
    subjectPoints: () => [
        { x: -10, z: -30 },
        { x: 10, z: -20 },
    ],
};

/** A copied 3D View camera with everything a saved view can carry. */
const fullPose: CameraPose = {
    position: [12, 8, 30],
    target: [0, 1, -20],
    fovDeg: 32,
    rollDeg: -7.5,
    lens: "eye",
    eyeWidthDeg: 110,
    focus: { fStop: 2.8, on: { kind: "performer", marcherId: 4 } },
};

const shot = (id: string, overrides: Partial<CinemaShot>): CinemaShot => ({
    id,
    startMs: 0,
    rig: { kind: "builtin", id: "pressBox" },
    subject: { kind: "band" },
    tightness: "medium",
    move: "hold",
    transition: "cut",
    ...overrides,
});

describe("stageCameraRigSchema", () => {
    it("keeps a pose's roll, lens, eye width and focus through JSON", () => {
        const camera: StageCameraRig = {
            rig: { kind: "pose", pose: fullPose },
        };
        expect(parseStageCameraRig(JSON.stringify(camera))).toEqual(camera);
    });

    it("reads every built-in starting point back as itself", () => {
        for (const start of STAGE_CAMERA_STARTS)
            expect(parseStageCameraRig(JSON.stringify(start.camera))).toEqual(
                start.camera,
            );
    });

    it("refuses a stage camera that points at another stage camera", () => {
        expect(
            stageCameraRigSchema.safeParse({ rig: { kind: "camera", id: 1 } })
                .success,
        ).toBe(false);
    });

    it("refuses malformed JSON, unknown rigs and bad poses", () => {
        expect(parseStageCameraRig("{")).toBeUndefined();
        expect(
            parseStageCameraRig(
                JSON.stringify({ rig: { kind: "builtin", id: "blimp" } }),
            ),
        ).toBeUndefined();
        expect(
            parseStageCameraRig(
                JSON.stringify({
                    rig: { kind: "pose", pose: { ...fullPose, fovDeg: 0 } },
                }),
            ),
        ).toBeUndefined();
    });
});

describe("resolveCameraRigs", () => {
    const cameras = new Map<number, StageCameraRig>([
        [1, { rig: { kind: "pose", pose: fullPose } }],
        [
            2,
            {
                rig: { kind: "builtin", id: "yard25" },
                rigSettings: { side: 2, heightM: 30 },
            },
        ],
    ]);
    const lookup = (id: number) => cameras.get(id);

    it("replaces a stage camera with its rig before cameraAt runs", () => {
        const shots = [
            shot("a", { rig: { kind: "camera", id: 1 } }),
            shot("b", { startMs: 4000, rig: { kind: "camera", id: 2 } }),
        ];
        const resolved = resolveCameraRigs(shots, lookup);
        expect(resolved[0]!.rig).toEqual({ kind: "pose", pose: fullPose });
        expect(resolved[1]!.rig).toEqual({ kind: "builtin", id: "yard25" });
        expect(resolved[1]!.rigSettings).toEqual({ side: 2, heightM: 30 });
        // Same frames as the same shots built with the rigs in place
        const inPlace = [
            shot("a", { rig: { kind: "pose", pose: fullPose } }),
            shot("b", {
                startMs: 4000,
                rig: { kind: "builtin", id: "yard25" },
                rigSettings: { side: 2, heightM: 30 },
            }),
        ];
        for (const ms of [0, 1000, 4000, 9000])
            expect(cameraAt(ms, resolved, ctx)).toEqual(
                cameraAt(ms, inPlace, ctx),
            );
        // The input is untouched
        expect(shots[0]!.rig).toEqual({ kind: "camera", id: 1 });
    });

    it("lets a shot's own rig settings override the camera's", () => {
        const [resolved] = resolveCameraRigs(
            [
                shot("a", {
                    rig: { kind: "camera", id: 2 },
                    rigSettings: { yardLine: 30 },
                }),
            ],
            lookup,
        );
        expect(resolved!.rigSettings).toEqual({
            side: 2,
            heightM: 30,
            yardLine: 30,
        });
    });

    it("plays the fallback wide shot for a camera it can't find", () => {
        const [resolved] = resolveCameraRigs(
            [
                shot("a", {
                    rig: { kind: "camera", id: 99 },
                    rigSettings: { side: 2 },
                    tightness: "closeUp",
                }),
            ],
            lookup,
        );
        expect(resolved).toMatchObject(UNRESOLVED_CAMERA_SHOT);
        expect(resolved!.rigSettings).toBeUndefined();
    });

    it("leaves built-in and pose rigs alone", () => {
        const shots = [shot("a", {}), shot("b", { rig: fullPoseRig() })];
        const resolved = resolveCameraRigs(shots, lookup);
        expect(resolved[0]).toBe(shots[0]);
        expect(resolved[1]).toBe(shots[1]);
    });
});

describe("a stage camera rig cameraAt never sees", () => {
    it("frames the band wide from the press box when left unresolved", () => {
        const unresolved = shot("a", { rig: { kind: "camera", id: 5 } });
        expect(basePose(unresolved, 0, ctx)).toEqual(
            basePose(shot("a", { ...UNRESOLVED_CAMERA_SHOT }), 0, ctx),
        );
    });
});

describe("stageCameraPose", () => {
    it("is a pose camera's own pose, roll, lens and focus included", () => {
        expect(
            stageCameraPose({ rig: { kind: "pose", pose: fullPose } }, 0, ctx),
        ).toEqual(fullPose);
    });

    it("frames the band wide from a built-in rig", () => {
        const pose = stageCameraPose(STAGE_CAMERA_STARTS[0]!.camera, 0, ctx);
        expect(pose).toEqual(
            basePose(shot("x", { tightness: "wide" }), 0, ctx),
        );
    });
});

describe("lerpPose with roll, lens and focus", () => {
    const level: CameraPose = {
        position: [0, 10, 0],
        target: [0, 0, -10],
        fovDeg: 40,
    };

    it("turns the roll the short way round", () => {
        const a = { ...level, rollDeg: 170 };
        const b = { ...level, rollDeg: -170 };
        expect(lerpPose(a, b, 0.5).rollDeg).toBeCloseTo(180);
        expect(lerpPose(level, { ...level, rollDeg: 20 }, 0.5).rollDeg).toBe(
            10,
        );
    });

    it("leaves roll out between two level poses", () => {
        expect(lerpPose(level, level, 0.5)).not.toHaveProperty("rollDeg");
    });

    it("takes the lens and focus of the nearer pose", () => {
        expect(lerpPose(level, fullPose, 0.25).lens).toBeUndefined();
        expect(lerpPose(level, fullPose, 0.75)).toMatchObject({
            lens: "eye",
            eyeWidthDeg: 110,
            focus: fullPose.focus,
        });
    });
});

function fullPoseRig() {
    return { kind: "pose", pose: fullPose } as const;
}
