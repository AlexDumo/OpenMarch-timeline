/**
 * Determines if an appearance entity is hidden given a list of appearances.
 *
 * If the first appearance is visible, consider that ignored and check the second appearance.
 * This is because the individual appearance settings will almost always be visible.
 *
 * Kept free of database/drizzle imports so main-process file-version checks can use it
 * without pulling `drizzle-orm` or `schema.ts` into startup.
 */
export function appearanceIsHidden(
    appearancesInput: { visible: boolean }[] | { visible: boolean },
): boolean {
    const appearances = Array.isArray(appearancesInput)
        ? appearancesInput
        : [appearancesInput];

    let visible: boolean;
    if (appearances.length > 0)
        if (appearances.length > 1 && appearances[0].visible) {
            // If there is more than one appearance, and the marcherPage appearance is true, use the next one
            // This is because the marcherPage will almost always be visible
            visible = appearances[1].visible;
        } else {
            visible = appearances[0].visible;
        }
    else visible = true;

    return !visible;
}
