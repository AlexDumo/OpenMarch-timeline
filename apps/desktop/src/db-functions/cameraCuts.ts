/**
 * The camera lane's cuts (ADR 0021, fork #1519): shots on the show's camera sequence, each on a
 * beat and naming one of the 3D View's cameras by its id in the venue's camera list
 * (`view3d_cameras`, ADR 0010). One sequence per show for now: the first cut makes it, and the UI
 * doesn't name it.
 *
 * Every write is one undo step in the editor (D-6). An edit that changes nothing throws
 * {@link NothingToDo} inside its transaction, so it rolls back and leaves no undo step. The 3D View
 * only reads. The first cut writes file version 25 (D-10).
 *
 * Cuts are anchored to beats like cues: adding counts or changing tempo leaves them on their
 * counts. Deleting beats carries a cut to the next surviving beat
 * ({@link carryCameraCutsPastDeletedBeatsInTransaction}); replacing every beat moves it to the
 * nearest new beat in time ({@link remapCameraCutsOntoReplacementBeatsInTransaction}). Where two
 * cuts land on one beat, the later one wins.
 */
import { and, asc, eq, inArray, max } from "drizzle-orm";
import { schema } from "@/global/database/db";
import type { DbConnection, DbTransaction } from "./types";
import { transactionWithHistory } from "./history";
import { NothingToDo } from "./timelineErrors";
import { beatsAfterDeletion } from "./cues";
import { nearestSurvivingBeatByTime } from "./itemBeatRemap";
import { markCameraShotModelInTransaction } from "./timelineLanes";

/** A cut on the camera lane. */
export interface CameraCut {
    readonly id: number;
    readonly beatId: number;
    /** A camera's id in the venue's 3D View camera list; null for a shot with its own rig */
    readonly cameraId: string | null;
}

/** The name the camera lane's sequence is stored with; the UI doesn't show it yet. */
export const CAMERA_LANE_SEQUENCE_NAME = "Camera lane";

/** The camera lane's sequence: the first by order, or undefined before the first cut. */
async function laneSequenceId(
    db: DbConnection | DbTransaction,
): Promise<number | undefined> {
    const row = await db
        .select({ id: schema.cinema_sequences.id })
        .from(schema.cinema_sequences)
        .orderBy(
            asc(schema.cinema_sequences.sort),
            asc(schema.cinema_sequences.id),
        )
        .limit(1)
        .get();
    return row?.id;
}

/** The camera lane's cuts, in show order. */
export async function getCameraCuts({
    db,
}: {
    db: DbConnection | DbTransaction;
}): Promise<CameraCut[]> {
    const sequenceId = await laneSequenceId(db);
    if (sequenceId === undefined) return [];
    return await db
        .select({
            id: schema.cinema_shots.id,
            beatId: schema.cinema_shots.beat_id,
            cameraId: schema.cinema_shots.camera_id,
        })
        .from(schema.cinema_shots)
        .innerJoin(
            schema.beats,
            eq(schema.cinema_shots.beat_id, schema.beats.id),
        )
        .where(eq(schema.cinema_shots.sequence_id, sequenceId))
        .orderBy(asc(schema.beats.position), asc(schema.cinema_shots.id))
        .all();
}

/** Cut `cutId`, or throws {@link NothingToDo} when it isn't there (undone elsewhere). */
async function mustGetCut(
    tx: DbTransaction,
    cutId: number,
): Promise<{ sequenceId: number; beatId: number; cameraId: string | null }> {
    const row = await tx
        .select({
            sequenceId: schema.cinema_shots.sequence_id,
            beatId: schema.cinema_shots.beat_id,
            cameraId: schema.cinema_shots.camera_id,
        })
        .from(schema.cinema_shots)
        .where(eq(schema.cinema_shots.id, cutId))
        .get();
    if (!row) throw new NothingToDo(undefined);
    return row;
}

