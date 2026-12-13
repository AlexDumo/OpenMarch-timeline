/**
 * Performer cues in the show file (ADR 0015 D-9; the write rules are ADR 0004's).
 *
 * A cue sets one parameter of its performers from a beat on. Storage keeps only what a file can
 * always keep: `type` and `value` are text checked by the compile step in `@openmarch/core`,
 * which ignores a type it doesn't know and flags a value it doesn't know. So a cue a newer build
 * wrote is read, kept and written back untouched. `DatabaseCue` has the shape compile reads
 * (`CueInput`): camelCase, its performers inlined.
 */
import { and, asc, eq, inArray, notExists, sql } from "drizzle-orm";
import type { CueInput } from "@openmarch/core";
import { schema } from "@/global/database/db";
import { DbConnection, DbTransaction } from "./types";
import { afterHistoryCommit, transactionWithHistory } from "./history";
import { nearestSurvivingBeatByTime } from "./itemBeatRemap";
import { storedBeatIdInTransaction } from "./endlessCounts";
import {
    markFollowingCuesInTransaction,
    markPropFacingModelInTransaction,
    markVisibleModelInTransaction,
} from "./timelineLanes";

export interface DatabaseCue {
    id: number;
    /** A cue type (`CueType` in `@openmarch/core`), or one a newer build wrote. */
    type: string;
    beatId: number;
    /** A value of the type: a built-in id (`builtin:...`) or one the show adds. */
    value: string;
    settings: Record<string, unknown>;
    /** Null for a lasting cue; a momentary cue's length in counts, at least 1. */
    length: number | null;
    /** Counts the change takes, at least 1; null is the value's default. */
    transition: number | null;
    /**
     * The performers it applies to, in marcher id order: the stored ones for a hand-picked cue,
     * or whoever is in its tag or section now for a cue that follows one.
     */
    marcherIds: number[];
    /** The tag the cue follows, or null (ADR 0015, amendment 2026-12-08). */
    tagId: number | null;
    /** The section the cue follows, or null. At most one of `tagId` and `section` is set. */
    section: string | null;
    /** Same-count rank (`CueInput.rank`): hand-picked over tags, in Tags list order, over sections. */
    rank: number;
    /** Display only: how the performers were picked, such as "Trumpets". */
    label: string | null;
    notes: string | null;
    createdAt: string;
    updatedAt: string;
}

/** Whether a cue follows a tag or section rather than storing its performers. */
export const isFollowingCue = (cue: {
    tagId?: number | null;
    section?: string | null;
}): boolean => cue.tagId != null || cue.section != null;

/**
 * Same-count ranks (ADR 0015, amendment 2026-12-08): a hand-picked cue beats a tag cue, a tag
 * earlier in the Tags list beats a later one, and a tag cue beats a section cue.
 */
export const HAND_PICKED_RANK = 3_000_000;
export const SECTION_RANK = 1_000_000;
/** A tag's rank: below hand-picked, above sections, higher the earlier it is in the Tags list. */
export const tagRank = (place: number): number =>
    2_000_000 + Math.max(0, 999_999 - place);

export interface NewCueArgs {
    type: string;
    beatId: number;
    value: string;
    /**
     * At least one marcher for a hand-picked cue. Ignored for a cue that follows a tag or section,
     * which stores no performers.
     */
    marcherIds: readonly number[];
    /** The tag the cue follows. At most one of `tagId` and `section`. */
    tagId?: number | null;
    /** The section the cue follows. */
    section?: string | null;
    settings?: Record<string, unknown>;
    length?: number | null;
    transition?: number | null;
    label?: string | null;
    notes?: string | null;
}

/** Fields left out are kept. New `marcherIds` replace the cue's performers. */
export interface ModifiedCueArgs {
    id: number;
    type?: string;
    beatId?: number;
    value?: string;
    marcherIds?: readonly number[];
    settings?: Record<string, unknown>;
    length?: number | null;
    transition?: number | null;
    label?: string | null;
    notes?: string | null;
}

// A stored cue is what compile reads.
const _isCueInput = (cue: DatabaseCue): CueInput => cue;
void _isCueInput;

type RealDatabaseCue = typeof schema.cues.$inferSelect;
type RealNewCue = typeof schema.cues.$inferInsert;

