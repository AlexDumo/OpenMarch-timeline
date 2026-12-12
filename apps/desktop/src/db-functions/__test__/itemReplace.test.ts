import { describe, expect } from "vitest";
import { createResolver } from "@openmarch/core";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { getTestWithHistory } from "@/test/history";
import { readTimelineTables } from "@/timeline/timelineRows";
import { performRedo, performUndo } from "../history";
import { moveMarchersInTarget } from "../timelineMoves";
import {
    createItems,
    getItemGeometry,
    getItems,
    setItemGeometry,
    updateItems,
    type NewItemArgs,
} from "../items";
import {
    MIN_REPLACEMENT_SIDE_M,
    replacePropsWithModel,
    replacementSize,
} from "../itemReplace";

/**
 * Replace with a 3D prop (ADR 0010 D-9: a different model is a different item): a new `items`
 * row with the model takes over the old prop's drill, its marchers row, and the old row goes, in
 * one undo step.
 */

const CRATE = "library:crate@" + "a".repeat(64);
const PANEL = "library:panel@" + "b".repeat(64);
/** A crate 0.5 m across, 0.4 m deep and 1 m tall */
const CRATE_SIZE = { width: 0.5, depth: 0.4, height: 1 };
/** A flat floor panel: no height of its own */
const PANEL_SIZE = { width: 2, depth: 1, height: 0 };
const BANNER = "library:banner@" + "c".repeat(64);
/** A flat standing banner: as an imported plane, it has no depth */
const BANNER_SIZE = { width: 2, depth: 0, height: 1 };

const beatsInOrder = async (db: DbConnection) =>
    (
        await db
            .select({ id: schema.beats.id })
            .from(schema.beats)
            .orderBy(schema.beats.position)
            .all()
    ).map((b) => b.id);

const box = (
    beatId: number,
    extra: Partial<NewItemArgs> = {},
): NewItemArgs => ({
    kind: "prop",
    name: "Box",
    surfaceType: "platform",
    home: [100, 100],
    beatId,
    geometry: {
        outlineType: "rectangle",
        width: 3,
        depth: 0.3,
        height: 2,
        rotation: 10,
    },
    ...extra,
});

const positionAt = async (db: DbConnection, marcherId: number, beat: number) =>
    createResolver((await readTimelineTables(db)).snapshot).positionAt(
        marcherId,
        beat,
    );

describe("replacementSize", () => {
    it("matches the old height, the footprint in the model's proportions", () => {
        expect(
            replacementSize({ width: 3, depth: 0.3, height: 2 }, CRATE_SIZE),
        ).toEqual({ width: 1, depth: 0.8, height: 2 });
    });

    it("falls back to the model's own size for a prop with no height", () => {
        expect(
            replacementSize({ width: 3, depth: 3, height: 0 }, CRATE_SIZE),
        ).toEqual(CRATE_SIZE);
    });

    it("falls back to the model's own size for a flat model", () => {
        expect(
            replacementSize({ width: 3, depth: 3, height: 2 }, PANEL_SIZE),
        ).toEqual(PANEL_SIZE);
    });

    it("keeps each side of the footprint at least the smallest one an Outline can have", () => {
        expect(
            replacementSize({ width: 3, depth: 0.3, height: 2 }, BANNER_SIZE),
        ).toEqual({ width: 4, depth: MIN_REPLACEMENT_SIDE_M, height: 2 });
        expect(
            replacementSize(
                { width: 3, depth: 3, height: 0 },
                { width: Number.NaN, depth: -1, height: Number.NaN },
            ),
        ).toEqual({
            width: MIN_REPLACEMENT_SIDE_M,
            depth: MIN_REPLACEMENT_SIDE_M,
            height: 0,
        });
    });
});

