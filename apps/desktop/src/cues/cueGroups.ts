/**
 * Cues that follow a tag or a section (ADR 0015, amendment 2026-12-08; fork #1621).
 *
 * A following cue applies to whoever is in its tag or section at the moment, and stores no
 * performers of its own. The field menu offers one for each tag and section whose members are all
 * selected ("Rifles tag ▸ Equipment ▸ Rifle"). Selecting by tag and then setting a cue still
 * makes a hand-picked cue, a fixed list (D-4).
 */
import type { DatabaseCue, NewCueArgs } from "@/db-functions/cues";
import { isFollowingCue } from "@/db-functions/cues";
import type { EquipmentSet } from "./equipment";

/** The tag or section a cue follows. */
export type CueGroup =
    | { readonly kind: "tag"; readonly tagId: number; readonly name: string }
    | { readonly kind: "section"; readonly section: string };

/** The group's name in a cue's label and the menu: the tag's name, or the section. */
export const groupName = (group: CueGroup): string =>
    group.kind === "tag" ? group.name : group.section;

/** Whether `cue` follows `group`. */
export const followsGroup = (cue: DatabaseCue, group: CueGroup): boolean =>
    group.kind === "tag"
        ? cue.tagId === group.tagId
        : cue.tagId === null && cue.section === group.section;

/** The hand-picked cues: the ones a selection's edits join, split and replace. */
export const handPickedCues = (
    cues: readonly DatabaseCue[],
): readonly DatabaseCue[] => cues.filter((c) => !isFollowingCue(c));

/**
 * The cues `cue` takes performers from when it moves or changes: a hand-picked cue, the other
 * hand-picked ones; a following cue, only the ones that follow its own group. Across those, the
 * rank decides on a shared count (ADR 0015, amendment 2026-12-08), so neither takes from the other.
 */
export const rivalsOf = (
    cues: readonly DatabaseCue[],
    cue: Pick<DatabaseCue, "tagId" | "section">,
): readonly DatabaseCue[] =>
    cues.filter((c) =>
        cue.tagId !== null
            ? c.tagId === cue.tagId
            : cue.section !== null
              ? c.tagId === null && c.section === cue.section
              : !isFollowingCue(c),
    );

/** A tag as the menu reads it: its id, name and members. */
export interface TagWithMembers {
    readonly id: number;
    readonly name: string;
    readonly marcherIds: readonly number[];
}

/**
 * The tags and sections a following cue can be made for from this selection: those with members,
 * every one of them selected (the field menu lists only whole groups). Tags first, in the order
 * given, then sections by name.
 */
export function wholeGroupsIn({
    selectedIds,
    tags,
    marchers,
}: {
    selectedIds: readonly number[];
    tags: readonly TagWithMembers[];
    marchers: readonly { readonly id: number; readonly section: string }[];
}): { group: CueGroup; marcherIds: number[] }[] {
    const selected = new Set(selectedIds);
    if (selected.size === 0) return [];
    const whole = (ids: readonly number[]) =>
        ids.length > 0 && ids.every((id) => selected.has(id));
    const out: { group: CueGroup; marcherIds: number[] }[] = [];
    for (const tag of tags)
        if (whole(tag.marcherIds))
            out.push({
                group: { kind: "tag", tagId: tag.id, name: tag.name },
                marcherIds: [...tag.marcherIds].sort((a, b) => a - b),
            });
    const bySection = new Map<string, number[]>();
    for (const m of marchers) {
        const list = bySection.get(m.section);
        if (list) list.push(m.id);
        else bySection.set(m.section, [m.id]);
    }
    for (const section of [...bySection.keys()].sort((a, b) =>
        a.localeCompare(b),
    )) {
        const ids = bySection.get(section)!;
        if (whole(ids))
            out.push({
                group: { kind: "section", section },
                marcherIds: [...ids].sort((a, b) => a - b),
            });
    }
    return out;
}

/**
 * Plans a set for a group: `plan` runs one of the set planners (`planEquipmentSet`,
 * `planFacingSet`, `planVisibleSet`) over only the cues that already follow `group`, for its
 * members, so the group's cue on that count is replaced or joined as a selection's would be. The
 * new cues it makes follow the group. A following cue never joins, splits or replaces a
 * hand-picked one: on the same count, the hand-picked cue wins by rank.
 */
export function planForGroup(
    cues: readonly DatabaseCue[],
    group: CueGroup,
    plan: (args: {
        cues: readonly DatabaseCue[];
        labelFor: () => string;
    }) => EquipmentSet,
): EquipmentSet {
    const name = groupName(group);
    const edit = plan({
        cues: cues.filter((c) => followsGroup(c, group)),
        labelFor: () => name,
    });
    const follow: Pick<NewCueArgs, "tagId" | "section"> =
        group.kind === "tag"
            ? { tagId: group.tagId }
            : { section: group.section };
    return {
        ...edit,
        newCues: edit.newCues.map((c) => ({ ...c, ...follow, label: name })),
        // A following cue's performers are its group's: only its value changes
        modifiedCues: edit.modifiedCues.map(({ marcherIds: _m, ...c }) => ({
            ...c,
            label: name,
        })),
    };
}
