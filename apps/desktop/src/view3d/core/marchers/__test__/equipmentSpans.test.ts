// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compileCues, heldAt, type CueInput } from "@openmarch/core";
import {
    carryForModel,
    carryForSection,
    guardCarry,
} from "../../instruments/catalog";
import {
    carryForValue,
    familyHornEvents,
    heldHornEvents,
    slotEquipment,
} from "../equipmentSpans";
import { hornEventAt, planHornChannel, sectionCueCarry } from "../hornChannel";

const COUNTS = 24;
const GUARD = {
    name: "Color Guard",
    equipment: {
        id: "builtin:equipment.flag",
        name: "Flag",
        label: "Flag",
        holds: "flag" as const,
    },
};

/** A cue for marcher 1 on show count `count`. */
const cue = (
    id: number,
    type: string,
    count: number,
    value: string,
    extra: Partial<CueInput> = {},
): CueInput => ({
    id,
    type,
    beatId: 100 + count,
    value,
    marcherIds: [1],
    ...extra,
});
const equipment = (
    id: number,
    count: number,
    holds: string,
    extra: Partial<CueInput> = {},
) => cue(id, "equipment", count, `builtin:equipment.${holds}`, extra);

/** Marcher 1 of `section` over the show's cues: their pieces, and the compile. */
function compile(section: string, cues: CueInput[] = []) {
    const compiled = compileCues({
        beats: Array.from({ length: COUNTS }, (_, i) => ({
            id: 100 + i,
            duration: 0.5,
        })),
        marchers: [{ id: 1, section, carries: sectionCueCarry(section) }],
        cues,
        sections: [GUARD],
    });
    return {
        compiled,
        held: slotEquipment(
            compiled.segments(1, "equipment"),
            (c) => heldAt(compiled, 1, c),
            carryForSection(section),
        ),
    };
}

describe("carryForValue", () => {
    const flag6 = carryForSection("Color Guard");
    const trumpet = carryForSection("Trumpet");
    const v = (key: string) => `builtin:equipment.${key}`;

    it("keeps the performer's own piece when the item is it", () => {
        expect(carryForValue(v("flag"), "flag", flag6)).toBe(flag6);
        expect(carryForValue(v("trumpet"), "winds", trumpet)).toBe(trumpet);
        // a section without a catalog item: the fallback keeps its own piece
        expect(carryForValue(v("winds"), "winds", trumpet)).toBe(trumpet);
    });

    it("draws the item's own model for anyone, and nothing for Nothing", () => {
        expect(carryForValue(v("flag"), "flag", trumpet)).toEqual(
            guardCarry("flag6"),
        );
        expect(carryForValue(v("rifle"), "rifle", flag6)).toEqual(
            guardCarry("rifle"),
        );
        expect(carryForValue(v("sabre"), "sabre", null)).toEqual(
            guardCarry("sabre"),
        );
        expect(carryForValue(v("tuba"), "winds", flag6)).toEqual(
            carryForModel("contra"),
        );
        expect(carryForValue(v("altoSax"), "winds", trumpet)).toEqual({
            model: "altoSax",
            family: "sax",
        });
        expect(carryForValue(v("snare"), "battery", null)).toEqual({
            model: "snare",
            family: "snare",
        });
        expect(carryForValue(v("none"), "none", trumpet)).toBeNull();
        expect(carryForValue(v("winds"), "winds", flag6)).toBeNull();
    });
});

