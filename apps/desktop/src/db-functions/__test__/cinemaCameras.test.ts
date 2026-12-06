import { describe, expect } from "vitest";
import { eq, sql } from "drizzle-orm";
import { ZodError } from "zod";
import { STAGE_CAMERA_STARTS, type StageCameraRig } from "@openmarch/core";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { performRedo, performUndo } from "../history";
import {
    applyStageCameraEdit,
    getStageCameraUses,
    getStageCameras,
    StageCameraInUseError,
    StageCamerasFullError,
} from "../cinemaCameras";
import { MAX_STAGE_CAMERAS } from "@/view3d/core/stageCameraEdits";

/** A copied 3D View camera with everything a saved view can carry (ADR 0021 D-9). */
const fromView: StageCameraRig = {
    rig: {
        kind: "pose",
        pose: {
            position: [12, 8, 30],
            target: [0, 1, -20],
            fovDeg: 32,
            rollDeg: -7.5,
            lens: "eye",
            eyeWidthDeg: 110,
            focus: { fStop: 2.8, on: { kind: "distance", meters: 40 } },
        },
    },
};
const pressBox = STAGE_CAMERA_STARTS[0]!.camera;

const names = async (db: DbConnection, venue?: string) =>
    (await getStageCameras({ db }))
        .filter((c) => venue === undefined || c.venue === venue)
        .map((c) => c.name);

const create = (
    db: DbConnection,
    venue: string,
    cameras: { name: string; camera: StageCameraRig }[],
) => applyStageCameraEdit({ db, edit: { kind: "create", venue, cameras } });

/** A sequence with one shot on `cameraId`, on the first beat. */
async function shotOn(db: DbConnection, cameraId: number, sequence: string) {
    const beat = await db
        .select({ id: schema.beats.id })
        .from(schema.beats)
        .orderBy(schema.beats.position)
        .limit(1)
        .get();
    const seq = await db
        .insert(schema.cinema_sequences)
        .values({ name: sequence })
        .returning({ id: schema.cinema_sequences.id })
        .get();
    await db
        .insert(schema.cinema_shots)
        .values({
            sequence_id: seq.id,
            beat_id: beat!.id,
            camera_id: cameraId,
            shot_json: JSON.stringify({
                subject: { kind: "band" },
                tightness: "wide",
                move: "hold",
            }),
        })
        .run();
}

