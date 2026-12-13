/**
 * **Shape marks an edit changed** (bean council D1 and D5, #355): the shape keys whose marks an
 * edit saved, moved, re-dealt or deleted, per transaction, so the turn upkeep after the edit
 * (`shapeTurnUpkeep.ts`) lays the turning moves of exactly those shapes again. Every function that
 * writes `timeline_shape_recipes` or `timeline_shape_recipe_marchers` notes the keys it touched
 * here (a test lists them: `shapeTurnLists.test.ts`), and so does every delete of a turning shape's
 * rider link (`deleteRouteSourcesInTransaction`), so a rider an edit rebuilt is laid again. Marks
 * inserted between two of a shape's marks are noted too, so the upkeep can split the turn there.
 *
 * Standalone on purpose (no imports), so the recipe, lane and route modules can all note into it,
 * and the main process may load it.
 */

/** A mark saved as a new mark of a shape placed before (an edit at a count it was carried to) */
export interface InsertedMark {
    readonly id: number;
    readonly shapeKey: number;
}

interface Edited {
    readonly keys: Set<number>;
    readonly inserted: Map<number, InsertedMark>;
}

const editedIn = new WeakMap<object, Edited>();

function edited(tx: object): Edited {
    let e = editedIn.get(tx);
    if (!e) {
        e = { keys: new Set(), inserted: new Map() };
        editedIn.set(tx, e);
    }
    return e;
}

/** Notes that transaction `tx` changed marks of the shapes `keys` */
export function noteShapeMarksEdited(
    tx: object,
    keys: Iterable<number | null | undefined>,
): void {
    let e: Edited | undefined;
    for (const key of keys) {
        if (key === null || key === undefined) continue;
        e ??= edited(tx);
        e.keys.add(key);
    }
}

/** Notes that `tx` saved mark `mark` as a new mark of a shape placed before */
export function noteShapeMarkInserted(tx: object, mark: InsertedMark): void {
    const e = edited(tx);
    e.keys.add(mark.shapeKey);
    e.inserted.set(mark.id, mark);
}

/** The shape keys whose marks `tx` changed so far */
export const shapeMarksEditedIn = (tx: object): ReadonlySet<number> =>
    editedIn.get(tx)?.keys ?? new Set();

/** The marks `tx` saved as new marks of shapes placed before, by id */
export const shapeMarksInsertedIn = (
    tx: object,
): ReadonlyMap<number, InsertedMark> => editedIn.get(tx)?.inserted ?? new Map();