describe("slotEquipment", () => {
    it("is null for a performer who holds their section's piece all show", () => {
        expect(compile("Color Guard").held).toBeNull();
        expect(compile("Trumpet").held).toBeNull();
        expect(compile("Drum Major").held).toBeNull();
        // a cue for their own piece changes nothing either
        expect(
            compile("Color Guard", [equipment(1, 8, "flag")]).held,
        ).toBeNull();
    });

    it("swaps a guard's flag for a rifle on its count, and back on the next cue", () => {
        const { held } = compile("Color Guard", [
            equipment(1, 8, "rifle"),
            equipment(2, 16, "flag"),
        ]);
        expect(held).toEqual({
            carries: [carryForSection("Color Guard"), guardCarry("rifle")],
            spans: [
                { from: 0, held: 0 },
                { from: 8, held: 1 },
                { from: 16, held: 0 },
            ],
        });
    });

    it("empties the hands for a momentary Nothing, then gives the piece back", () => {
        const { held } = compile("Trumpet", [
            equipment(1, 8, "none", { length: 4 }),
        ]);
        expect(held).toEqual({
            carries: [carryForSection("Trumpet"), null],
            spans: [
                { from: 0, held: 0 },
                { from: 8, held: 1 },
                { from: 12, held: 0 },
            ],
        });
    });

    it("gives a performer who carries nothing a sabre", () => {
        const { held } = compile("Drum Major", [equipment(1, 4, "sabre")]);
        expect(held).toEqual({
            carries: [null, guardCarry("sabre")],
            spans: [
                { from: 0, held: 0 },
                { from: 4, held: 1 },
            ],
        });
    });
});

