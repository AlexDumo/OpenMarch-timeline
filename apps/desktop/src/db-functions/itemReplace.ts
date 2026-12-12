/**
 * Replace with a 3D prop: a prop's look changes to an imported model by making a new item, since
 * a different model is a different item (ADR 0010 D-9, props-spec section 4).
 *
 * The new `items` row takes over the old prop's drill: its `marchers` row, and with it the name,
 * drill number, home, moves, holds, cues, tags and shape membership, none of which is copied or
 * rewritten. It copies the old row's surface, color and lock, and each Outline change keeps its
 * count, turn, transition and roll-out, sized so the model's height is the old Outline's (model
 * props scale uniformly only, ADR 0010 amendment 2026-11-15). Then the old row goes. All of it is
 * one edit, so one undo brings the old prop back as it was.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { schema } from "@/global/database/db";
import { hasModelHeight, proportionalSize } from "@/showAssets/libraryModels";
import type { DbConnection, DbTransaction } from "./types";
import { transactionWithHistory } from "./history";
import type { DatabaseItem } from "./items";

/** A model's real size, or an Outline's, in meters */
export interface Size3 {
    width: number;
    depth: number;
    height: number;
}

/** One prop to replace with a model */
export interface PropReplacement {
    itemId: number;
    /** The `items.model` value of the model, such as `library:<id>@<version hash>` */
    model: string;
    /** The model's real size (its sidecar's `sizeM`) */
    sizeM: Size3;
}

/**
 * The smallest side an Outline's footprint gets from a model, in meters (1 cm). An Outline needs
 * some width and depth (`item_geometry_size_check`), and a flat model, such as an imported
 * standing plane, has none on one side.
 */
export const MIN_REPLACEMENT_SIDE_M = 0.01;

const side = (n: number) =>
    Number.isFinite(n) && n > MIN_REPLACEMENT_SIDE_M
        ? n
        : MIN_REPLACEMENT_SIDE_M;
const height = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/**
 * The size a model draws at in place of an Outline: as tall as the Outline, its footprint in the
 * model's proportions. The model's own size for an Outline with no height (a Floor prop) or a
 * model with none (a flat one). No footprint side is below {@link MIN_REPLACEMENT_SIDE_M}.
 */
export function replacementSize(outline: Size3, sizeM: Size3): Size3 {
    const sized =
        hasModelHeight(sizeM) && hasModelHeight(outline)
            ? proportionalSize(sizeM, "height", outline.height)
            : null;
    const out = sized
        ? { width: sized.width, depth: sized.depth, height: outline.height }
        : sizeM;
    return {
        width: side(out.width),
        depth: side(out.depth),
        height: height(out.height),
    };
}

/**
 * Replaces each prop with a new prop wearing its model, on the old prop's drill (above). A prop
 * already wearing the model is left as it is. Throws for an item that isn't a prop or doesn't
 * exist, so nothing changes.
 *
 * @returns the props that now stand in each place, in the order asked
 */
export async function replacePropsWithModelInTransaction({
    tx,
    replacements,
}: {
    tx: DbTransaction;
    replacements: readonly PropReplacement[];
}): Promise<DatabaseItem[]> {
    const out: DatabaseItem[] = [];
    for (const { itemId, model, sizeM } of replacements) {
        const old = await tx
            .select()
            .from(schema.items)
            .where(eq(schema.items.id, itemId))
            .get();
        if (!old) throw new Error(`No item with id ${itemId}`);
        if (old.kind !== "prop")
            throw new Error("Only a prop can be replaced with a 3D prop");
        if (old.model === model) {
            out.push(old);
            continue;
        }
        const outline = await tx
            .select()
            .from(schema.item_geometry)
            .where(eq(schema.item_geometry.item_id, itemId))
            .all();
        // A new id past every item's, the old one's too: the new prop is a different item, and
        // SQLite would hand the freed largest id out again
        const top = await tx
            .select({ max: sql<number>`coalesce(max(${schema.items.id}), 0)` })
            .from(schema.items)
            .get();
        // The Outline rows first, then the item: the drill (its marchers row) stays
        await tx
            .delete(schema.item_geometry)
            .where(eq(schema.item_geometry.item_id, itemId))
            .run();
        await tx.delete(schema.items).where(eq(schema.items.id, itemId)).run();
        const item = await tx
            .insert(schema.items)
            .values({
                id: (top?.max ?? 0) + 1,
                marcher_id: old.marcher_id,
                kind: old.kind,
                surface_type: old.surface_type,
                color: old.color,
                model,
                locked: old.locked,
                from_preset: old.from_preset,
            })
            .returning()
            .get();
        for (const row of outline)
            await tx
                .insert(schema.item_geometry)
                .values({
                    item_id: item.id,
                    beat_id: row.beat_id,
                    // A model draws in its own outline, as a placed one does
                    outline_type: "rectangle",
                    custom_outline: null,
                    ...replacementSize(row, sizeM),
                    rotation: row.rotation,
                    transition_length: row.transition_length,
                    rolls_out: row.rolls_out,
                    leading_edge: row.leading_edge,
                })
                .run();
        out.push(item);
    }
    return out;
}

/** `replacePropsWithModelInTransaction` as one undo step; none when nothing would change. */
export async function replacePropsWithModel({
    db,
    replacements,
}: {
    db: DbConnection;
    replacements: readonly PropReplacement[];
}): Promise<DatabaseItem[]> {
    if (replacements.length === 0) return [];
    // An edit that writes nothing isn't an undo step (`transactionWithHistory` refuses one)
    const current = await db
        .select()
        .from(schema.items)
        .where(
            inArray(
                schema.items.id,
                replacements.map((r) => r.itemId),
            ),
        )
        .all();
    const byId = new Map(current.map((item) => [item.id, item]));
    if (
        replacements.every(
            (r) =>
                byId.get(r.itemId)?.model === r.model &&
                byId.get(r.itemId)?.kind === "prop",
        )
    )
        return replacements.map((r) => byId.get(r.itemId)!);
    return transactionWithHistory(db, "replacePropsWithModel", (tx) =>
        replacePropsWithModelInTransaction({ tx, replacements }),
    );
}
