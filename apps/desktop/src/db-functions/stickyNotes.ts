/**
 * Sticky notes on the field (ADR 0029, table `sticky_notes`). Every write is one undo step, and an
 * edit that changes nothing leaves none. The first note writes file version 27.
 *
 * A note follows page and count edits in the same undo step: deleting a page takes it out of the
 * notes on it (a note on nothing else goes with it), splitting one keeps its notes on both halves
 * (`addPageFlagInTransaction`), and a deleted count's notes move to the next count.
 */
import { asc, eq, inArray } from "drizzle-orm";
import { schema } from "@/global/database/db";
import {
    NOTE_COLORS,
    NOTE_SIZES,
    type NoteColor,
    type NoteContent,
    type NoteSize,
    type NoteWhen,
    type StickyNote,
} from "@/stickyNotes/noteModel";
import type { DbConnection, DbTransaction } from "./types";
import { transactionWithHistory } from "./history";
import { NothingToDo } from "./timelineErrors";
import { storedBeatIdInTransaction } from "./endlessCounts";
import { beatsAfterDeletion } from "./cues";
import { nearestSurvivingBeatByTime } from "./itemBeatRemap";
import { markStickyNoteModelInTransaction } from "./timelineLanes";

type NoteRow = typeof schema.sticky_notes.$inferSelect;

/** `stored` when this build knows it, else `fallback` (a later build's) */
const known = <T extends string>(
    values: readonly T[],
    stored: string,
    fallback: T,
): T => values.find((v) => v === stored) ?? fallback;

const whenOf = (row: NoteRow): NoteWhen =>
    row.beat_id !== null
        ? { kind: "count", beatId: row.beat_id }
        : row.first_page_id !== null && row.last_page_id !== null
          ? {
                kind: "pages",
                firstPageId: row.first_page_id,
                lastPageId: row.last_page_id,
            }
          : { kind: "show" };

const noteOf = (row: NoteRow): StickyNote => ({
    id: row.id,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    text: row.text,
    textSize: known<NoteSize>(NOTE_SIZES, row.text_size, "medium"),
    color: known<NoteColor>(NOTE_COLORS, row.color, "yellow"),
    when: whenOf(row),
});

/** Every note, oldest first: a later one draws over an earlier one */
export async function getStickyNotes({
    db,
}: {
    db: DbConnection | DbTransaction;
}): Promise<StickyNote[]> {
    const rows = await db
        .select()
        .from(schema.sticky_notes)
        .orderBy(asc(schema.sticky_notes.id))
        .all();
    return rows.map(noteOf);
}

/** `when`'s columns. A count past the stored ones has the counts up to it stored first */
async function whenColumns(tx: DbTransaction, when: NoteWhen) {
    return {
        beat_id:
            when.kind === "count"
                ? await storedBeatIdInTransaction({ tx, beatId: when.beatId })
                : null,
        first_page_id: when.kind === "pages" ? when.firstPageId : null,
        last_page_id: when.kind === "pages" ? when.lastPageId : null,
    };
}

/** Puts `note` on the field, as one undo step. Returns its id. */
export async function createStickyNote({
    db,
    note,
}: {
    db: DbConnection;
    note: NoteContent;
}): Promise<number> {
    return await transactionWithHistory(db, "createStickyNote", async (tx) => {
        const { when, textSize, ...rest } = note;
        const row = await tx
            .insert(schema.sticky_notes)
            .values({
                ...rest,
                text_size: textSize,
                ...(await whenColumns(tx, when)),
            })
            .returning({ id: schema.sticky_notes.id })
            .get();
        await markStickyNoteModelInTransaction(tx);
        return row.id;
    });
}

/** Changes what `change` names on note `id`, as one undo step; none when it's all as it was. */
export async function updateStickyNote({
    db,
    id,
    change,
}: {
    db: DbConnection;
    id: number;
    change: Partial<NoteContent>;
}): Promise<void> {
    try {
        await transactionWithHistory(db, "updateStickyNote", async (tx) => {
            const row = await tx
                .select()
                .from(schema.sticky_notes)
                .where(eq(schema.sticky_notes.id, id))
                .get();
            // Gone, undone or deleted elsewhere
            if (!row) throw new NothingToDo(undefined);
            const { when, textSize, ...rest } = change;
            const set: Partial<NoteRow> = {
                ...rest,
                ...(textSize ? { text_size: textSize } : {}),
                ...(when ? await whenColumns(tx, when) : {}),
            };
            const keys = Object.keys(set) as (keyof NoteRow)[];
            if (keys.every((key) => set[key] === row[key]))
                throw new NothingToDo(undefined);
            await tx
                .update(schema.sticky_notes)
                .set(set)
                .where(eq(schema.sticky_notes.id, id))
                .run();
        });
    } catch (error) {
        if (!(error instanceof NothingToDo)) throw error;
    }
}

