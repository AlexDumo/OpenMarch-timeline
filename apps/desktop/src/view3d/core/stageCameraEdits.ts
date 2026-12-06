/**
 * Edits to the show's stage cameras (ADR 0021, fork #1518): named cameras
 * saved in the show per venue, separate from the 3D View's own cameras
 * (`cameraList.ts`). The 3D View window asks the editor for an edit; the
 * editor checks it against {@link stageCameraEditSchema} and writes it with
 * history (`db-functions/cinemaCameras.ts`), so each edit is one undo step.
 *
 * Plain TypeScript and zod only, like the rest of `view3d/core/`.
 */
import * as z from "zod";
import { stageCameraRigSchema, type StageCameraRig } from "@openmarch/core";
import { CAMERA_NAME_MAX } from "./cameraList";

/** More than enough for a venue; keeps the list usable. */
export const MAX_STAGE_CAMERAS = 30;

const nameSchema = z.string().trim().min(1).max(CAMERA_NAME_MAX);
const idSchema = z.number().int().positive();
/** A venue kit's id, as `view3d_cameras` keys venues. */
const venueSchema = z.string().min(1).max(64);

export const stageCameraEditSchema = z.discriminatedUnion("kind", [
    /** Adds cameras to the end of a venue's list. */
    z.object({
        kind: z.literal("create"),
        venue: venueSchema,
        cameras: z
            .array(z.object({ name: nameSchema, camera: stageCameraRigSchema }))
            .min(1)
            .max(MAX_STAGE_CAMERAS),
    }),
    z.object({ kind: z.literal("rename"), id: idSchema, name: nameSchema }),
    /** "Update camera to this view": the camera's rig, replaced. */
    z.object({
        kind: z.literal("setRig"),
        id: idSchema,
        camera: stageCameraRigSchema,
    }),
    /** Refused while shots use the camera. */
    z.object({ kind: z.literal("delete"), id: idSchema }),
    /** "Copy cameras from another venue…": new rows in `to`, the originals stay. */
    z.object({
        kind: z.literal("copyVenue"),
        from: venueSchema,
        to: venueSchema,
    }),
]);

export type StageCameraEdit = z.infer<typeof stageCameraEditSchema>;

/** A stage camera as read from the show. */
export interface StageCamera {
    id: number;
    venue: string;
    name: string;
    sort: number;
    camera: StageCameraRig;
}

/**
 * `nameFor(n)` with the smallest n from 1 up that no name in `names` uses,
 * so new cameras read "Stage camera 1", "Stage camera 2" and so on.
 */
export function freeName(
    names: readonly string[],
    nameFor: (n: number) => string,
): string {
    const taken = new Set(names);
    for (let n = 1; ; n++) if (!taken.has(nameFor(n))) return nameFor(n);
}

/** `base`, or `base 2`, `base 3` and so on when a name in `names` already has it. */
export function uniqueName(
    base: string,
    names: readonly string[],
    numbered: (name: string, n: number) => string,
): string {
    const taken = new Set(names);
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) {
        const name = numbered(base, n).slice(0, CAMERA_NAME_MAX);
        if (!taken.has(name)) return name;
    }
}