describeDbTests("stage cameras", (it) => {
    it("makes cameras in a venue and reads them back with roll, lens and focus", async ({
        db,
    }) => {
        const ids = await create(db, "hs", [
            { name: "Drum major", camera: fromView },
            { name: "Press box", camera: pressBox },
        ]);
        expect(ids).toHaveLength(2);
        const cameras = await getStageCameras({ db });
        expect(cameras.map((c) => [c.venue, c.name, c.camera])).toEqual([
            ["hs", "Drum major", fromView],
            ["hs", "Press box", pressBox],
        ]);
        // In list order, after what's there
        const [more] = await create(db, "hs", [
            { name: "End zone", camera: STAGE_CAMERA_STARTS[2]!.camera },
        ]);
        const all = await getStageCameras({ db });
        expect(all.at(-1)!.id).toBe(more);
        expect(all.map((c) => c.sort)).toEqual([1, 2, 3]);
    });

    it("makes each edit one undo step, and redo puts it back", async ({
        db,
    }) => {
        const [id] = await create(db, "hs", [
            { name: "Camera 1", camera: pressBox },
        ]);
        await applyStageCameraEdit({
            db,
            edit: { kind: "rename", id: id!, name: "Wide" },
        });
        await applyStageCameraEdit({
            db,
            edit: { kind: "setRig", id: id!, camera: fromView },
        });
        await applyStageCameraEdit({ db, edit: { kind: "delete", id: id! } });
        expect(await getStageCameras({ db })).toEqual([]);

        // Undo steps back through the delete, the update and the rename
        await performUndo(db);
        let [camera] = await getStageCameras({ db });
        expect([camera!.id, camera!.name, camera!.camera]).toEqual([
            id,
            "Wide",
            fromView,
        ]);
        await performUndo(db);
        [camera] = await getStageCameras({ db });
        expect([camera!.name, camera!.camera]).toEqual(["Wide", pressBox]);
        await performUndo(db);
        expect(await names(db)).toEqual(["Camera 1"]);
        await performUndo(db);
        expect(await getStageCameras({ db })).toEqual([]);

        await performRedo(db);
        await performRedo(db);
        expect(await names(db)).toEqual(["Wide"]);
    });

    it("copies a venue's cameras into another as new rows, and one undo takes them back", async ({
        db,
    }) => {
        const originals = await create(db, "hs", [
            { name: "Drum major", camera: fromView },
            { name: "Press box", camera: pressBox },
        ]);
        await create(db, "college", [{ name: "Tower", camera: pressBox }]);
        const copies = await applyStageCameraEdit({
            db,
            edit: { kind: "copyVenue", from: "hs", to: "college" },
        });
        expect(copies).toHaveLength(2);
        expect(copies.some((id) => originals.includes(id))).toBe(false);
        const college = (await getStageCameras({ db })).filter(
            (c) => c.venue === "college",
        );
        expect(college.map((c) => [c.name, c.camera])).toEqual([
            ["Tower", pressBox],
            ["Drum major", fromView],
            ["Press box", pressBox],
        ]);
        // The originals stay where they were
        expect(await names(db, "hs")).toEqual(["Drum major", "Press box"]);

        await performUndo(db);
        expect(await names(db, "college")).toEqual(["Tower"]);
    });

    it("copying from a venue with no cameras, or onto itself, changes nothing", async ({
        db,
    }) => {
        await create(db, "hs", [{ name: "Press box", camera: pressBox }]);
        expect(
            await applyStageCameraEdit({
                db,
                edit: { kind: "copyVenue", from: "gym", to: "hs" },
            }),
        ).toEqual([]);
        expect(
            await applyStageCameraEdit({
                db,
                edit: { kind: "copyVenue", from: "hs", to: "hs" },
            }),
        ).toEqual([]);
        expect(
            await applyStageCameraEdit({
                db,
                edit: { kind: "rename", id: 999, name: "Nobody" },
            }),
        ).toEqual([]);
        expect(await names(db)).toEqual(["Press box"]);
        // None of them made an undo step: one undo takes back the create
        await performUndo(db);
        expect(await names(db)).toEqual([]);
    });

    it("renaming to the same name or updating to the same view makes no undo step", async ({
        db,
    }) => {
        const [id] = await create(db, "hs", [
            { name: "Press box", camera: fromView },
        ]);
        expect(
            await applyStageCameraEdit({
                db,
                edit: { kind: "rename", id: id!, name: "Press box" },
            }),
        ).toEqual([]);
        expect(
            await applyStageCameraEdit({
                db,
                edit: { kind: "setRig", id: id!, camera: fromView },
            }),
        ).toEqual([]);
        // Only the create is in the history
        await performUndo(db);
        expect(await names(db)).toEqual([]);
    });

    it("refuses to delete a camera that shots use, naming their sequences", async ({
        db,
    }) => {
        const [used, free] = await create(db, "hs", [
            { name: "Used", camera: pressBox },
            { name: "Free", camera: pressBox },
        ]);
        await shotOn(db, used!, "Winds");
        expect(await getStageCameraUses({ db })).toEqual(
            new Map([[used!, ["Winds"]]]),
        );

        const refused = applyStageCameraEdit({
            db,
            edit: { kind: "delete", id: used! },
        });
        await expect(refused).rejects.toBeInstanceOf(StageCameraInUseError);
        await expect(refused).rejects.toMatchObject({ sequences: ["Winds"] });
        expect(await names(db)).toEqual(["Used", "Free"]);

        // Another camera still deletes
        await applyStageCameraEdit({ db, edit: { kind: "delete", id: free! } });
        expect(await names(db)).toEqual(["Used"]);
    });

    it("the foreign key refuses a delete that skips the check", async ({
        db,
    }) => {
        const [id] = await create(db, "hs", [
            { name: "Used", camera: pressBox },
        ]);
        await shotOn(db, id!, "Guard");
        const error: unknown = await db
            .delete(schema.cinema_cameras)
            .where(eq(schema.cinema_cameras.id, id!))
            .run()
            .then(
                () => null,
                (e: unknown) => e,
            );
        expect(String((error as Error | null)?.cause ?? error)).toMatch(
            /FOREIGN KEY/,
        );
        expect(await names(db)).toEqual(["Used"]);
    });

    it("refuses an edit that doesn't match the schema", async ({ db }) => {
        await expect(
            applyStageCameraEdit({
                db,
                edit: { kind: "rename", id: 1, name: "   " },
            }),
        ).rejects.toBeInstanceOf(ZodError);
        await expect(
            create(db, "hs", [
                {
                    name: "Nested",
                    camera: { rig: { kind: "camera", id: 1 } } as never,
                },
            ]),
        ).rejects.toBeInstanceOf(ZodError);
        expect(await getStageCameras({ db })).toEqual([]);
    });

    it("refuses more than a venue can hold, and writes none of them", async ({
        db,
    }) => {
        const many = Array.from({ length: MAX_STAGE_CAMERAS }, (_, i) => ({
            name: `Camera ${i + 1}`,
            camera: pressBox,
        }));
        await create(db, "hs", many);
        await expect(
            create(db, "hs", [{ name: "One more", camera: pressBox }]),
        ).rejects.toBeInstanceOf(StageCamerasFullError);
        expect(await names(db, "hs")).toHaveLength(MAX_STAGE_CAMERAS);
    });

    it("skips a row this build can't read", async ({ db }) => {
        await create(db, "hs", [{ name: "Fine", camera: pressBox }]);
        await db.run(
            sql`INSERT INTO cinema_cameras (venue, name, rig_json) VALUES ('hs', 'Later build', '{"rig":{"kind":"drone"}}')`,
        );
        expect(await names(db)).toEqual(["Fine"]);
    });
});