/** The cut already on `beatId` in `sequenceId`, if any. */
async function cutOnBeat(
    tx: DbTransaction,
    sequenceId: number,
    beatId: number,
) {
    return await tx
        .select({
            id: schema.cinema_shots.id,
            cameraId: schema.cinema_shots.camera_id,
        })
        .from(schema.cinema_shots)
        .where(
            and(
                eq(schema.cinema_shots.sequence_id, sequenceId),
                eq(schema.cinema_shots.beat_id, beatId),
            ),
        )
        .get();
}

/** Runs `edit` as one undo step; an edit that changes nothing leaves none and returns `fallback`. */
async function asOneStep<T>(
    db: DbConnection,
    name: string,
    fallback: T,
    edit: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
    try {
        return await transactionWithHistory(db, name, edit);
    } catch (error) {
        if (error instanceof NothingToDo) return fallback;
        throw error;
    }
}

/**
 * Cuts to `cameraId` on `beatId`, making the show's camera sequence with its first cut. A cut
 * already on that beat changes camera instead. Returns the cut's id. Writes file version 25.
 */
export async function addCameraCutInTransaction({
    tx,
    beatId,
    cameraId,
}: {
    tx: DbTransaction;
    beatId: number;
    cameraId: string;
}): Promise<number> {
    let sequenceId = await laneSequenceId(tx);
    if (sequenceId === undefined) {
        const row = await tx
            .insert(schema.cinema_sequences)
            .values({ name: CAMERA_LANE_SEQUENCE_NAME })
            .returning({ id: schema.cinema_sequences.id })
            .get();
        sequenceId = row.id;
    }
    const there = await cutOnBeat(tx, sequenceId, beatId);
    if (there) {
        if (there.cameraId === cameraId) throw new NothingToDo(there.id);
        await tx
            .update(schema.cinema_shots)
            .set({ camera_id: cameraId })
            .where(eq(schema.cinema_shots.id, there.id))
            .run();
        return there.id;
    }
    const row = await tx
        .insert(schema.cinema_shots)
        .values({
            sequence_id: sequenceId,
            beat_id: beatId,
            camera_id: cameraId,
            transition: "cut",
            shot_json: "{}",
        })
        .returning({ id: schema.cinema_shots.id })
        .get();
    await markCameraShotModelInTransaction(tx);
    return row.id;
}

/** {@link addCameraCutInTransaction} as one undo step. Returns the cut's id. */
export async function addCameraCut({
    db,
    beatId,
    cameraId,
}: {
    db: DbConnection;
    beatId: number;
    cameraId: string;
}): Promise<number | null> {
    return await asOneStep(db, "addCameraCut", null, (tx) =>
        addCameraCutInTransaction({ tx, beatId, cameraId }),
    );
}

/**
 * Moves cut `cutId` to `beatId` (a drag on the lane), as one undo step. A cut already on that
 * beat is replaced: the one moved there wins, as a cue does where it lands.
 */
export async function moveCameraCut({
    db,
    cutId,
    beatId,
}: {
    db: DbConnection;
    cutId: number;
    beatId: number;
}): Promise<void> {
    await asOneStep(db, "moveCameraCut", undefined, async (tx) => {
        const cut = await mustGetCut(tx, cutId);
        if (cut.beatId === beatId) throw new NothingToDo(undefined);
        const there = await cutOnBeat(tx, cut.sequenceId, beatId);
        if (there)
            await tx
                .delete(schema.cinema_shots)
                .where(eq(schema.cinema_shots.id, there.id))
                .run();
        await tx
            .update(schema.cinema_shots)
            .set({ beat_id: beatId })
            .where(eq(schema.cinema_shots.id, cutId))
            .run();
    });
}

