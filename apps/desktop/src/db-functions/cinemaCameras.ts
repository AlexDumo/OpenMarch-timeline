/**
 * The show's stage cameras (ADR 0021, fork #1518): `cinema_cameras` rows,
 * each a named camera in one venue. Every write goes through
 * {@link applyStageCameraEdit}, one history group per edit, in the editor
 * (D-6). The 3D View window and the web 3D host only read.
 */
import { asc, eq, sql } from "drizzle-orm";
import { parseStageCameraRig } from "@openmarch/core";
import { schema } from "@/global/database/db";
import type { DbConnection, DbTransaction } from "./types";
import { transactionWithHistory } from "./history";
import { NothingToDo } from "./timelineErrors";
import {
    MAX_STAGE_CAMERAS,
    stageCameraEditSchema,
    type StageCamera,
    type StageCameraEdit,
} from "@/view3d/core/stageCameraEdits";

/**
 * A stage camera that shots use can't be deleted (ADR 0021 D-2). `sequences`
 * names the camera sequences whose shots use it.
 */
export class StageCameraInUseError extends Error {
    constructor(
        readonly cameraId: number,
        readonly sequences: string[],
    ) {
        super(
            `Stage camera ${cameraId} is used by shots in: ${sequences.join(", ")}`,
        );
        this.name = "StageCameraInUseError";
    }
}

/** A venue already holds {@link MAX_STAGE_CAMERAS}. */
export class StageCamerasFullError extends Error {
    constructor(readonly venue: string) {
        super(
            `Venue ${venue} can't hold more than ${MAX_STAGE_CAMERAS} stage cameras`,
        );
        this.name = "StageCamerasFullError";
    }
}

/**
 * Every stage camera in the show, by venue, then list order. A row whose
 * `rig_json` this build can't read is left out (logged as a warning).
 */
export async function getStageCameras({
    db,
}: {
    db: DbConnection | DbTransaction;
}): Promise<StageCamera[]> {
    const rows = await db
        .select({
            id: schema.cinema_cameras.id,
            venue: schema.cinema_cameras.venue,
            name: schema.cinema_cameras.name,
            sort: schema.cinema_cameras.sort,
            rig_json: schema.cinema_cameras.rig_json,
        })
        .from(schema.cinema_cameras)
        .orderBy(
            asc(schema.cinema_cameras.venue),
            asc(schema.cinema_cameras.sort),
            asc(schema.cinema_cameras.id),
        )
        .all();
    const cameras: StageCamera[] = [];
    for (const { rig_json, ...row } of rows) {
        const camera = parseStageCameraRig(rig_json);
        if (camera) cameras.push({ ...row, camera });
        else console.warn("Ignoring a stage camera this build can't read", row);
    }
    return cameras;
}

/**
 * The camera sequences whose shots use each stage camera, by camera id, in
 * sequence order. Cameras no shot uses are left out.
 */
export async function getStageCameraUses({
    db,
}: {
    db: DbConnection | DbTransaction;
}): Promise<Map<number, string[]>> {
    const rows = await db
        .selectDistinct({
            cameraId: schema.cinema_shots.camera_id,
            sequenceId: schema.cinema_sequences.id,
            name: schema.cinema_sequences.name,
        })
        .from(schema.cinema_shots)
        .innerJoin(
            schema.cinema_sequences,
            eq(schema.cinema_shots.sequence_id, schema.cinema_sequences.id),
        )
        .where(sql`${schema.cinema_shots.camera_id} IS NOT NULL`)
        .orderBy(
            asc(schema.cinema_sequences.sort),
            asc(schema.cinema_sequences.id),
        )
        .all();
    const uses = new Map<number, string[]>();
    for (const { cameraId, name } of rows) {
        if (cameraId === null) continue;
        const names = uses.get(cameraId);
        if (names) names.push(name);
        else uses.set(cameraId, [name]);
    }
    return uses;
}

/** The sort value after the last camera in `venue`. */
async function nextSort(tx: DbTransaction, venue: string): Promise<number> {
    const row = await tx
        .select({
            sort: sql<number | null>`MAX(${schema.cinema_cameras.sort})`,
        })
        .from(schema.cinema_cameras)
        .where(eq(schema.cinema_cameras.venue, venue))
        .get();
    return (row?.sort ?? 0) + 1;
}

async function countIn(tx: DbTransaction, venue: string): Promise<number> {
    const row = await tx
        .select({ n: sql<number>`COUNT(*)` })
        .from(schema.cinema_cameras)
        .where(eq(schema.cinema_cameras.venue, venue))
        .get();
    return row?.n ?? 0;
}

/** Camera `id`'s stored name and rig; throws {@link NothingToDo} unless it is there. */
async function mustExist(
    tx: DbTransaction,
    id: number,
): Promise<{ name: string; rig_json: string }> {
    const row = await tx
        .select({
            name: schema.cinema_cameras.name,
            rig_json: schema.cinema_cameras.rig_json,
        })
        .from(schema.cinema_cameras)
        .where(eq(schema.cinema_cameras.id, id))
        .get();
    if (!row) throw new NothingToDo<number[]>([]);
    return row;
}

