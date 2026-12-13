/**
 * Position cues (ADR 0015 D-3; fork #1297): how a performer holds what they hold. Horns up, sticks
 * in, a flag at right shoulder, a rifle toss. A lasting cue sets a position from its count; a
 * momentary one (a spin, a toss) plays for its length. A value fits only the equipment it names,
 * so a cue is made for the selected performers holding that at its count.
 *
 * A numbered toss released on count c is caught on the click of c + its length. Its natural length
 * is the 3D View's (`naturalCounts`): what its number's height takes at the tempo there. The rules
 * here are pure, so the commands, the menus, the lane and their tests read the same answers.
 */
import {
    CUE_LIBRARY,
    cueLibraryValue,
    cueSettingNumber,
    cueSettings,
    cueValueAt,
    currentCueValueId,
    heldAt,
    type CompiledCues,
    type CueSettingField,
    type CueValue,
    type PerformerCarry,
} from "@openmarch/core";
import type { DatabaseCue, ModifiedCueArgs } from "@/db-functions/cues";
import { guardMoveOf, guardPositionOf, holdOf } from "@/view3d/core/guard";
import { naturalCounts } from "@/view3d/core/guard/sample";
import {
    editedPerformers,
    emptyPlan,
    landOn,
    type EquipmentSet,
} from "./equipment";

const PREFIX = "builtin:";

/** Every Position value in the library, in its order: horns, sticks, then flag, rifle and sabre. */
export const POSITION_VALUES: readonly CueValue[] = CUE_LIBRARY.filter(
    (v) => v.type === "position",
);

const KEYS: ReadonlySet<string> = new Set(
    POSITION_VALUES.map((v) => v.id.slice(PREFIX.length)),
);

/**
 * A Position value's key: "rifle.rightFlat" for `builtin:rifle.rightFlat`. An id the library has
 * renamed gives its new key. Null for anything else.
 */
export function positionKeyOf(valueId: string | null): string | null {
    if (!valueId?.startsWith(PREFIX)) return null;
    const key = currentCueValueId(valueId).slice(PREFIX.length);
    return KEYS.has(key) ? key : null;
}

/** The value id of the Position value `key`. */
export const positionValueId = (key: string): string => `${PREFIX}${key}`;

/** The Position values that fit someone holding any of `carries`, in the library's order. */
export const positionValuesFor = (
    carries: Iterable<PerformerCarry>,
): readonly CueValue[] => {
    const held = new Set(carries);
    return POSITION_VALUES.filter((v) => v.fits.some((c) => held.has(c)));
};

/** What each of `marcherIds` holds on `count`, each carry once. */
export const carriesAt = (
    compiled: CompiledCues,
    marcherIds: readonly number[],
    count: number,
): PerformerCarry[] => [
    ...new Set(marcherIds.map((id) => heldAt(compiled, id, count))),
];

/** Which of `marcherIds` the value fits on `count`: those holding the equipment it names. */
export function whoFits({
    compiled,
    valueId,
    marcherIds,
    count,
}: {
    compiled: CompiledCues;
    valueId: string;
    marcherIds: readonly number[];
    count: number;
}): number[] {
    const fits = cueLibraryValue(valueId)?.fits ?? [];
    return marcherIds.filter((id) =>
        fits.includes(heldAt(compiled, id, count)),
    );
}

/**
 * The Position value a performer is in under any spin or toss on `count`: their last lasting
 * position at or before it, or their equipment's default. What a toss there is thrown from.
 */
export function positionUnder(
    compiled: CompiledCues,
    marcherId: number,
    count: number,
): string | null {
    let under: string | null = null;
    for (const seg of compiled.segments(marcherId, "position")) {
        if (seg.from > count) break;
        if (seg.kind === "lasting" || seg.kind === "default") under = seg.value;
    }
    return under;
}

type NumberField = Extract<CueSettingField, { kind: "number" }>;

/** A toss's number field (`turns`, with its least, most and whole), or null for other values. */
export function tossTurnsField(valueId: string | null): NumberField | null {
    const value = valueId === null ? undefined : cueLibraryValue(valueId);
    const field = value?.settings?.find((f) => f.key === "turns");
    return field?.kind === "number" ? field : null;
}

/**
 * The number a cue's toss is thrown by: its own `turns`, else the value's default (an old id's, as
 * the double toss is a 2), kept inside the field's range. Null for a value without a number.
 */