/** Points cut `cutId` at camera `cameraId`, as one undo step. */
export async function setCameraCutCamera({
    db,
    cutId,
    cameraId,
}: {
    db: DbConnection;
    cutId: number;
    cameraId: string;
}): Promise<void> {
    await asOneStep(db, "setCameraCutCamera", undefined, async (tx) => {
        const cut = await mustGetCut(tx, cutId);
        if (cut.cameraId === cameraId) throw new NothingToDo(undefined);
        await tx
            .update(schema.cinema_shots)
            .set({ camera_id: cameraId })
            .where(eq(schema.cinema_shots.id, cutId))
            .run();
    });
}

/** Deletes cut `cutId`, as one undo step. The sequence stays, empty. */
export async function deleteCameraCut({
    db,
    cutId,
}: {
    db: DbConnection;
    cutId: number;
}): Promise<void> {
    await asOneStep(db, "deleteCameraCut", undefined, async (tx) => {
        await mustGetCut(tx, cutId);
        await tx
            .delete(schema.cinema_shots)
            .where(eq(schema.cinema_shots.id, cutId))
            .run();
    });
}

/* ==================== Carrying cuts past beat edits ==================== */

/** What a carry did: the shots moved to another beat and the shots deleted. */
export interface CameraCutCarry {
    moved: { cutId: number; toBeatId: number }[];
    dropped: number[];
}

const NOTHING_CARRIED: CameraCutCarry = { moved: [], dropped: [] };

/** Every shot on `beatIds`, any sequence. */
async function shotsOn(tx: DbTransaction, beatIds: ReadonlySet<number>) {
    if (beatIds.size === 0) return [];
    return await tx
        .select({
            id: schema.cinema_shots.id,
            sequenceId: schema.cinema_shots.sequence_id,
            beatId: schema.cinema_shots.beat_id,
        })
        .from(schema.cinema_shots)
        .where(inArray(schema.cinema_shots.beat_id, [...beatIds]))
        .all();
}

/**
 * Where each shot on a deleted beat goes, given `landing` (its new beat and its old place in time,
 * or null when it has nowhere to go). Per sequence and new beat the latest shot wins: a shot that
 * stays on that beat is later than any carried onto it, and of carried shots the one from the
 * latest old place wins (then the higher id). Pure, for tests.
 */
export function planCameraCutCarry(
    shots: readonly { id: number; sequenceId: number; beatId: number }[],
    staying: readonly { sequenceId: number; beatId: number }[],
    landing: (beatId: number) => { to: number; at: number } | null,
): CameraCutCarry {
    const taken = new Set(staying.map((s) => `${s.sequenceId}:${s.beatId}`));
    const winners = new Map<string, { id: number; at: number }>();
    const dropped: number[] = [];
    for (const shot of shots) {
        const land = landing(shot.beatId);
        const key = land ? `${shot.sequenceId}:${land.to}` : null;
        if (!land || !key || taken.has(key)) {
            dropped.push(shot.id);
            continue;
        }
        const best = winners.get(key);
        if (!best) winners.set(key, { id: shot.id, at: land.at });
        else if (
            land.at > best.at ||
            (land.at === best.at && shot.id > best.id)
        ) {
            dropped.push(best.id);
            winners.set(key, { id: shot.id, at: land.at });
        } else dropped.push(shot.id);
    }
    const moved = [...winners].map(([key, { id }]) => ({
        cutId: id,
        toBeatId: Number(key.split(":")[1]),
    }));
    return {
        moved: moved.sort((a, b) => a.cutId - b.cutId),
        dropped: dropped.sort((a, b) => a - b),
    };
}

/** The shots on beats that stay, in the sequences `shots` are in. */
async function stayingShots(
    tx: DbTransaction,
    shots: readonly { sequenceId: number }[],
    beatIds: ReadonlySet<number>,
) {
    const sequences = [...new Set(shots.map((s) => s.sequenceId))];
    const rows = await tx
        .select({
            sequenceId: schema.cinema_shots.sequence_id,
            beatId: schema.cinema_shots.beat_id,
        })
        .from(schema.cinema_shots)
        .where(inArray(schema.cinema_shots.sequence_id, sequences))
        .all();
    return rows.filter((r) => !beatIds.has(r.beatId));
}

