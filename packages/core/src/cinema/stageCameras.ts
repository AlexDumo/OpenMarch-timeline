import * as z from "zod";
import { basePose, UNRESOLVED_CAMERA_SHOT } from "./shotPose";
import type { BuiltinRigId } from "./rigs";
import type {
    CameraPose,
    CinemaContext,
    CinemaShot,
    RigRef,
    RigSettings,
} from "./types";

/**
 * Stage cameras (ADR 0021): named places for a camera, saved in the show per
 * venue. A stage camera is a rig only; the aim, tightness and move belong to
 * the shots that use it. This module holds the schemas the stored JSON is
 * checked with, and turns shots on stage cameras into shots `cameraAt` can
 * play.
 */

const vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

/** Limits a stored pose is checked against. Wider than any editor allows, so nothing valid is refused. */
const FOV_LIMIT_DEG = 179;
const ROLL_LIMIT_DEG = 180;
const EYE_WIDTH_LIMIT_DEG = 180;

export const cinemaFocusSchema = z.object({
    fStop: z.number().positive(),
    on: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("lookAt") }),
        z.object({
            kind: z.literal("distance"),
            meters: z.number().positive(),
        }),
        z.object({ kind: z.literal("performer"), marcherId: z.number().int() }),
    ]),
});

/** A {@link CameraPose} as stored: roll, lens and focus are optional. */
export const cinemaPoseSchema = z.object({
    position: vec3Schema,
    target: vec3Schema,
    fovDeg: z.number().gt(0).max(FOV_LIMIT_DEG),
    rollDeg: z.number().min(-ROLL_LIMIT_DEG).max(ROLL_LIMIT_DEG).optional(),
    lens: z.enum(["eye", "camera"]).optional(),
    eyeWidthDeg: z.number().gt(0).max(EYE_WIDTH_LIMIT_DEG).optional(),
    focus: cinemaFocusSchema.optional(),
});

const BUILTIN_RIG_IDS = [
    "pressBox",
    "yard25",
    "topDown",
    "endZone",
    "lowSideline",
    "frontRow",
    "aerial",
    "closeUp",
    "follow",
] as const satisfies readonly BuiltinRigId[];

export const cinemaRigSettingsSchema = z.object({
    side: z.union([z.literal(1), z.literal(2)]).optional(),
    yardLine: z.number().optional(),
    heightM: z.number().optional(),
    backM: z.number().optional(),
});

/** A rig a stage camera can hold: built-in or a fixed pose, never another stage camera. */
export const stageCameraRigRefSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("builtin"), id: z.enum(BUILTIN_RIG_IDS) }),
    z.object({ kind: z.literal("pose"), pose: cinemaPoseSchema }),
]);

/** The JSON in `cinema_cameras.rig_json` (ADR 0021 D-2). */
export const stageCameraRigSchema = z.object({
    rig: stageCameraRigRefSchema,
    rigSettings: cinemaRigSettingsSchema.optional(),
});

/** What a stage camera holds: where the camera lives. */
export interface StageCameraRig {
    rig: Exclude<RigRef, { kind: "camera" }>;
    rigSettings?: RigSettings;
}

/** Parses a stored `rig_json`, or returns `undefined` when it's malformed or invalid. */
export function parseStageCameraRig(json: string): StageCameraRig | undefined {
    try {
        const result = stageCameraRigSchema.safeParse(JSON.parse(json));
        return result.success ? result.data : undefined;
    } catch {
        return undefined;
    }
}

/** A built-in place to start a stage camera from, in menu order. */
export interface StageCameraStart {
    id: "pressBox" | "yard25" | "endZone" | "lowSideline";
    /** The English name. The app shows its own translated name by id. */
    label: string;
    camera: StageCameraRig;
}

/** The built-in starting points for a stage camera. Field-relative, so they fit any venue. */
export const STAGE_CAMERA_STARTS: readonly StageCameraStart[] = [
    {
        id: "pressBox",
        label: "Press box",
        camera: { rig: { kind: "builtin", id: "pressBox" } },
    },
    {
        id: "yard25",
        label: "25 yard line",
        camera: {
            rig: { kind: "builtin", id: "yard25" },
            rigSettings: { side: 1 },
        },
    },
    {
        id: "endZone",
        label: "End zone",
        camera: { rig: { kind: "builtin", id: "endZone" } },
    },
    {
        id: "lowSideline",
        label: "Low sideline",
        camera: { rig: { kind: "builtin", id: "lowSideline" } },
    },
];

/**
 * Shots with every stage camera rig replaced by the camera's own rig, so
 * `cameraAt` sees only built-in and pose rigs (ADR 0021 D-2).
 *
 * - The camera's rig settings come first; a shot's own settings override them.
 * - A camera `lookup` can't find (deleted, or in another venue, D-8) plays
 *   the fallback wide shot: the band from the press box.
 * - The input is not changed.
 */
export function resolveCameraRigs<
    S extends Pick<CinemaShot, "rig" | "rigSettings" | "subject" | "tightness">,
>(
    shots: readonly S[],
    lookup: (id: number) => StageCameraRig | undefined,
): S[] {
    return shots.map((shot) => {
        if (shot.rig.kind !== "camera") return shot;
        const camera = lookup(shot.rig.id);
        if (!camera) {
            const { rigSettings: _unused, ...rest } = shot;
            return { ...rest, ...UNRESOLVED_CAMERA_SHOT } as S;
        }
        const rigSettings =
            camera.rigSettings || shot.rigSettings
                ? { ...camera.rigSettings, ...shot.rigSettings }
                : undefined;
        const { rigSettings: _old, ...rest } = shot;
        return {
            ...rest,
            rig: camera.rig,
            ...(rigSettings ? { rigSettings } : {}),
        } as S;
    });
}

/**
 * What a stage camera sees at show time ms when you look through it: a pose
 * rig's own pose, or a built-in rig framing the whole band, wide, with no
 * move.
 */
export function stageCameraPose(
    camera: StageCameraRig,
    ms: number,
    ctx: CinemaContext,
): CameraPose {
    return basePose(
        {
            id: "",
            startMs: 0,
            rig: camera.rig,
            ...(camera.rigSettings ? { rigSettings: camera.rigSettings } : {}),
            subject: { kind: "band" },
            tightness: "wide",
            move: "hold",
            transition: "cut",
        },
        ms,
        ctx,
    );
}