export function tossNumberOf(
    cue: Pick<DatabaseCue, "value" | "settings">,
): number | null {
    const field = tossTurnsField(cue.value);
    if (!field) return null;
    return cueSettingNumber(
        field,
        cueSettings(cueLibraryValue(cue.value), cue.settings).turns,
    );
}

/** Whether a value is momentary only: a toss or a spin, which always has a length. */
export const isMomentaryOnly = (valueId: string): boolean => {
    const value = cueLibraryValue(valueId);
    return value?.natural === "momentary" && value.locked === true;
};

/**
 * The natural length in counts of the toss `valueId` thrown as a `turns` at `secondsPerCount`,
 * from its release to its catch: the 3D View's own (`naturalCounts`), so the lane offers the
 * length the toss looks right at. `from` is the Position value the performer is in before it
 * (their piece's default when it isn't one of that piece's positions). Null for a value that is
 * not a toss with a move, or without a tempo.
 */
export function naturalTossLength({
    valueId,
    turns,
    secondsPerCount,
    from = null,
}: {
    valueId: string;
    turns?: number;
    secondsPerCount: number;
    from?: string | null;
}): number | null {
    const move = guardMoveOf(valueId);
    if (!move?.air || !(secondsPerCount > 0)) return null;
    const start = guardPositionOf(from) ?? "up";
    return naturalCounts(
        move,
        {
            from: holdOf(move.family, start),
            to: holdOf(move.family, (move.ends ?? start) as typeof start),
            turns,
        },
        secondsPerCount,
    );
}

/**
 * The length a new cue of `valueId` starts with: null (lasting) for a position, and for a toss or
 * spin its natural length (`natural`, null when it has none) or else the library's default.
 */
export function newPositionLength(
    valueId: string,
    natural: number | null,
): number | null {
    const value = cueLibraryValue(valueId);
    if (value?.natural !== "momentary") return null;
    return natural ?? value.defaultLength ?? 1;
}

const sameSettings = (
    a: Readonly<Record<string, unknown>>,
    b: Readonly<Record<string, unknown>>,
): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Lasting cues only meet lasting ones on a count, and momentary ones momentary ones. */
const sameKindAs =
    (length: number | null) =>
    (cue: DatabaseCue): boolean =>
        (cue.length === null) === (length === null);

/**
 * Setting Position `valueId` for `marcherIds` on `beatId`, as one undo step: a performer is in at
 * most one lasting and one momentary Position cue on a count, so they leave their other cue of
 * that kind there (a cue left with nobody is deleted). Then they join the cue there that does the
 * same (the value, its number and its length), or a new one is made. `length` null is lasting;
 * `turns` is a toss's number.
 */
export function planPositionSet({
    cues,
    valueId,
    turns,
    marcherIds,
    beatId,
    length,
    labelFor,
    relabelFor = labelFor,
}: {
    cues: readonly DatabaseCue[];
    valueId: string;
    turns?: number;
    marcherIds: readonly number[];
    beatId: number;
    length: number | null;
    labelFor: (marcherIds: readonly number[]) => string | null;
    relabelFor?: (marcherIds: readonly number[]) => string | null;
}): EquipmentSet {
    const plan = emptyPlan();
    if (marcherIds.length === 0) return plan;
    const field = tossTurnsField(valueId);
    const settings: Record<string, unknown> = field
        ? { turns: cueSettingNumber(field, turns) }
        : {};
    const target = landOn({
        cues,
        type: "position",
        beatId,
        length,
        sameKind: sameKindAs(length),
        value: valueId,
        matches: (c) =>
            currentCueValueId(c.value) === valueId &&
            c.length === length &&
            c.transition === null &&
            (field
                ? tossNumberOf(c) === settings.turns
                : sameSettings(c.settings, settings)),
        marcherIds,
        relabelFor,
        plan,
    });
    if (target) {
        const joined = editedPerformers(target, marcherIds, "add");
        if (joined)
            plan.modifiedCues.push({
                id: target.id,
                marcherIds: joined,
                label: relabelFor(joined),
            });
    } else
        plan.newCues.push({
            type: "position",
            beatId,
            value: valueId,
            settings,
            marcherIds: [...marcherIds],
            label: labelFor(marcherIds),
            ...(length !== null && { length }),
        });
    return plan;
}