/** Writes a carry: the losers go first, so no two shots share a beat at any point. */
async function applyCarry(tx: DbTransaction, carry: CameraCutCarry) {
    if (carry.dropped.length > 0)
        await tx
            .delete(schema.cinema_shots)
            .where(inArray(schema.cinema_shots.id, carry.dropped))
            .run();
    for (const { cutId, toBeatId } of carry.moved)
        await tx
            .update(schema.cinema_shots)
            .set({ beat_id: toBeatId })
            .where(eq(schema.cinema_shots.id, cutId))
            .run();
}

/**
 * Carries the shots on beats about to be deleted forward to the first surviving beat after them
 * (ADR 0021 D-3). Call it in the deletion's transaction, before the beats go, so one undo restores
 * both. A shot with no beat after it is deleted. `cinema_shots.beat_id`'s cascade is the backstop.
 */
export async function carryCameraCutsPastDeletedBeatsInTransaction({
    tx,
    beatIds,
}: {
    tx: DbTransaction;
    beatIds: ReadonlySet<number>;
}): Promise<CameraCutCarry> {
    const shots = await shotsOn(tx, beatIds);
    if (shots.length === 0) return NOTHING_CARRIED;
    const { order, nextBeat } = await beatsAfterDeletion(tx, beatIds);
    const carry = planCameraCutCarry(
        shots,
        await stayingShots(tx, shots, beatIds),
        (beatId) => {
            const to = nextBeat.get(beatId) ?? null;
            return to === null ? null : { to, at: order.get(beatId)! };
        },
    );
    await applyCarry(tx, carry);
    return carry;
}

/**
 * Moves the shots on `beatIds` to the surviving beat nearest each one's time, before a caller
 * deletes those beats as part of replacing them all (a tempo edit in the audio editor, a MusicXML
 * import), as cues move. Call it after the new beats exist, in the deletion's transaction.
 */
export async function remapCameraCutsOntoReplacementBeatsInTransaction({
    tx,
    beatIds,
}: {
    tx: DbTransaction;
    beatIds: ReadonlySet<number>;
}): Promise<CameraCutCarry> {
    const shots = await shotsOn(tx, beatIds);
    if (shots.length === 0) return NOTHING_CARRIED;
    const nearest = nearestSurvivingBeatByTime(
        await tx
            .select({
                id: schema.beats.id,
                position: schema.beats.position,
                duration: schema.beats.duration,
            })
            .from(schema.beats)
            .orderBy(asc(schema.beats.position))
            .all(),
        beatIds,
    );
    const carry = planCameraCutCarry(
        shots,
        await stayingShots(tx, shots, beatIds),
        (beatId) => nearest.get(beatId) ?? null,
    );
    await applyCarry(tx, carry);
    return carry;
}

/** A history row that puts back a row of the camera lane's tables, as the history triggers write it */
const CAMERA_LANE_ROW =
    /^(?:DELETE FROM|UPDATE|INSERT INTO) "cinema_(?:sequences|shots)"/;

/** Whether the top step of the undo or redo stack only changes the camera lane. */
export async function topStepIsCameraLaneOnly(
    conn: DbConnection,
    type: "undo" | "redo",
): Promise<boolean> {
    const table = type === "undo" ? schema.history_undo : schema.history_redo;
    const top = await conn
        .select({ group: max(table.history_group) })
        .from(table)
        .get();
    if (top?.group == null) return false;
    const rows = await conn
        .select({ sql: table.sql })
        .from(table)
        .where(eq(table.history_group, top.group));
    return (
        rows.length > 0 && rows.every((row) => CAMERA_LANE_ROW.test(row.sql))
    );
}