describe("heldHornEvents", () => {
    const eventsOf = (section: string, cues: CueInput[]) => {
        const { compiled, held } = compile(section, cues);
        const events = planHornChannel(compiled.segments(1, "position"), {
            defaultState: "up",
            secondsPerCount: () => 0.5,
        });
        return heldHornEvents(events, held!, "up");
    };
    const at = (events: ReturnType<typeof eventsOf>, c: number) => {
        const e = events[hornEventAt(events, c)];
        return [e.family, e.state, e.held];
    };

    it("plays each event on the piece in hand, and empty hands on Nothing", () => {
        const events = eventsOf("Trumpet", [
            cue(1, "position", 4, "builtin:horn.down"),
            equipment(2, 8, "none", { length: 4 }),
        ]);
        expect(at(events, 0)).toEqual(["trumpet", "up", 0]);
        expect(at(events, 5)).toEqual(["trumpet", "carry", 0]);
        expect(at(events, 8)).toEqual([null, "up", 1]);
        expect(at(events, 11)).toEqual([null, "up", 1]);
        // the horn comes back to its default hold, not horns down
        expect(at(events, 12)).toEqual(["trumpet", "up", 0]);
        expect(at(events, 20)).toEqual(["trumpet", "up", 0]);
    });

    it("switches a guard to the rifle's hold and back to the flag's", () => {
        const events = eventsOf("Color Guard", [
            equipment(1, 8, "rifle"),
            equipment(2, 16, "flag"),
        ]);
        expect(at(events, 7)).toEqual(["flag", "up", 0]);
        expect(at(events, 8)).toEqual(["rifle", "up", 1]);
        expect(at(events, 16)).toEqual(["flag", "up", 0]);
        expect(events.map((e) => e.from)).toEqual([0, 8, 16]);
    });

    it("lets a Position cue on the swap's count win over the default hold", () => {
        const events = eventsOf("Trumpet", [
            equipment(1, 8, "none", { length: 4 }),
            cue(2, "position", 12, "builtin:horn.down", { transition: 1 }),
        ]);
        expect(at(events, 12)).toEqual(["trumpet", "carry", 0]);
        // nothing starts before the horn is back in hand
        for (const e of events) if (e.from < 12) expect(e.to).toBeLessThan(12);
    });

    const position = (id: number, count: number, value: string, length = 2) =>
        cue(id, "position", count, `builtin:${value}`, { length });

    it("ends a rifle toss at a flag handed out inside it", () => {
        const events = eventsOf("Color Guard", [
            equipment(1, 0, "rifle"),
            position(2, 5, "rifle.toss1"),
            equipment(3, 6, "flag"),
        ]);
        const work = events.filter((e) => e.work);
        expect(work).toEqual([
            {
                from: 4.5,
                to: 6,
                state: "up",
                fromState: "up",
                work: {
                    move: "rifle.toss1",
                    release: 5,
                    length: 2,
                    airSeconds: 0.5,
                },
                family: "rifle",
                held: 1,
            },
        ]);
        // the flag comes in on its count, on its default hold
        expect(at(events, 6)).toEqual(["flag", "up", 0]);
        // no flag event plays the rifle's move
        for (const e of events)
            if (e.family === "flag") expect(e.work).toBeUndefined();
        for (const e of events) expect(e.to).toBeGreaterThanOrEqual(e.from);
    });

    it("drops a move whose family isn't the piece in hand at its release", () => {
        // a swing flag fits flag cues, but plays no flag move
        const events = eventsOf("Color Guard", [
            equipment(1, 0, "swingFlag"),
            position(2, 5, "flag.dropSpin"),
        ]);
        expect(events.some((e) => e.work)).toBe(false);
        expect(events.every((e) => e.state === "up")).toBe(true);
    });

    it("judges a move's piece at its recorded release, not from its start", () => {
        // a toss whose prep was taken: it starts on its release click
        const work = {
            from: 5,
            to: 8,
            state: "up" as const,
            fromState: "up" as const,
            work: {
                move: "rifle.toss1",
                release: 5,
                length: 2,
                airSeconds: 0.5,
            },
        };
        const events = heldHornEvents(
            [{ from: 0, to: 0, state: "up", fromState: null }, work],
            {
                carries: [guardCarry("rifle"), carryForSection("Color Guard")],
                spans: [
                    { from: 0, held: 0 },
                    { from: 5.25, held: 1 },
                ],
            },
            "up",
        );
        expect(events.filter((e) => e.work)).toEqual([
            { ...work, to: 5.25, family: "rifle", held: 0 },
        ]);
    });

    it("plays right flat as the rifle's up, so changing to it changes nothing", () => {
        const events = eventsOf("Color Guard", [
            equipment(1, 0, "rifle"),
            cue(2, "position", 4, "builtin:rifle.vertical", { transition: 2 }),
            cue(3, "position", 8, "builtin:rifle.rightFlat", {
                transition: 2,
            }),
        ]);
        expect(events.map((e) => [e.from, e.to, e.fromState, e.state])).toEqual(
            [
                [0, 0, null, "up"],
                [3, 4, "up", "rifle.vertical"],
                [4, 4, null, "rifle.vertical"],
                [7, 8, "rifle.vertical", "up"],
                [8, 8, null, "up"],
            ],
        );
    });

    it("plays a move through a position that only renames the hold under it", () => {
        // a 1-count toss plays 2 counts; right flat, the rifle's "up", comes in on 6
        const events = eventsOf("Color Guard", [
            equipment(1, 0, "rifle"),
            position(2, 5, "rifle.toss1", 1),
            cue(3, "position", 6, "builtin:rifle.rightFlat"),
        ]);
        expect(events.map((e) => [e.from, e.to, e.state, !!e.work])).toEqual([
            [0, 0, "up", false],
            [4.5, 8, "up", true],
            [8, 8, "up", false],
        ]);
    });

    it("settles a move into a position that changes the hold, and ends it at a swap", () => {
        const vertical = eventsOf("Color Guard", [
            equipment(1, 0, "rifle"),
            position(2, 5, "rifle.toss1", 1),
            cue(3, "position", 6, "builtin:rifle.vertical"),
        ]);
        // vertical arrives on 6, before the toss has settled: the toss settles into it
        expect(vertical.find((e) => e.work)).toMatchObject({
            from: 4.5,
            to: 8,
            fromState: "up",
            state: "rifle.vertical",
            work: { arrives: 6 },
        });
        // right flat on 6 keeps the toss going; the flag on 7 takes the rifle away
        const swapped = eventsOf("Color Guard", [
            equipment(1, 0, "rifle"),
            position(2, 5, "rifle.toss1", 1),
            cue(3, "position", 6, "builtin:rifle.rightFlat"),
            equipment(4, 7, "flag"),
        ]);
        expect(swapped.find((e) => e.work)?.to).toBe(7);
        expect(swapped.map((e) => [e.from, e.family])).toEqual([
            [0, "rifle"],
            [4.5, "rifle"],
            [7, "flag"],
        ]);
    });

    it("names a move's two positions as its piece does, and drops an arrival that changes nothing", () => {
        // right flat is the rifle's "up": arriving as the toss ends, it changes nothing
        const events = eventsOf("Color Guard", [
            equipment(1, 0, "rifle"),
            position(2, 5, "rifle.toss1"),
            cue(3, "position", 7, "builtin:rifle.rightFlat"),
        ]);
        expect(events.find((e) => e.work)).toEqual({
            from: 4.5,
            to: 8,
            state: "up",
            fromState: "up",
            work: {
                move: "rifle.toss1",
                release: 5,
                length: 2,
                airSeconds: 0.5,
            },
            family: "rifle",
            held: 1,
        });
    });

    it("holds a position that arrives with a new piece from the swap, not from the old piece's move's end", () => {
        // a flag's spin on 5 and 6; on 7 the rifle comes in, at vertical
        const events = eventsOf("Color Guard", [
            position(1, 5, "flag.dropSpin"),
            equipment(2, 7, "rifle"),
            cue(3, "position", 7, "builtin:rifle.vertical"),
        ]);
        // the spin ends on the flag's own hold, where the flag is taken away
        expect(events.find((e) => e.work)).toMatchObject({
            from: 5,
            to: 7,
            family: "flag",
            state: "up",
            fromState: "up",
        });
        expect(events.find((e) => e.work)?.work?.arrives).toBeUndefined();
        expect(at(events, 6.9)).toEqual(["flag", "up", 0]);
        expect(at(events, 7)).toEqual(["rifle", "rifle.vertical", 1]);
        expect(at(events, 7.5)).toEqual(["rifle", "rifle.vertical", 1]);
        expect(at(events, 9)).toEqual(["rifle", "rifle.vertical", 1]);
    });
});