/** Deletes note `id`, as one undo step. */
export async function deleteStickyNote({
    db,
    id,
}: {
    db: DbConnection;
    id: number;
}): Promise<void> {
    await transactionWithHistory(db, "deleteStickyNote", async (tx) => {
        await tx
            .delete(schema.sticky_notes)
            .where(eq(schema.sticky_notes.id, id))
            .run();
    });
}

/* ==================== Following page and count edits ==================== */

/**
 * Takes the notes off pages about to be deleted: a range loses those pages, and a note on no other
 * page is deleted. Call it in the deletion's transaction, before the pages go.
 */
export async function takeNotesOffPagesInTransaction({
    tx,
    pageIds,
}: {
    tx: DbTransaction;
    pageIds: ReadonlySet<number>;
}): Promise<void> {
    if (pageIds.size === 0) return;
    const onPages = (await getStickyNotes({ db: tx })).flatMap((note) =>
        note.when.kind === "pages" &&
        (pageIds.has(note.when.firstPageId) ||
            pageIds.has(note.when.lastPageId))
            ? [{ id: note.id, ...note.when }]
            : [],
    );
    if (onPages.length === 0) return;
    const pages = (
        await tx
            .select({ id: schema.pages.id })
            .from(schema.pages)
            .innerJoin(
                schema.beats,
                eq(schema.beats.id, schema.pages.start_beat),
            )
            .orderBy(asc(schema.beats.position))
            .all()
    ).map((p) => p.id);
    for (const { id, firstPageId, lastPageId } of onPages) {
        const left = pages
            .slice(pages.indexOf(firstPageId), pages.indexOf(lastPageId) + 1)
            .filter((page) => !pageIds.has(page));
        if (left.length === 0)
            await tx
                .delete(schema.sticky_notes)
                .where(eq(schema.sticky_notes.id, id))
                .run();
        else
            await tx
                .update(schema.sticky_notes)
                .set({
                    first_page_id: left[0]!,
                    last_page_id: left[left.length - 1]!,
                })
                .where(eq(schema.sticky_notes.id, id))
                .run();
    }
}

const notesOnBeats = async (tx: DbTransaction, beatIds: ReadonlySet<number>) =>
    beatIds.size === 0
        ? []
        : await tx
              .select({
                  id: schema.sticky_notes.id,
                  beatId: schema.sticky_notes.beat_id,
              })
              .from(schema.sticky_notes)
              .where(inArray(schema.sticky_notes.beat_id, [...beatIds]))
              .all();

/** Moves each of `notes` to the beat `to` gives; one with none is left for the cascade */
async function moveNotesToBeats(
    tx: DbTransaction,
    notes: readonly { id: number; beatId: number | null }[],
    to: (beatId: number) => number | null | undefined,
) {
    for (const { id, beatId } of notes) {
        const target = to(beatId!);
        if (target == null) continue;
        await tx
            .update(schema.sticky_notes)
            .set({ beat_id: target })
            .where(eq(schema.sticky_notes.id, id))
            .run();
    }
}

/**
 * Moves the notes on beats about to be deleted to the next surviving beat, or the show's last one
 * when none is after them: what was written isn't lost with a count. Call it in the deletion's
 * transaction, before the beats go.
 */
export async function carryNotesPastDeletedBeatsInTransaction({
    tx,
    beatIds,
}: {
    tx: DbTransaction;
    beatIds: ReadonlySet<number>;
}): Promise<void> {
    const notes = await notesOnBeats(tx, beatIds);
    if (notes.length === 0) return;
    const { order, nextBeat } = await beatsAfterDeletion(tx, beatIds);
    const last = [...order.keys()].filter((id) => !beatIds.has(id)).at(-1);
    await moveNotesToBeats(tx, notes, (id) => nextBeat.get(id) ?? last);
}

/**
 * Moves the notes on `beatIds` to the surviving beat nearest each one's time, before a caller
 * deletes those beats as part of replacing them all, as cues move.
 */
export async function remapNotesOntoReplacementBeatsInTransaction({
    tx,
    beatIds,
}: {
    tx: DbTransaction;
    beatIds: ReadonlySet<number>;
}): Promise<void> {
    const notes = await notesOnBeats(tx, beatIds);
    if (notes.length === 0) return;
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
    await moveNotesToBeats(tx, notes, (id) => nearest.get(id)?.to);
}
