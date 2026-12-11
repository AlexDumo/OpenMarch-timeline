/**
 * Cues that follow a tag or a section (ADR 0015, amendment 2026-12-08; fork #1621).
 */
import { describe, expect } from "vitest";
import { asc, eq, sql } from "drizzle-orm";
import { compileCues } from "@openmarch/core";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { getTestWithHistory } from "@/test/history";
import {
    createCues,
    getCues,
    HAND_PICKED_RANK,
    SECTION_RANK,
    updateCues,
} from "../cues";
import { transactionWithHistory } from "../history";
import { deleteTagsInTransaction } from "../tag";

const beatIds = async (db: DbConnection) =>
    (
        await db
            .select({ id: schema.beats.id })
            .from(schema.beats)
            .orderBy(asc(schema.beats.position))
            .all()
    )
        .map((b) => b.id)
        .slice(1);

const fileVersion = async (db: DbConnection) =>
    (
        await db
            .select({ version: sql<number>`user_version` })
            .from(sql`pragma_user_version`)
            .get()
    )?.version;

const addTag = async (
    db: DbConnection,
    name: string,
    marcherIds: number[],
    sortOrder: number | null = null,
) => {
    const tag = await db
        .insert(schema.tags)
        .values({ name, sort_order: sortOrder })
        .returning()
        .get();
    for (const marcher_id of marcherIds)
        await db
            .insert(schema.marcher_tags)
            .values({ marcher_id, tag_id: tag.id })
            .run();
    return tag.id;
};

/** The look `marcherId` has at count `count` when the show's cues compile. */
const lookAt = async (db: DbConnection, marcherId: number, count: number) => {
    const beats = (
        await db
            .select({ id: schema.beats.id, duration: schema.beats.duration })
            .from(schema.beats)
            .orderBy(asc(schema.beats.position))
            .all()
    ).slice(1);
    const marchers = await db
        .select({ id: schema.marchers.id, section: schema.marchers.section })
        .from(schema.marchers)
        .all();
    const compiled = compileCues({
        beats,
        marchers: marchers.map((m) => ({ ...m, carries: "winds" as const })),
        cues: await getCues({ db }),
    });
    return compiled
        .segments(marcherId, "look")
        .find((s) => s.from <= count && count < s.to)?.value;
};

