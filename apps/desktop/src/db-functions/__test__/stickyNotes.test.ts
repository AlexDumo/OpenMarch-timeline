import { describe, expect } from "vitest";
import { asc, sql } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { getTestWithHistory } from "@/test/history";
import type { NoteContent, NoteWhen } from "@/stickyNotes/noteModel";
import { deleteBeats } from "../beat";
import { performRedo, performUndo } from "../history";
import { getPagesInOrder } from "../page";
import { addPageFlag, deletePageFlags } from "../pageFlags";
import {
    createStickyNote,
    deleteStickyNote,
    getStickyNotes,
    updateStickyNote,
} from "../stickyNotes";

const content = (when: NoteWhen): NoteContent => ({
    x: 1.5,
    y: 30,
    width: 18,
    height: 4,
    text: "<p>Watch the <strong>drum major</strong></p>",
    textSize: "medium",
    color: "yellow",
    when,
});

const beatIds = async (db: DbConnection) =>
    (
        await db
            .select({ id: schema.beats.id })
            .from(schema.beats)
            .orderBy(asc(schema.beats.position))
            .all()
    ).map((b) => b.id);

const pagesOf = async (db: DbConnection) =>
    (await getPagesInOrder({ tx: db })).map((p) => p.id);

const fileVersion = async (db: DbConnection) =>
    (
        await db
            .select({ version: sql<number>`user_version` })
            .from(sql`pragma_user_version`)
            .get()
    )?.version;

const whens = async (db: DbConnection) =>
    (await getStickyNotes({ db })).map((n) => n.when);

describeDbTests("sticky notes", (it) => {
    const testWithHistory = getTestWithHistory(it, [
        schema.sticky_notes,
        schema.pages,
        schema.beats,
    ]);

    testWithHistory(
        "saves, changes and deletes a note, each one undo step",
        async ({ db, marchersAndPages, expectNumberOfChanges }) => {
            void marchersAndPages;
            const start = await expectNumberOfChanges.getDatabaseState(db);
            const b = await beatIds(db);
            const note = content({ kind: "count", beatId: b[4]! });
            const id = await createStickyNote({ db, note });
            expect(await getStickyNotes({ db })).toEqual([{ id, ...note }]);
            await updateStickyNote({
                db,
                id,
                change: { color: "blue", when: { kind: "show" } },
            });
            expect(await getStickyNotes({ db })).toEqual([
                { id, ...note, color: "blue", when: { kind: "show" } },
            ]);
            // Nothing changed: no undo step
            await updateStickyNote({ db, id, change: { color: "blue" } });
            await expectNumberOfChanges.test(db, 2, start);
            await deleteStickyNote({ db, id });
            expect(await getStickyNotes({ db })).toEqual([]);
            await performUndo(db);
            expect(await getStickyNotes({ db })).toHaveLength(1);
        },
    );

    it("marks the file so older apps don't open it, only once it has a note", async ({
        db,
        marchersAndPages,
    }) => {
        void marchersAndPages;
        expect(await fileVersion(db)).not.toBe(27);
        await createStickyNote({ db, note: content({ kind: "show" }) });
        expect(await fileVersion(db)).toBe(27);
    });

    describe("following page and count edits", () => {
        it("shortens a run of pages, and deletes a note on nothing else, in the page's undo step", async ({
            db,
            marchersAndPages,
        }) => {
            void marchersAndPages;
            const p = await pagesOf(db);
            const run = (first: number, last: number): NoteWhen => ({
                kind: "pages",
                firstPageId: p[first]!,
                lastPageId: p[last]!,
            });
            await createStickyNote({ db, note: content(run(1, 3)) });
            await createStickyNote({ db, note: content(run(3, 3)) });
            await deletePageFlags({ db, pageIds: new Set([p[3]!]) });
            expect(await whens(db)).toEqual([run(1, 2)]);
            await performUndo(db);
            expect(await whens(db)).toEqual([run(1, 3), run(3, 3)]);
            await performRedo(db);
            expect(await whens(db)).toEqual([run(1, 2)]);
        });

        it("keeps a note on both halves of a split page", async ({
            db,
            marchersAndPages,
        }) => {
            void marchersAndPages;
            const p = await pagesOf(db);
            const note = content({
                kind: "pages",
                firstPageId: p[1]!,
                lastPageId: p[1]!,
            });
            await createStickyNote({ db, note });
            const rows = await getPagesInOrder({ tx: db });
            const order = await beatIds(db);
            const start = order.indexOf(rows[1]!.start_beat);
            const end = order.indexOf(rows[2]!.start_beat);
            // Inside page 1's move
            await addPageFlag({ db, beat: Math.floor((start + end) / 2) });
            const after = await pagesOf(db);
            expect(after).toHaveLength(p.length + 1);
            expect(await whens(db)).toEqual([
                {
                    kind: "pages",
                    firstPageId: after[1],
                    lastPageId: after[2],
                },
            ]);
        });

        it("moves a deleted count's note to the next count", async ({
            db,
            marchersAndPages,
        }) => {
            void marchersAndPages;
            const b = await beatIds(db);
            await createStickyNote({
                db,
                note: content({ kind: "count", beatId: b[4]! }),
            });
            await deleteBeats({ db, beatIds: new Set([b[4]!]) });
            expect(await whens(db)).toEqual([{ kind: "count", beatId: b[5] }]);
        });
    });
});
