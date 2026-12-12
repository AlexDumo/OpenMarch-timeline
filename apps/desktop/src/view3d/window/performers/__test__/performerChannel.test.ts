// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compileCues, type CompileInput, type CueInput } from "@openmarch/core";
import { carryForSection, guardCarry } from "@/view3d/core/instruments/catalog";
import { sectionCueCarry } from "@/view3d/core/marchers/hornChannel";
import { performerLook } from "../performerChannel";

/** Marcher 1 of `section`, carrying `base`, over the show's Position and Equipment cues. */
const lookOf = (
    section: string,
    cues: Omit<CueInput, "id" | "marcherIds">[],
    base = carryForSection(section),
    sections: CompileInput["sections"] = [],
) => {
    const compiled = compileCues({
        beats: Array.from({ length: 24 }, (_, i) => ({
            id: 100 + i,
            duration: 0.5,
        })),
        marchers: [{ id: 1, section, carries: sectionCueCarry(section) }],
        cues: cues.map((c, i) => ({ ...c, id: i + 1, marcherIds: [1] })),
        sections,
    });
    return performerLook(compiled, 1, base, { secondsPerCount: () => 0.5 });
};
const position = (count: number, value: string, extra = {}) => ({
    type: "position",
    beatId: 100 + count,
    value: `builtin:${value}`,
    ...extra,
});

describe("performerLook: guard positions and moves", () => {
    it("holds a guard position as a look of its own", () => {
        const look = lookOf("Rifle", [
            position(4, "rifle.vertical", { transition: 2 }),
        ]);
        expect(look.looks.map((l) => l.hold)).toEqual(["up", "rifle.vertical"]);
        expect(look.events).toEqual([
            { from: 0, to: 0, look: 0, fromLook: null },
            { from: 3, to: 4, look: 1, fromLook: 0 },
            { from: 4, to: 4, look: 1, fromLook: null },
        ]);
    });

    it("shows the position underneath during a toss, and adds no look for it", () => {
        const look = lookOf("Rifle", [
            position(4, "rifle.vertical", { transition: 2 }),
            position(8, "rifle.toss1", { length: 2 }),
        ]);
        expect(look.looks.map((l) => l.hold)).toEqual(["up", "rifle.vertical"]);
        // the toss is in the poses, for the 3D View
        expect(look.poses.filter((e) => e.work)).toHaveLength(1);
        // its look event is the position, with nothing to fade from
        expect(look.events.filter((e) => e.from === 7.5)).toEqual([
            { from: 7.5, to: 11, look: 1, fromLook: null },
        ]);
    });

    it("shows a position that comes in after a toss from that count, not before", () => {
        for (const vertical of [
            position(6, "rifle.vertical", { transition: 0 }),
            position(7, "rifle.vertical", { transition: 1 }),
        ]) {
            const look = lookOf("Rifle", [
                position(5, "rifle.toss1", { length: 4 }),
                vertical,
            ]);
            // the toss settles into vertical, which arrives on 9: one move, two looks
            const [work] = look.poses.filter((e) => e.work);
            expect(work).toMatchObject({
                from: 4.5,
                to: 10,
                fromState: "up",
                state: "rifle.vertical",
            });
            const before = look.events.filter((e) => e.from < 9);
            expect(before.map((e) => look.looks[e.look].hold)).toEqual([
                "up",
                "up",
            ]);
            const after = look.events.filter((e) => e.from >= 9);
            expect(after.map((e) => [e.from, look.looks[e.look].hold])).toEqual(
                [
                    [9, "rifle.vertical"],
                    [10, "rifle.vertical"],
                ],
            );
            expect(look.events.every((e) => e.fromLook === null)).toBe(true);
        }
    });

    it("names the vertical look from count 7 when vertical is cued on the count after a toss", () => {
        const look = lookOf("Rifle", [
            position(5, "rifle.toss1", { length: 2 }),
            position(7, "rifle.vertical"),
        ]);
        expect(look.looks.map((l) => l.hold)).toEqual(["up", "rifle.vertical"]);
        expect(look.events).toEqual([
            { from: 0, to: 0, look: 0, fromLook: null },
            { from: 4.5, to: 7, look: 0, fromLook: null },
            { from: 7, to: 8, look: 1, fromLook: null },
            { from: 8, to: 8, look: 1, fromLook: null },
        ]);
    });

    it("plays no flag move for a swing flag that carries no Equipment cue", () => {
        // the show's guard carries swing flags: their usual equipment
        const sections = [
            {
                name: "Color Guard",
                equipment: {
                    id: "builtin:equipment.swingFlag",
                    name: "Swing flag",
                    label: "Swing",
                    holds: "flag" as const,
                },
            },
        ];
        const base = guardCarry("swingFlag");
        const still = lookOf("Color Guard", [], base, sections);
        const spun = lookOf(
            "Color Guard",
            [position(5, "flag.dropSpin", { length: 2 })],
            base,
            sections,
        );
        expect(spun.dresses).toHaveLength(1);
        expect(spun.poses.some((e) => e.work)).toBe(false);
        expect(spun.looks).toEqual(still.looks);
        expect(spun.events.every((e) => e.look === 0)).toBe(true);
    });
});