/** Whether stored `rig_json` already says what `camera` says. */
function sameRig(rig_json: string, camera: unknown): boolean {
    try {
        return JSON.stringify(JSON.parse(rig_json)) === JSON.stringify(camera);
    } catch {
        return false;
    }
}

/** Adds `cameras` to the end of `venue`'s list; returns their ids. */
async function insertCameras(
    tx: DbTransaction,
    venue: string,
    cameras: { name: string; rig_json: string }[],
): Promise<number[]> {
    if ((await countIn(tx, venue)) + cameras.length > MAX_STAGE_CAMERAS)
        throw new StageCamerasFullError(venue);
    let sort = await nextSort(tx, venue);
    const ids: number[] = [];
    for (const { name, rig_json } of cameras) {
        const row = await tx
            .insert(schema.cinema_cameras)
            .values({ venue, name, sort: sort++, rig_json })
            .returning({ id: schema.cinema_cameras.id })
            .get();
        ids.push(row.id);
    }
    return ids;
}

/**
 * Applies one edit in `tx`. Returns the ids of the cameras it made (for
 * `create` and `copyVenue`), else an empty list.
 *
 * - `delete` is refused with {@link StageCameraInUseError} while shots use
 *   the camera; the foreign key's RESTRICT is the backstop.
 * - `create` and `copyVenue` are refused past {@link MAX_STAGE_CAMERAS}.
 * - `copyVenue` makes new rows in `to`, in `from`'s order; shots keep the
 *   cameras they had (D-8).
 * - An edit that would change nothing (a camera that isn't there, a copy
 *   from a venue with no cameras or onto itself) throws {@link NothingToDo},
 *   so it rolls back with no undo step.
 */
export async function applyStageCameraEditInTransaction({
    tx,
    edit,
}: {
    tx: DbTransaction;
    edit: StageCameraEdit;
}): Promise<number[]> {
    switch (edit.kind) {
        case "create":
            return await insertCameras(
                tx,
                edit.venue,
                edit.cameras.map(({ name, camera }) => ({
                    name,
                    rig_json: JSON.stringify(camera),
                })),
            );
        case "rename": {
            const row = await mustExist(tx, edit.id);
            // Same name: no change, so no undo step
            if (row.name === edit.name) throw new NothingToDo<number[]>([]);
            await tx
                .update(schema.cinema_cameras)
                .set({ name: edit.name })
                .where(eq(schema.cinema_cameras.id, edit.id))
                .run();
            return [];
        }
        case "setRig": {
            const row = await mustExist(tx, edit.id);
            // "Update camera to this view" without moving: no undo step
            if (sameRig(row.rig_json, edit.camera))
                throw new NothingToDo<number[]>([]);
            await tx
                .update(schema.cinema_cameras)
                .set({ rig_json: JSON.stringify(edit.camera) })
                .where(eq(schema.cinema_cameras.id, edit.id))
                .run();
            return [];
        }
        case "delete": {
            await mustExist(tx, edit.id);
            const uses = (await getStageCameraUses({ db: tx })).get(edit.id);
            if (uses) throw new StageCameraInUseError(edit.id, uses);
            await tx
                .delete(schema.cinema_cameras)
                .where(eq(schema.cinema_cameras.id, edit.id))
                .run();
            return [];
        }
        case "copyVenue": {
            if (edit.from === edit.to) throw new NothingToDo<number[]>([]);
            const rows = await tx
                .select({
                    name: schema.cinema_cameras.name,
                    rig_json: schema.cinema_cameras.rig_json,
                })
                .from(schema.cinema_cameras)
                .where(eq(schema.cinema_cameras.venue, edit.from))
                .orderBy(
                    asc(schema.cinema_cameras.sort),
                    asc(schema.cinema_cameras.id),
                )
                .all();
            if (rows.length === 0) throw new NothingToDo<number[]>([]);
            return await insertCameras(tx, edit.to, rows);
        }
    }
}

/**
 * Checks `edit` (it may come from the 3D View window unchecked) and applies
 * it as one undo step. Throws a ZodError for an invalid edit, and the
 * refusals of {@link applyStageCameraEditInTransaction}.
 */
export async function applyStageCameraEdit({
    db,
    edit,
}: {
    db: DbConnection;
    edit: unknown;
}): Promise<number[]> {
    const checked = stageCameraEditSchema.parse(edit);
    try {
        return await transactionWithHistory(
            db,
            `stageCamera:${checked.kind}`,
            async (tx) =>
                await applyStageCameraEditInTransaction({ tx, edit: checked }),
        );
    } catch (error) {
        if (error instanceof NothingToDo) return error.result as number[];
        throw error;
    }
}