describeDbTests("replacePropsWithModel", (it) => {
    const testWithHistory = getTestWithHistory(it, [
        schema.marchers,
        schema.items,
        schema.item_geometry,
        schema.timeline_assignments,
    ]);

    testWithHistory(
        "makes a new prop with the model on the old prop's drill, sized to its height, and removes the old one",
        async ({ db, marchersAndPages }) => {
            expect(marchersAndPages).toBeDefined();
            const beats = await beatsInOrder(db);
            const [old] = await createItems({
                db,
                newItems: [box(beats[0]!)],
            });
            // Moves over pages 1 and 2, and turns and shrinks on beat 9
            await moveMarchersInTarget({
                db,
                target: { kind: "range", start: 1, end: 17 },
                moves: [{ marcherId: old!.marcher_id, x: 300, y: 200 }],
            });
            // Locked after its moves: a lock keeps the field from moving it
            await updateItems({
                db,
                modifiedItems: [
                    {
                        itemId: old!.id,
                        color: "rgba(255, 0, 0, 1)",
                        locked: true,
                    },
                ],
            });
            await setItemGeometry({
                db,
                itemId: old!.id,
                beatId: beats[9]!,
                geometry: {
                    outlineType: "rectangle",
                    width: 3,
                    depth: 0.3,
                    height: 1,
                    rotation: 90,
                    transitionLength: 4,
                },
            });
            const marcherBefore = (await getItems({ db }))[0]!.marcher;

            const [replaced] = await replacePropsWithModel({
                db,
                replacements: [
                    { itemId: old!.id, model: CRATE, sizeM: CRATE_SIZE },
                ],
            });

            const items = await getItems({ db });
            expect(items).toHaveLength(1);
            expect(replaced!.id).toBeGreaterThan(old!.id);
            expect(items[0]).toMatchObject({
                id: replaced!.id,
                marcher_id: old!.marcher_id,
                kind: "prop",
                model: CRATE,
                surface_type: "platform",
                color: "rgba(255, 0, 0, 1)",
                locked: true,
            });
            // Its drill, name and moves are the old prop's
            expect(items[0]!.marcher).toEqual(marcherBefore);
            expect(await positionAt(db, old!.marcher_id, 0)).toEqual([
                100, 100,
            ]);
            expect(await positionAt(db, old!.marcher_id, 17)).toEqual([
                300, 200,
            ]);
            // Each Outline change keeps its count, turn and transition; its height is the old one's
            expect(
                (await getItemGeometry({ db })).map((g) => ({
                    item: g.item_id,
                    beat: g.beat_id,
                    outline: g.outline_type,
                    size: [g.width, g.depth, g.height],
                    rotation: g.rotation,
                    transition: g.transition_length,
                })),
            ).toEqual([
                {
                    item: replaced!.id,
                    beat: beats[0],
                    outline: "rectangle",
                    size: [1, 0.8, 2],
                    rotation: 10,
                    transition: 1,
                },
                {
                    item: replaced!.id,
                    beat: beats[9],
                    outline: "rectangle",
                    size: [0.5, 0.4, 1],
                    rotation: 90,
                    transition: 4,
                },
            ]);
        },
    );

    it("is one undo step that brings the old prop back exactly, and redo replaces it again", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const beats = await beatsInOrder(db);
        const created = await createItems({
            db,
            newItems: [
                box(beats[0]!),
                box(beats[0]!, { name: "Ramp", home: [200, 100] }),
            ],
        });
        const snapshot = async () => ({
            items: await getItems({ db }),
            geometry: await getItemGeometry({ db }),
        });
        const before = await snapshot();

        await replacePropsWithModel({
            db,
            replacements: created.map((item) => ({
                itemId: item.id,
                model: CRATE,
                sizeM: CRATE_SIZE,
            })),
        });
        const after = await snapshot();
        expect(after.items.map((i) => i.model)).toEqual([CRATE, CRATE]);

        await performUndo(db);
        expect(await snapshot()).toEqual(before);
        await performRedo(db);
        expect(await snapshot()).toEqual(after);
    });

    it("leaves a prop that already wears the model as it is", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const beats = await beatsInOrder(db);
        const [item] = await createItems({
            db,
            newItems: [box(beats[0]!, { model: CRATE })],
        });
        const before = await getItems({ db });

        const result = await replacePropsWithModel({
            db,
            replacements: [
                { itemId: item!.id, model: CRATE, sizeM: CRATE_SIZE },
            ],
        });

        expect(result.map((i) => i.id)).toEqual([item!.id]);
        expect(await getItems({ db })).toEqual(before);
    });

    it("replaces a model prop with another model, and a floor prop at the model's own size", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const beats = await beatsInOrder(db);
        const [floor] = await createItems({
            db,
            newItems: [
                box(beats[0]!, {
                    surfaceType: "floor",
                    model: PANEL,
                    geometry: {
                        outlineType: "polygon",
                        width: 4,
                        depth: 2,
                        customOutline: [
                            [0, 0],
                            [1, 0],
                            [0, 1],
                        ],
                    },
                }),
            ],
        });

        const [replaced] = await replacePropsWithModel({
            db,
            replacements: [
                { itemId: floor!.id, model: CRATE, sizeM: CRATE_SIZE },
            ],
        });

        expect(replaced).toMatchObject({ model: CRATE, surface_type: "floor" });
        // A model draws in its own outline: the drawn polygon goes
        expect(await getItemGeometry({ db })).toEqual([
            expect.objectContaining({
                outline_type: "rectangle",
                custom_outline: null,
                width: 0.5,
                depth: 0.4,
                height: 1,
            }),
        ]);
    });

    it("replaces a prop with a model that has no depth, such as a flat standing banner", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const beats = await beatsInOrder(db);
        const [old] = await createItems({ db, newItems: [box(beats[0]!)] });

        const [replaced] = await replacePropsWithModel({
            db,
            replacements: [
                { itemId: old!.id, model: BANNER, sizeM: BANNER_SIZE },
            ],
        });

        expect(replaced).toMatchObject({ model: BANNER });
        expect(await getItemGeometry({ db })).toEqual([
            expect.objectContaining({
                item_id: replaced!.id,
                width: 4,
                depth: MIN_REPLACEMENT_SIDE_M,
                height: 2,
            }),
        ]);
    });

    it("refuses equipment and an item the show doesn't have, changing nothing", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const beats = await beatsInOrder(db);
        const [prop, rifle] = await createItems({
            db,
            newItems: [
                box(beats[0]!),
                {
                    kind: "equipment",
                    name: "Rifle",
                    home: [0, 0],
                    beatId: beats[0]!,
                    geometry: {
                        outlineType: "rectangle",
                        width: 0.1,
                        depth: 1,
                    },
                },
            ],
        });
        const before = await getItems({ db });

        await expect(
            replacePropsWithModel({
                db,
                replacements: [
                    { itemId: prop!.id, model: CRATE, sizeM: CRATE_SIZE },
                    { itemId: rifle!.id, model: CRATE, sizeM: CRATE_SIZE },
                ],
            }),
        ).rejects.toThrow(/only a prop/i);
        await expect(
            replacePropsWithModel({
                db,
                replacements: [
                    { itemId: 9999, model: CRATE, sizeM: CRATE_SIZE },
                ],
            }),
        ).rejects.toThrow(/no item/i);
        expect(await getItems({ db })).toEqual(before);
    });
});