describeDbTests("following cues", (it) => {
    const testWithHistory = getTestWithHistory(it, [
        schema.cues,
        schema.cue_marchers,
        schema.tags,
        schema.marcher_tags,
        schema.marchers,
    ]);

    describe("a cue that follows a tag", () => {
        testWithHistory(
            "stores no performers, reads the tag's members, and writes the file as 25",
            async ({ db, marchersAndPages }) => {
                const [m1, m2, m3] = marchersAndPages.expectedMarchers;
                const tagId = await addTag(db, "Rifles", [m1!.id, m2!.id]);
                const [beat] = await beatIds(db);
                expect(await fileVersion(db)).toBeLessThan(25);
                const [created] = await createCues({
                    db,
                    newCues: [
                        {
                            type: "look",
                            beatId: beat!,
                            value: "builtin:look.guard",
                            // ignored: the tag's members are its performers
                            marcherIds: [m3!.id],
                            tagId,
                            label: "Rifles",
                        },
                    ],
                });
                expect(created).toMatchObject({
                    tagId,
                    section: null,
                    marcherIds: [m1!.id, m2!.id].sort((a, b) => a - b),
                });
                const rows = await db
                    .select()
                    .from(schema.cue_marchers)
                    .where(eq(schema.cue_marchers.cue_id, created!.id))
                    .all();
                expect(rows).toEqual([]);
                expect(await fileVersion(db)).toBe(25);

                // A marcher who joins the tag gets the cue; one who leaves doesn't
                await db
                    .insert(schema.marcher_tags)
                    .values({ marcher_id: m3!.id, tag_id: tagId })
                    .run();
                await db
                    .delete(schema.marcher_tags)
                    .where(eq(schema.marcher_tags.marcher_id, m1!.id))
                    .run();
                const [read] = await getCues({ db });
                expect(read!.marcherIds).toEqual(
                    [m2!.id, m3!.id].sort((a, b) => a - b),
                );
            },
        );

        testWithHistory(
            "keeps no performers when an edit names some, and goes with its tag",
            async ({ db, marchersAndPages }) => {
                const [m1, m2] = marchersAndPages.expectedMarchers;
                const tagId = await addTag(db, "Rifles", [m1!.id, m2!.id]);
                const [beat, later] = await beatIds(db);
                const [created] = await createCues({
                    db,
                    newCues: [
                        {
                            type: "look",
                            beatId: beat!,
                            value: "builtin:look.guard",
                            marcherIds: [],
                            tagId,
                        },
                    ],
                });
                const [moved] = await updateCues({
                    db,
                    modifiedCues: [
                        {
                            id: created!.id,
                            beatId: later!,
                            marcherIds: [m1!.id],
                        },
                    ],
                });
                expect(moved).toMatchObject({
                    beatId: later,
                    marcherIds: [m1!.id, m2!.id].sort((a, b) => a - b),
                });
                expect(
                    await db.select().from(schema.cue_marchers).all(),
                ).toEqual([]);

                await transactionWithHistory(db, "deleteTags", (tx) =>
                    deleteTagsInTransaction({ tx, tagIds: new Set([tagId]) }),
                );
                expect(await getCues({ db })).toEqual([]);
            },
        );

        testWithHistory(
            "refuses a cue that follows a tag and a section",
            async ({ db }) => {
                const tagId = await addTag(db, "Rifles", []);
                const [beat] = await beatIds(db);
                await expect(
                    createCues({
                        db,
                        newCues: [
                            {
                                type: "look",
                                beatId: beat!,
                                value: "builtin:look.guard",
                                marcherIds: [],
                                tagId,
                                section: "Trumpet",
                            },
                        ],
                    }),
                ).rejects.toThrow();
            },
        );
    });

    describe("a cue that follows a section", () => {
        testWithHistory(
            "reads whoever is in the section now",
            async ({ db, marchersAndPages }) => {
                const [m1, m2] = marchersAndPages.expectedMarchers;
                const [beat] = await beatIds(db);
                await db
                    .update(schema.marchers)
                    .set({ section: "Snare" })
                    .where(eq(schema.marchers.id, m1!.id))
                    .run();
                const [created] = await createCues({
                    db,
                    newCues: [
                        {
                            type: "look",
                            beatId: beat!,
                            value: "builtin:look.guard",
                            marcherIds: [],
                            section: "Snare",
                        },
                    ],
                });
                expect(created).toMatchObject({
                    section: "Snare",
                    rank: SECTION_RANK,
                    marcherIds: [m1!.id],
                });
                await db
                    .update(schema.marchers)
                    .set({ section: "Snare" })
                    .where(eq(schema.marchers.id, m2!.id))
                    .run();
                const [read] = await getCues({ db });
                expect(read!.marcherIds).toEqual(
                    [m1!.id, m2!.id].sort((a, b) => a - b),
                );
            },
        );
    });

    describe("same-count rank", () => {
        testWithHistory(
            "hand-picked beats a tag, the earlier tag in the list beats a later one, and a tag beats a section",
            async ({ db, marchersAndPages }) => {
                const [m1, m2, m3] = marchersAndPages.expectedMarchers;
                for (const m of [m1, m2, m3])
                    await db
                        .update(schema.marchers)
                        .set({ section: "Snare" })
                        .where(eq(schema.marchers.id, m!.id))
                        .run();
                // Soloists sit above Rifles in the Tags list, though made later
                const rifles = await addTag(
                    db,
                    "Rifles",
                    [m1!.id, m2!.id, m3!.id],
                    1,
                );
                const soloists = await addTag(
                    db,
                    "Soloists",
                    [m1!.id, m2!.id],
                    0,
                );
                const [beat] = await beatIds(db);
                const look = (
                    value: string,
                    extra: {
                        tagId?: number;
                        section?: string;
                        marcherIds?: number[];
                    },
                ) => ({
                    type: "look",
                    beatId: beat!,
                    value: `builtin:look.${value}`,
                    marcherIds: extra.marcherIds ?? [],
                    ...extra,
                });
                await createCues({
                    db,
                    newCues: [
                        look("band", { marcherIds: [m1!.id] }),
                        look("guard", { tagId: soloists }),
                        look("band", { tagId: rifles }),
                        look("guard", { section: "Snare" }),
                    ],
                });
                const cues = await getCues({ db });
                expect(cues[0]!.rank).toBe(HAND_PICKED_RANK);
                expect(cues[1]!.rank).toBeGreaterThan(cues[2]!.rank);
                expect(cues[2]!.rank).toBeGreaterThan(SECTION_RANK);

                const count = 2;
                // m1: hand-picked band beats the Soloists' guard
                expect(await lookAt(db, m1!.id, count)).toBe(
                    "builtin:look.band",
                );
                // m2: Soloists (earlier in the list) beat Rifles
                expect(await lookAt(db, m2!.id, count)).toBe(
                    "builtin:look.guard",
                );
                // m3: Rifles beat the section
                expect(await lookAt(db, m3!.id, count)).toBe(
                    "builtin:look.band",
                );
            },
        );
    });
});