/**
 * Whether every one of `marcherIds` is already in the lasting position `valueId` on `count`. A
 * toss or spin is never "already": it can be thrown again.
 */
export function positionAlready({
    compiled,
    valueId,
    marcherIds,
    count,
}: {
    compiled: CompiledCues;
    valueId: string;
    marcherIds: readonly number[];
    count: number;
}): boolean {
    if (isMomentaryOnly(valueId)) return false;
    return (
        marcherIds.length > 0 &&
        marcherIds.every(
            (id) => cueValueAt(compiled, id, "position", count) === valueId,
        )
    );
}

/** A toss's natural length for a value and number, on the cue's count; null when it has none. */
export type NaturalLength = (
    valueId: string,
    turns: number | null,
) => number | null;

/**
 * Changing what Position cue `cueId` sets to `valueId`, as one undo step. It keeps its count and
 * performers. Its number carries over to a value that takes one (inside that one's range) and is
 * dropped otherwise. A toss or spin always has a length: a lasting cue gets the new value's
 * starting length, and a toss that was at its natural length moves to the new natural one. A
 * position that replaces a toss or spin lasts. Nothing when the cue isn't a Position cue or
 * nothing changes.
 */
export function planPositionValue({
    cues,
    cueId,
    valueId,
    natural,
    relabelFor,
}: {
    cues: readonly DatabaseCue[];
    cueId: number;
    valueId: string;
    natural: NaturalLength;
    relabelFor: (marcherIds: readonly number[]) => string | null;
}): EquipmentSet {
    const plan = emptyPlan();
    const cue = cues.find((c) => c.id === cueId);
    const next = cueLibraryValue(valueId);
    if (!cue || cue.type !== "position" || next?.type !== "position")
        return plan;
    if (cue.value === valueId) return plan;
    const field = tossTurnsField(valueId);
    const was = tossNumberOf(cue);
    const turns = field ? cueSettingNumber(field, was ?? field.default) : null;
    const settings: Record<string, unknown> = field ? { turns } : {};
    const wasNatural =
        cue.length !== null && natural(cue.value, was) === cue.length;
    const length = isMomentaryOnly(valueId)
        ? cue.length === null || wasNatural
            ? newPositionLength(valueId, natural(valueId, turns))
            : cue.length
        : isMomentaryOnly(cue.value)
          ? null
          : cue.length;
    // A value that cuts takes no transition
    const transition =
        next.defaultTransition === undefined ? null : cue.transition;
    // Lasting to momentary or back: its performers leave their other cue of the new kind there
    if ((length === null) !== (cue.length === null))
        landOn({
            cues,
            type: "position",
            beatId: cue.beatId,
            length,
            sameKind: sameKindAs(length),
            value: valueId,
            matches: () => false,
            marcherIds: cue.marcherIds,
            except: cue.id,
            relabelFor,
            plan,
        });
    plan.modifiedCues.push({
        id: cue.id,
        value: valueId,
        settings,
        ...(length !== cue.length && { length }),
        ...(transition !== cue.transition && { transition }),
    });
    return plan;
}

/**
 * Throwing cue `cueId`'s toss by another number, as one undo step: `turns` is kept inside the
 * value's range and whole. A toss at its natural length moves to the new number's natural length;
 * a length the designer set stays. Nothing when the cue's value takes no number or it's that
 * number already.
 */
export function planTossNumber({
    cues,
    cueId,
    turns,
    natural,
}: {
    cues: readonly DatabaseCue[];
    cueId: number;
    turns: number;
    natural: NaturalLength;
}): EquipmentSet {
    const plan = emptyPlan();
    const cue = cues.find((c) => c.id === cueId);
    const field = cue ? tossTurnsField(cue.value) : null;
    if (!cue || cue.type !== "position" || !field) return plan;
    const was = tossNumberOf(cue);
    const next = cueSettingNumber(field, turns);
    if (was === next && cue.settings.turns === next) return plan;
    const fields: ModifiedCueArgs = {
        id: cue.id,
        settings: { ...cue.settings, turns: next },
    };
    if (cue.length !== null && natural(cue.value, was) === cue.length) {
        const length = natural(cue.value, next);
        if (length !== null && length !== cue.length) fields.length = length;
    }
    plan.modifiedCues.push(fields);
    return plan;
}