describe("familyHornEvents", () => {
    const planned = (section: string, cues: CueInput[]) =>
        planHornChannel(
            compile(section, cues).compiled.segments(1, "position"),
            {
                defaultState: "up",
                secondsPerCount: () => 0.5,
            },
        );

    it("keeps a flag's spin, and drops it for a swing flag", () => {
        const spin = cue(1, "position", 5, "builtin:flag.dropSpin", {
            length: 2,
        });
        const events = planned("Color Guard", [spin]);
        expect(familyHornEvents(events, "flag")).toEqual(events);
        const swing = familyHornEvents(events, "swingFlag");
        expect(swing.some((e) => e.work)).toBe(false);
        expect(swing.every((e) => e.state === "up")).toBe(true);
    });

    it("plays a move through a position that only renames the hold under it", () => {
        const events = planned("Rifle", [
            cue(1, "position", 5, "builtin:rifle.toss1", { length: 2 }),
            cue(2, "position", 8, "builtin:rifle.rightFlat"),
        ]);
        // as planned, right flat's snap cuts the settled toss 0.2 s before 8
        expect(events.find((e) => e.work)?.to).toBe(7.6);
        expect(
            familyHornEvents(events, "rifle").map((e) => [
                e.from,
                e.to,
                e.state,
                !!e.work,
            ]),
        ).toEqual([
            [0, 0, "up", false],
            [4.5, 8, "up", true],
            [8, 8, "up", false],
        ]);
    });

    it("names an arriving position as the piece does", () => {
        const toss = cue(1, "position", 5, "builtin:rifle.toss1", {
            length: 2,
        });
        const events = planned("Rifle", [
            toss,
            cue(2, "position", 7, "builtin:rifle.rightFlat"),
        ]);
        // as planned, the toss settles into right flat, which arrives on 7
        expect(events.find((e) => e.work)).toMatchObject({
            to: 8,
            fromState: "up",
            state: "rifle.rightFlat",
            work: { arrives: 7 },
        });
        // on a rifle that is "up": nothing arrives
        expect(familyHornEvents(events, "rifle")).toEqual(
            familyHornEvents(planned("Rifle", [toss]), "rifle"),
        );
    });

    it("returns the events as planned for a performer with no guard cue", () => {
        const events = planned("Trumpet", [
            cue(1, "position", 4, "builtin:horn.down", { transition: 2 }),
        ]);
        expect(familyHornEvents(events, "trumpet")).toEqual(events);
        expect(familyHornEvents(events, null)).toEqual(events);
    });
});
