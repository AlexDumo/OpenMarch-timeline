import { distributionOf } from "../distribute/modes";
import type { AnyToolKind, ToolParam } from "../tool/toolKind";

/**
 * A placed shape's layout as text (bean council D5): what two marks of one shape must share for
 * the move between them to be one form turned or moved. Split from `liveBox.ts`, which re-exports
 * it, so the turn upkeep after an edit (`db-functions/shapeTurnUpkeep.ts`) can read it without
 * the editor's modules. Everything here is pure.
 */

/** A number as {@link layoutOf} compares it: to a millionth, so float noise from a turn is no change */
const settledNumber = (v: number): number => Math.round(v * 1e6) / 1e6;

/**
 * The kind's numbers that can't change smoothly over a move (`ToolParam.blends` false: a box's
 * size, a group's interval, a Line's rows), as the shape reads them turned back square with
 * no flip, so a turn or flip leaves them as they are (a box's size reads across the field)
 */
function fixedNumbers(
    kind: AnyToolKind,
    params: unknown,
    spots: number,
): (number | string | null)[] {
    const fixed = kind.params.filter((p) => !p.blends);
    const rows = kind.rows;
    if (fixed.length === 0 && !rows) return [];
    const frame = kind.frameOf(params, spots);
    const square =
        frame.rotation === 0 && !frame.flipX && !frame.flipY
            ? params
            : kind.withFrame(params, spots, {
                  ...frame,
                  rotation: 0,
                  flipX: false,
                  flipY: false,
              });
    const read = (p: ToolParam<unknown>) =>
        p.shown?.(square, spots) === false
            ? null
            : p.value
              ? settledNumber(p.value(square, spots, 1))
              : p.display(square, spots, 1);
    const numbers = fixed.map(read);
    const view = rows?.view(square, spots);
    if (rows && view)
        numbers.push(
            ...view.rows.map((r) => r.count),
            read(rows.apart),
            read(rows.slant),
        );
    return numbers;
}

/**
 * How a shape is laid out, as text to compare: how a closed shape is filled (the box's file count
 * is in it, so a change of count across reads as a new layout), and every number of the kind's
 * that doesn't blend over a move ({@link fixedNumbers}). Two marks of a shape with the same
 * layout are one form turned or moved (bean council D5); a turn or flip doesn't change it.
 */
export const layoutOf = (
    kind: AnyToolKind,
    params: unknown,
    spots: number,
): string =>
    JSON.stringify([
        distributionOf(kind, params, spots),
        fixedNumbers(kind, params, spots),
    ]);
