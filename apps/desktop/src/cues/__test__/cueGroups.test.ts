import { describe, expect, it } from "vitest";
import type { DatabaseCue } from "@/db-functions/cues";
import { HAND_PICKED_RANK, SECTION_RANK, tagRank } from "@/db-functions/cues";
import { planEquipmentSet } from "../equipment";
import { planForGroup, rivalsOf, wholeGroupsIn } from "../cueGroups";

const cue = (
    id: number,
    value: string,
    marcherIds: number[],
    group: { tagId?: number; section?: string } = {},
    beatId = 5,
): DatabaseCue => ({
    id,
    type: "equipment",
    beatId,
    value,
    settings: {},
    length: null,
    transition: null,
    marcherIds,
    tagId: group.tagId ?? null,
    section: group.section ?? null,
    rank:
        group.tagId !== undefined
            ? tagRank(0)
            : group.section !== undefined
              ? SECTION_RANK
              : HAND_PICKED_RANK,
    label: null,
    notes: null,
    createdAt: "",
    updatedAt: "",
});

describe("wholeGroupsIn", () => {
    const marchers = [
        { id: 1, section: "Rifle" },
        { id: 2, section: "Rifle" },
        { id: 3, section: "Flag" },
    ];
    const tags = [
        { id: 10, name: "Soloists", marcherIds: [1] },
        { id: 11, name: "Front", marcherIds: [1, 3] },
        { id: 12, name: "Empty", marcherIds: [] },
    ];

    it("lists only tags and sections whose members are all selected", () => {
        expect(
            wholeGroupsIn({ selectedIds: [1, 2], tags, marchers }).map(
                (g) => g.group,
            ),
        ).toEqual([
            { kind: "tag", tagId: 10, name: "Soloists" },
            { kind: "section", section: "Rifle" },
        ]);
    });

    it("lists nothing for no selection, and never an empty tag", () => {
        expect(wholeGroupsIn({ selectedIds: [], tags, marchers })).toEqual([]);
        expect(
            wholeGroupsIn({ selectedIds: [1, 2, 3], tags, marchers }).some(
                (g) => g.group.kind === "tag" && g.group.tagId === 12,
            ),
        ).toBe(false);
    });
});

describe("planForGroup", () => {
    const group = { kind: "tag", tagId: 10, name: "Rifles" } as const;

    it("makes a new cue that follows the tag, named for it, leaving hand-picked cues alone", () => {
        const handPicked = cue(1, "builtin:equipment.flag", [1, 2]);
        const plan = planForGroup([handPicked], group, ({ cues, labelFor }) =>
            planEquipmentSet({
                cues,
                choice: "rifle",
                marcherIds: [1, 2],
                beatId: 5,
                labelFor,
            }),
        );
        expect(plan.deletedCueIds).toEqual([]);
        expect(plan.modifiedCues).toEqual([]);
        expect(plan.newCues).toHaveLength(1);
        expect(plan.newCues[0]).toMatchObject({
            tagId: 10,
            label: "Rifles",
            beatId: 5,
        });
    });

    it("replaces the tag's own cue on that count", () => {
        const own = cue(2, "builtin:equipment.flag", [1, 2], { tagId: 10 });
        const plan = planForGroup([own], group, ({ cues, labelFor }) =>
            planEquipmentSet({
                cues,
                choice: "rifle",
                marcherIds: [1, 2],
                beatId: 5,
                labelFor,
            }),
        );
        expect(plan.deletedCueIds).toEqual([2]);
        expect(plan.newCues[0]).toMatchObject({ tagId: 10 });
        for (const m of plan.modifiedCues)
            expect(m).not.toHaveProperty("marcherIds");
    });
});

describe("rivalsOf", () => {
    const cues = [
        cue(1, "a", [1]),
        cue(2, "b", [1], { tagId: 10 }),
        cue(3, "c", [1], { tagId: 11 }),
        cue(4, "d", [1], { section: "Rifle" }),
    ];

    it("keeps a hand-picked cue among hand-picked ones, and a following cue among its group's", () => {
        expect(rivalsOf(cues, cues[0]!).map((c) => c.id)).toEqual([1]);
        expect(rivalsOf(cues, cues[1]!).map((c) => c.id)).toEqual([2]);
        expect(rivalsOf(cues, cues[3]!).map((c) => c.id)).toEqual([4]);
    });
});