/** Stored settings as an object; anything else a file holds reads as no settings. */
const parseSettings = (json: string): Record<string, unknown> => {
    try {
        const parsed: unknown = JSON.parse(json);
        return parsed !== null &&
            typeof parsed === "object" &&
            !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
};

const serializeSettings = (settings: Record<string, unknown> | undefined) => {
    if (settings === undefined) return "{}";
    if (
        settings === null ||
        typeof settings !== "object" ||
        Array.isArray(settings)
    )
        throw new Error("Cue settings must be an object");
    return JSON.stringify(settings);
};

/** What a cue's performers and rank are read from. */
export interface CueMembers {
    /** Hand-picked cues' stored performers, by cue id. */
    performers: ReadonlyMap<number, number[]>;
    /** Each tag's members, in marcher id order. */
    tagMembers?: ReadonlyMap<number, number[]>;
    /** Each section's members, in marcher id order. */
    sectionMembers?: ReadonlyMap<string, number[]>;
    /** Each tag's place in the Tags list, from 0. */
    tagPlaces?: ReadonlyMap<number, number>;
    /** Each tag's name, which a cue that follows it is labelled by. */
    tagNames?: ReadonlyMap<number, string>;
}

export const realDatabaseCueToDatabaseCue = (
    row: RealDatabaseCue,
    members: CueMembers | ReadonlyMap<number, number[]> = new Map(),
): DatabaseCue => {
    const m: CueMembers =
        members instanceof Map
            ? { performers: members }
            : (members as CueMembers);
    const tagId = row.tag_id ?? null;
    const section = tagId === null ? (row.section ?? null) : null;
    const marcherIds =
        tagId !== null
            ? [...(m.tagMembers?.get(tagId) ?? [])]
            : section !== null
              ? [...(m.sectionMembers?.get(section) ?? [])]
              : (m.performers.get(row.id) ?? []);
    const rank =
        tagId !== null
            ? tagRank(m.tagPlaces?.get(tagId) ?? 999_999)
            : section !== null
              ? SECTION_RANK
              : HAND_PICKED_RANK;
    return {
        id: row.id,
        type: row.type,
        beatId: row.beat_id,
        value: row.value,
        settings: parseSettings(row.settings_json),
        length: row.length,
        transition: row.transition,
        marcherIds,
        tagId,
        section,
        rank,
        // A following cue is named by its group as it is now, so a renamed tag renames its cues
        label:
            tagId !== null
                ? (m.tagNames?.get(tagId) ?? row.label)
                : section !== null
                  ? section
                  : row.label,
        notes: row.notes,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
};

const newCueArgsToRealNewCue = (args: NewCueArgs): RealNewCue => ({
    type: args.type,
    beat_id: args.beatId,
    value: args.value,
    settings_json: serializeSettings(args.settings),
    length: args.length ?? null,
    transition: args.transition ?? null,
    label: args.label ?? null,
    notes: args.notes ?? null,
    tag_id: args.tagId ?? null,
    section: args.tagId != null ? null : (args.section ?? null),
});

/**
 * A new cue as the lanes and compile read it before it is written (a drag's preview), under a
 * stand-in `id`. A following cue's `marcherIds` are its group's members, as the plan gave them.
 */
export const previewOfNewCue = (args: NewCueArgs, id: number): DatabaseCue => {
    const tagId = args.tagId ?? null;
    const section = tagId === null ? (args.section ?? null) : null;
    return {
        id,
        type: args.type,
        beatId: args.beatId,
        value: args.value,
        settings: args.settings ?? {},
        length: args.length ?? null,
        transition: args.transition ?? null,
        marcherIds: [...args.marcherIds],
        tagId,
        section,
        rank:
            tagId !== null
                ? tagRank(999_999)
                : section !== null
                  ? SECTION_RANK
                  : HAND_PICKED_RANK,
        label: args.label ?? null,
        notes: args.notes ?? null,
        createdAt: "",
        updatedAt: "",
    };
};

const assertOneGroup = (args: {
    tagId?: number | null;
    section?: string | null;
}) => {
    if (args.tagId != null && args.section != null)
        throw new Error("A cue follows a tag or a section, not both");
};

const assertHasPerformers = (marcherIds: readonly number[]) => {
    if (new Set(marcherIds).size === 0)
        throw new Error("A cue needs at least one marcher");
};

/** Each cue's performers, in marcher id order. */
const performersByCue = async (
    db: DbConnection | DbTransaction,
    cueIds?: readonly number[],
): Promise<Map<number, number[]>> => {
    const rows = await db
        .select({
            cue_id: schema.cue_marchers.cue_id,
            marcher_id: schema.cue_marchers.marcher_id,
        })
        .from(schema.cue_marchers)
        .where(
            cueIds
                ? inArray(schema.cue_marchers.cue_id, [...cueIds])
                : undefined,
        )
        .orderBy(
            asc(schema.cue_marchers.cue_id),
            asc(schema.cue_marchers.marcher_id),
        )
        .all();
    const performers = new Map<number, number[]>();
    for (const { cue_id, marcher_id } of rows) {
        const list = performers.get(cue_id);
        if (list) list.push(marcher_id);
        else performers.set(cue_id, [marcher_id]);
    }
    return performers;
};

/**
 * Everything a cue's performers and rank come from: the stored performers of `cueIds` (every
 * cue when omitted), and, when any of `rows` follows a tag or section, each tag's and section's
 * members and the Tags list order. A show with no following cue reads nothing more than before,
 * so its cues load as fast as they did.
 */
const cueMembers = async (
    db: DbConnection | DbTransaction,
    rows: readonly Pick<RealDatabaseCue, "tag_id" | "section">[],
    cueIds?: readonly number[],
): Promise<CueMembers> => {
    const performers = await performersByCue(db, cueIds);
    const followsTag = rows.some((r) => r.tag_id !== null);
    const followsSection = rows.some(
        (r) => r.tag_id === null && r.section !== null,
    );
    if (!followsTag && !followsSection) return { performers };
    return {
        performers,
        ...(followsTag && (await tagMembersAndPlaces(db))),
        ...(followsSection && { sectionMembers: await sectionMembersOf(db) }),
    };
};

/** Each tag's members, in marcher id order, and each tag's place in the Tags list. */
const tagMembersAndPlaces = async (db: DbConnection | DbTransaction) => {
    const tagRows = await db
        .select({
            marcher_id: schema.marcher_tags.marcher_id,
            tag_id: schema.marcher_tags.tag_id,
        })
        .from(schema.marcher_tags)
        .orderBy(
            asc(schema.marcher_tags.tag_id),
            asc(schema.marcher_tags.marcher_id),
        )
        .all();
    const tagMembers = new Map<number, number[]>();
    for (const { tag_id, marcher_id } of tagRows) {
        const list = tagMembers.get(tag_id);
        if (list) list.push(marcher_id);
        else tagMembers.set(tag_id, [marcher_id]);
    }
    const tags = await db
        .select({
            id: schema.tags.id,
            sort_order: schema.tags.sort_order,
            name: schema.tags.name,
        })
        .from(schema.tags)
        .all();
    const tagPlaces = new Map(
        tagsInListOrder(tags).map((tag, place) => [tag.id, place]),
    );
    const tagNames = new Map(
        tags.flatMap((tag) => (tag.name ? [[tag.id, tag.name] as const] : [])),
    );
    return { tagMembers, tagPlaces, tagNames };
};

/** Each section's members, in marcher id order. */
const sectionMembersOf = async (db: DbConnection | DbTransaction) => {
    const sectionRows = await db
        .select({ id: schema.marchers.id, section: schema.marchers.section })
        .from(schema.marchers)
        .orderBy(asc(schema.marchers.id))
        .all();
    const sectionMembers = new Map<string, number[]>();
    for (const { id, section } of sectionRows) {
        const list = sectionMembers.get(section);
        if (list) list.push(id);
        else sectionMembers.set(section, [id]);
    }
    return sectionMembers;
};

/** Tags in the Tags list order: by `sort_order` (unset last), then by id. */
export const tagsInListOrder = <
    T extends { id: number; sort_order: number | null },
>(
    tags: readonly T[],
): T[] =>
    [...tags].sort(
        (a, b) =>
            (a.sort_order ?? Infinity) - (b.sort_order ?? Infinity) ||
            a.id - b.id,
    );

/** Every cue, in id order (newest last), with its performers. */
export async function getCues({
    db,
}: {
    db: DbConnection | DbTransaction;
}): Promise<DatabaseCue[]> {
    const rows = await db
        .select()
        .from(schema.cues)
        .orderBy(asc(schema.cues.id))
        .all();
    const members = await cueMembers(db, rows);
    return rows.map((row) => realDatabaseCueToDatabaseCue(row, members));
}

/** One cue with its performers, or undefined. */
export async function getCueById({
    db,
    id,
}: {
    db: DbConnection | DbTransaction;
    id: number;
}): Promise<DatabaseCue | undefined> {
    const row = await db
        .select()
        .from(schema.cues)
        .where(eq(schema.cues.id, id))
        .get();
    if (!row) return undefined;
    return realDatabaseCueToDatabaseCue(row, await cueMembers(db, [row], [id]));
}

const insertPerformersInTransaction = async (
    tx: DbTransaction,
    cueId: number,
    marcherIds: Iterable<number>,
) => {
    const values = [...new Set(marcherIds)].map((marcher_id) => ({
        cue_id: cueId,
        marcher_id,
    }));
    if (values.length === 0) return;
    await tx.insert(schema.cue_marchers).values(values).run();
    // A cue on a prop (its Facing, its turn) is read only by builds that know it (file version 22)
    const onItem = await tx
        .select({ id: schema.marchers.id })
        .from(schema.marchers)
        .where(
            and(
                inArray(
                    schema.marchers.id,
                    values.map((v) => v.marcher_id),
                ),
                eq(schema.marchers.type, "item"),
            ),
        )
        .get();
    if (onItem) await markPropFacingModelInTransaction(tx);
};

/**
 * Creates cues with their performers. Throws if a cue names no marcher. A cue on an endless beat
 * (`endlessIdOf`, set at the playhead past the stored counts, fork #1545) has the counts up to it
 * stored first, in the same edit.
 */
export const createCuesInTransaction = async ({
    tx,
    newCues,
}: {
    tx: DbTransaction;
    newCues: readonly NewCueArgs[];
}): Promise<DatabaseCue[]> => {
    const created: DatabaseCue[] = [];
    for (const args of newCues) {
        assertOneGroup(args);
        const following = args.tagId != null || args.section != null;
        if (!following) assertHasPerformers(args.marcherIds);
        const beatId = await storedBeatIdInTransaction({
            tx,
            beatId: args.beatId,
        });
        const row = await tx
            .insert(schema.cues)
            .values(newCueArgsToRealNewCue({ ...args, beatId }))
            .returning()
            .get();
        // A following cue stores no performers: it applies to whoever is in its group
        if (following) await markFollowingCuesInTransaction(tx);
        else await insertPerformersInTransaction(tx, row.id, args.marcherIds);
        // Read only by builds that know Visible cues (file version 24)
        if (args.type === "visible") await markVisibleModelInTransaction(tx);
        created.push(
            realDatabaseCueToDatabaseCue(
                row,
                await cueMembers(tx, [row], [row.id]),
            ),
        );
    }
    return created;
};

/**
 * Updates cues. New `marcherIds` replace the performers: the ones removed are deleted and the
 * new ones inserted, so performers that stay keep their rows. Throws if that leaves a cue none.
 * A move onto an endless beat stores the counts up to it first (`createCuesInTransaction`).
 */
export const updateCuesInTransaction = async ({
    tx,
    modifiedCues,
}: {
    tx: DbTransaction;
    modifiedCues: readonly ModifiedCueArgs[];
}): Promise<DatabaseCue[]> => {
    const updated: DatabaseCue[] = [];
    for (const { id, ...args } of modifiedCues) {
        let marcherIds = args.marcherIds;
        const set: Partial<RealNewCue> = {};
        if (args.type !== undefined) set.type = args.type;
        if (args.beatId !== undefined)
            set.beat_id = await storedBeatIdInTransaction({
                tx,
                beatId: args.beatId,
            });
        if (args.value !== undefined) set.value = args.value;
        if (args.settings !== undefined)
            set.settings_json = serializeSettings(args.settings);
        if (args.length !== undefined) set.length = args.length;
        if (args.transition !== undefined) set.transition = args.transition;
        if (args.label !== undefined) set.label = args.label;
        if (args.notes !== undefined) set.notes = args.notes;

        const row =
            Object.keys(set).length > 0
                ? await tx
                      .update(schema.cues)
                      .set(set)
                      .where(eq(schema.cues.id, id))
                      .returning()
                      .get()
                : await tx
                      .select()
                      .from(schema.cues)
                      .where(eq(schema.cues.id, id))
                      .get();
        if (!row) throw new Error(`Cue ${id} not found`);

        // A following cue's performers are its group's; it has none of its own to change
        if (row.tag_id !== null || row.section !== null) marcherIds = undefined;
        if (marcherIds !== undefined) assertHasPerformers(marcherIds);
        if (marcherIds !== undefined) {
            const wanted = new Set(marcherIds);
            const current = (await performersByCue(tx, [id])).get(id) ?? [];
            await removePerformersInTransaction(
                tx,
                id,
                current.filter((m) => !wanted.has(m)),
            );
            const kept = new Set(current);
            await insertPerformersInTransaction(
                tx,
                id,
                [...wanted].filter((m) => !kept.has(m)),
            );
        }
        updated.push(
            realDatabaseCueToDatabaseCue(
                row,
                await cueMembers(tx, [row], [id]),
            ),
        );
    }
    return updated;
};

const removePerformersInTransaction = async (
    tx: DbTransaction,
    cueId: number,
    marcherIds: readonly number[],
) => {
    if (marcherIds.length === 0) return;
    await tx
        .delete(schema.cue_marchers)
        .where(
            and(
                eq(schema.cue_marchers.cue_id, cueId),
                inArray(schema.cue_marchers.marcher_id, [...marcherIds]),
            ),
        )
        .run();
};

/** Deletes cues; their performers go with them (ON DELETE CASCADE). */
export const deleteCuesInTransaction = async ({
    tx,
    cueIds,
}: {
    tx: DbTransaction;
    cueIds: ReadonlySet<number>;
}): Promise<DatabaseCue[]> => {
    if (cueIds.size === 0) return [];
    const ids = [...cueIds];
    const going = await tx
        .select({ tag_id: schema.cues.tag_id, section: schema.cues.section })
        .from(schema.cues)
        .where(inArray(schema.cues.id, ids))
        .all();
    const members = await cueMembers(tx, going, ids);
    const deleted = await tx
        .delete(schema.cues)
        .where(inArray(schema.cues.id, ids))
        .returning();
    return deleted.map((row) => realDatabaseCueToDatabaseCue(row, members));
};

/** Whether the file has the cue tables. A page-era file gets them only when it converts. */
const hasCueTables = async (tx: DbConnection | DbTransaction) => {
    const found = await tx
        .select({ n: sql<number>`count(*)` })
        .from(sql`sqlite_schema`)
        .where(sql`type = 'table' AND name = 'cues'`)
        .get();
    return !!found?.n;
};

/**
 * The cues that name any of `marcherIds`. The marcher deletion write path reads them before the
 * marchers go, for {@link deleteCuesLeftEmptyInTransaction}.
 */
export const cueIdsOfMarchersInTransaction = async ({
    tx,
    marcherIds,
}: {
    tx: DbTransaction;
    marcherIds: ReadonlySet<number>;
}): Promise<Set<number>> => {
    if (marcherIds.size === 0 || !(await hasCueTables(tx))) return new Set();
    const rows = await tx
        .selectDistinct({ cue_id: schema.cue_marchers.cue_id })
        .from(schema.cue_marchers)
        .where(inArray(schema.cue_marchers.marcher_id, [...marcherIds]))
        .all();
    return new Set(rows.map((row) => row.cue_id));
};

/**
 * Of `cueIds`, deletes the cues left with no performers (ADR 0004 D-2, per ADR 0015 D-9: every
 * cue has its performers). The marcher deletion write path calls it in the same transaction,
 * after the performers went with their marchers. Only the cues it is given: a cue it wasn't told
 * lost a performer is left alone.
 */
export const deleteCuesLeftEmptyInTransaction = async ({
    tx,
    cueIds,
}: {
    tx: DbTransaction;
    cueIds: ReadonlySet<number>;
}): Promise<number[]> => {
    if (cueIds.size === 0) return [];
    const deleted = await tx
        .delete(schema.cues)
        .where(
            and(
                inArray(schema.cues.id, [...cueIds]),
                notExists(
                    tx
                        .select({ one: sql`1` })
                        .from(schema.cue_marchers)
                        .where(eq(schema.cue_marchers.cue_id, schema.cues.id)),
                ),
            ),
        )
        .returning({ id: schema.cues.id });
    return deleted.map(({ id }) => id);
};

/* ==================== Cues when beats go ==================== */

/** A cue moved off beats about to be deleted, onto a surviving beat. */
export interface CarriedCue {
    cueId: number;
    fromBeatId: number;
    toBeatId: number;
    /** The performers it lost on the way: a later cue of theirs, or one already there, wins. */
    removedMarcherIds: number[];
}

/** What happened to the cues on beats about to be deleted. */
export interface CueCarryResult {
    moved: CarriedCue[];
    /** Cues deleted: no performer kept them, or there was no beat to go to. */
    dropped: number[];
}

const NOTHING_CARRIED: CueCarryResult = { moved: [], dropped: [] };

/** What the carry reads of a cue. */
export interface CarryCue {
    id: number;
    type: string;
    beatId: number;
    /** Null for a lasting cue. Lasting and momentary cues never beat each other. */
    length: number | null;
    marcherIds: readonly number[];
    /**
     * For a cue that follows a tag or section, which one (`tag:<id>` or `section:<name>`): it
     * stands for the whole group in the carry, and only that group's cues are its rivals; across
     * groups and hand-picked cues, the rank decides on the count (ADR 0015, 2026-12-08).
     */
    group?: string | null;
}

/**
 * Where every cue on `beatIds` goes (ADR 0004 amendment of 2026-10-15, per cue type and
 * performer as ADR 0015 D-9 has it). `target` gives a cue's surviving beat and its place in time
 * among the cues landing there, or null when there is no beat to go to.
 *
 * - **Keep the last one.** For each performer, of their cues of one type landing on one beat,
 *   only the last in time (then the newest) keeps them: the value in effect at the end of the
 *   deleted span. Lasting and momentary cues are kept apart, since a momentary cue never changes
 *   the lasting value.
 * - **An existing cue wins.** If the performer already has a cue of that type and kind on the
 *   beat, that cue stays and the moved one loses them.
 * - A cue that keeps any performer moves to the beat, with its length, transition and settings
 *   unchanged; a cue that keeps none is dropped.
 * - With no beat to go to (the end of the show), the cue is dropped.
 */
export function planCueCarry(
    cues: readonly CarryCue[],
    beatIds: ReadonlySet<number>,
    target: (cue: CarryCue) => { to: number; at: number } | null,
): CueCarryResult {
    const slot = (cue: CarryCue, who: number | string, beatId: number) =>
        `${cue.type}|${cue.length === null ? "lasting" : "momentary"}|${who}|${beatId}`;
    // Who a cue holds a place for: its performers, or, for a following cue, its group
    const whoOf = (cue: CarryCue): (number | string)[] =>
        cue.group ? [cue.group] : [...new Set(cue.marcherIds)];
    // What each performer (or group) already has on the surviving beats
    const taken = new Set<string>();
    for (const cue of cues)
        if (!beatIds.has(cue.beatId))
            for (const m of whoOf(cue)) taken.add(slot(cue, m, cue.beatId));

    // Per performer, type, kind and landing beat: the last cue in time, then the newest
    const targets = new Map<number, { to: number; at: number }>();
    const winners = new Map<string, { cue: CarryCue; at: number }>();
    for (const cue of cues) {
        if (!beatIds.has(cue.beatId)) continue;
        const t = target(cue);
        if (!t) continue;
        targets.set(cue.id, t);
        for (const m of whoOf(cue)) {
            const key = slot(cue, m, t.to);
            if (taken.has(key)) continue;
            const current = winners.get(key);
            if (
                !current ||
                t.at > current.at ||
                (t.at === current.at && cue.id > current.cue.id)
            )
                winners.set(key, { cue, at: t.at });
        }
    }

    const result: CueCarryResult = { moved: [], dropped: [] };
    for (const cue of cues) {
        if (!beatIds.has(cue.beatId)) continue;
        const t = targets.get(cue.id);
        const who = whoOf(cue);
        const removed = t
            ? who.filter((m) => winners.get(slot(cue, m, t.to))?.cue !== cue)
            : [];
        // A cue that lost every performer (or its group's place) goes; one stored with none
        // (not one of ours) moves
        if (!t || (who.length > 0 && removed.length === who.length)) {
            result.dropped.push(cue.id);
            continue;
        }
        result.moved.push({
            cueId: cue.id,
            fromBeatId: cue.beatId,
            toBeatId: t.to,
            removedMarcherIds: removed
                .filter((m): m is number => typeof m === "number")
                .sort((a, b) => a - b),
        });
    }
    result.dropped.sort((a, b) => a - b);
    return result;
}

/** Every cue as the carry reads it, when any sits on `beatIds`; else null. */
const cuesToCarry = async (
    tx: DbTransaction,
    beatIds: ReadonlySet<number>,
): Promise<CarryCue[] | null> => {
    if (beatIds.size === 0 || !(await hasCueTables(tx))) return null;
    const onDeleted = await tx
        .select({ id: schema.cues.id })
        .from(schema.cues)
        .where(inArray(schema.cues.beat_id, [...beatIds]))
        .limit(1)
        .all();
    if (onDeleted.length === 0) return null;
    const rows = await tx
        .select({
            id: schema.cues.id,
            type: schema.cues.type,
            beat_id: schema.cues.beat_id,
            length: schema.cues.length,
            tag_id: schema.cues.tag_id,
            section: schema.cues.section,
        })
        .from(schema.cues)
        .all();
    const performers = await performersByCue(tx);
    return rows.map((row) => ({
        id: row.id,
        type: row.type,
        beatId: row.beat_id,
        length: row.length,
        marcherIds: performers.get(row.id) ?? [],
        group:
            row.tag_id !== null
                ? `tag:${row.tag_id}`
                : row.section !== null
                  ? `section:${row.section}`
                  : null,
    }));
};

/** Writes a carry: the moved cues to their beats without the performers they lost, the rest gone. */
const applyCueCarry = async (tx: DbTransaction, result: CueCarryResult) => {
    for (const carried of result.moved) {
        await removePerformersInTransaction(
            tx,
            carried.cueId,
            carried.removedMarcherIds,
        );
        await tx
            .update(schema.cues)
            .set({ beat_id: carried.toBeatId })
            .where(eq(schema.cues.id, carried.cueId))
            .run();
    }
    if (result.dropped.length > 0)
        await tx
            .delete(schema.cues)
            .where(inArray(schema.cues.id, result.dropped))
            .run();
};

/**
 * Before deleting `beatIds`: each beat's order, and each deleted beat's next surviving beat (null
 * at the end of the show).
 */
export const beatsAfterDeletion = async (
    tx: DbTransaction,
    beatIds: ReadonlySet<number>,
) => {
    const beats = await tx
        .select({ id: schema.beats.id })
        .from(schema.beats)
        .orderBy(asc(schema.beats.position), asc(schema.beats.id))
        .all();
    const order = new Map<number, number>();
    const nextBeat = new Map<number, number | null>();
    let run: number[] = [];
    beats.forEach(({ id }, i) => {
        order.set(id, i);
        if (beatIds.has(id)) {
            run.push(id);
            return;
        }
        for (const deleted of run) nextBeat.set(deleted, id);
        run = [];
    });
    for (const deleted of run) nextBeat.set(deleted, null);
    return { order, nextBeat };
};

/**
 * Carries the cues on beats about to be deleted forward to the first surviving beat after them
 * ({@link planCueCarry}). Call it in the deletion's transaction, before the beats go, so one
 * undo restores both. `cues.beat_id`'s cascade is the backstop: it finds nothing left.
 */
export const carryCuesPastDeletedBeatsInTransaction = async ({
    tx,
    beatIds,
}: {
    tx: DbTransaction;
    beatIds: ReadonlySet<number>;
}): Promise<CueCarryResult> => {
    const cues = await cuesToCarry(tx, beatIds);
    if (!cues) return NOTHING_CARRIED;
    const { order, nextBeat } = await beatsAfterDeletion(tx, beatIds);
    const result = planCueCarry(cues, beatIds, (cue) => {
        const to = nextBeat.get(cue.beatId) ?? null;
        return to === null ? null : { to, at: order.get(cue.beatId)! };
    });
    await applyCueCarry(tx, result);
    if (result.moved.length > 0 || result.dropped.length > 0) {
        const notice = cueCarryNotice(result, order, beatIds);
        // Only once the deletion is saved: a refused one moved nothing
        afterHistoryCommit(() => {
            for (const listener of [...cueCarryListeners]) listener(notice);
        });
    }
    return result;
};

/** What a beat deletion did to the cues, for the notice the editor shows (ADR 0004, 2026-10-15). */
export interface CueCarryNotice {
    /** How many cues moved forward. */
    moved: number;
    /** The spec beats they moved to, counted after the deletion, ascending and distinct. */
    movedTo: number[];
    /** How many cues were deleted. */
    dropped: number;
}

const cueCarryListeners = new Set<(notice: CueCarryNotice) => void>();

/** Hears of every saved beat deletion that moved or deleted cues; returns the unsubscribe. */
export function subscribeCueCarry(
    listener: (notice: CueCarryNotice) => void,
): () => void {
    cueCarryListeners.add(listener);
    return () => cueCarryListeners.delete(listener);
}

/** The notice for a carry: each destination's place among the beats left after the deletion. */
export function cueCarryNotice(
    result: CueCarryResult,
    order: ReadonlyMap<number, number>,
    deleted: ReadonlySet<number>,
): CueCarryNotice {
    const deletedOrders = [...deleted]
        .map((id) => order.get(id))
        .filter((o): o is number => o !== undefined);
    const after = (beatId: number) => {
        const at = order.get(beatId) ?? 0;
        return at - deletedOrders.filter((o) => o < at).length;
    };
    const movedTo = [...new Set(result.moved.map((m) => after(m.toBeatId)))];
    return {
        moved: result.moved.length,
        movedTo: movedTo.sort((a, b) => a - b),
        dropped: result.dropped.length,
    };
}

/**
 * Moves the cues on `beatIds` to the surviving beat nearest each one's time, before a caller
 * deletes those beats as part of replacing them all (a tempo edit in the audio editor, a MusicXML
 * import). Call it after the new beats exist and in the same transaction as the deletion. Cues
 * landing together follow {@link planCueCarry}, as when beats are deleted.
 */
export const remapCuesOntoReplacementBeatsInTransaction = async ({
    tx,
    beatIds,
}: {
    tx: DbTransaction;
    beatIds: ReadonlySet<number>;
}): Promise<CueCarryResult> => {
    const cues = await cuesToCarry(tx, beatIds);
    if (!cues) return NOTHING_CARRIED;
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
    const result = planCueCarry(
        cues,
        beatIds,
        (cue) => nearest.get(cue.beatId) ?? null,
    );
    await applyCueCarry(tx, result);
    return result;
};

/* ==================== Undoable edits ==================== */

/** Creates cues as one undoable edit. */
export async function createCues({
    db,
    newCues,
}: {
    db: DbConnection;
    newCues: readonly NewCueArgs[];
}): Promise<DatabaseCue[]> {
    if (newCues.length === 0) return [];
    return await transactionWithHistory(
        db,
        "createCues",
        async (tx) => await createCuesInTransaction({ tx, newCues }),
    );
}

/** Updates cues as one undoable edit. */
export async function updateCues({
    db,
    modifiedCues,
}: {
    db: DbConnection;
    modifiedCues: readonly ModifiedCueArgs[];
}): Promise<DatabaseCue[]> {
    if (modifiedCues.length === 0) return [];
    return await transactionWithHistory(
        db,
        "updateCues",
        async (tx) => await updateCuesInTransaction({ tx, modifiedCues }),
    );
}

/** Deletes cues as one undoable edit. */
export async function deleteCues({
    db,
    cueIds,
}: {
    db: DbConnection;
    cueIds: ReadonlySet<number>;
}): Promise<DatabaseCue[]> {
    if (cueIds.size === 0) return [];
    return await transactionWithHistory(
        db,
        "deleteCues",
        async (tx) => await deleteCuesInTransaction({ tx, cueIds }),
    );
}

/**
 * Deletes, updates and creates cues as one undoable edit (setting equipment moves performers
 * between cues on a beat, fork #992). Deletes run first, then updates, then creates.
 */
export async function editCues({
    db,
    cueIds = new Set(),
    modifiedCues = [],
    newCues = [],
}: {
    db: DbConnection;
    cueIds?: ReadonlySet<number>;
    modifiedCues?: readonly ModifiedCueArgs[];
    newCues?: readonly NewCueArgs[];
}): Promise<void> {
    if (cueIds.size === 0 && modifiedCues.length === 0 && newCues.length === 0)
        return;
    await transactionWithHistory(db, "editCues", async (tx) => {
        await deleteCuesInTransaction({ tx, cueIds });
        if (modifiedCues.length > 0)
            await updateCuesInTransaction({ tx, modifiedCues });
        if (newCues.length > 0) await createCuesInTransaction({ tx, newCues });
    });
}
