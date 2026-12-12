import { describe, expect, it } from "vitest";
import { compileCues } from "../compile";
import {
    CUE_ALIAS_SETTINGS,
    CUE_LIBRARY,
    CUE_VALUE_ALIASES,
    cueLibraryValue,
    cueValueLookup,
    currentCueValueId,
    defaultCueValue,
} from "../library";
import { values } from "../library/guardRifle";

/**
 * The rifle's Position cue ids, in the order `CUE_LIBRARY` lists them. Shows
 * store these ids: never rename or remove one. A new value is a new line
 * here and in `library/guardRifle.ts`, in the same place in both, and
 * touches no other family's file. The one renaming so far (owner,
 * 2026-12-12: modern color guard names, not military ones) keeps the old
 * ids working through `CUE_VALUE_ALIASES`, and so do the single and double
 * toss, which became one toss thrown by its number (owner, 2026-12-12).
 */
const IDS = [
    "builtin:rifle.rightFlat",
    "builtin:rifle.leftFlat",
    "builtin:rifle.vertical",
    "builtin:rifle.dropSpin",
    "builtin:rifle.toss",
];

describe("the rifle's cue values", () => {
    it("keep the same ids in the same order", () => {
        expect(values.map((v) => v.id)).toEqual(IDS);
    });

    it("name the positions in modern color guard terms", () => {
        expect(
            values
                .filter((v) => v.natural !== "momentary")
                .map((v) => [v.id, v.name, v.label]),
        ).toEqual([
            ["builtin:rifle.rightFlat", "Right flat", "R flat"],
            ["builtin:rifle.leftFlat", "Left flat", "L flat"],
            ["builtin:rifle.vertical", "Vertical", "Vert"],
        ]);
    });
});

describe("the rifle's renamed values", () => {
    it("are offered under their new ids only", () => {
        const ids = CUE_LIBRARY.map((v) => v.id);
        expect(ids).not.toContain("builtin:rifle.portArms");
        expect(ids).not.toContain("builtin:rifle.present");
    });

    it("still resolve from a show that stored the old ids", () => {
        expect(CUE_VALUE_ALIASES).toEqual({
            "builtin:rifle.portArms": "builtin:rifle.rightFlat",
            "builtin:rifle.present": "builtin:rifle.vertical",
            "builtin:rifle.toss1": "builtin:rifle.toss",
            "builtin:rifle.toss2": "builtin:rifle.toss",
            "builtin:sabre.toss1": "builtin:sabre.toss",
        });
        expect(cueLibraryValue("builtin:rifle.portArms")?.id).toBe(
            "builtin:rifle.rightFlat",
        );
        expect(cueLibraryValue("builtin:rifle.present")?.id).toBe(
            "builtin:rifle.vertical",
        );
        const lookup = cueValueLookup();
        expect(lookup("builtin:rifle.present")?.id).toBe(
            "builtin:rifle.vertical",
        );
        expect(currentCueValueId("builtin:rifle.portArms")).toBe(
            "builtin:rifle.rightFlat",
        );
        expect(currentCueValueId("builtin:rifle.toss")).toBe(
            "builtin:rifle.toss",
        );
        expect(currentCueValueId("constructor")).toBe("constructor");
    });

    it("makes right flat the rifle's default position", () => {
        expect(defaultCueValue("position", "rifle")).toBe(
            "builtin:rifle.rightFlat",
        );
    });
});

describe("the rifle's toss (owner, 2026-12-12: a toss is thrown by its number)", () => {
    const beats = Array.from({ length: 16 }, (_, i) => ({
        id: 100 + i,
        duration: 0.5,
    }));
    const compiled = (value: string, settings?: Record<string, unknown>) =>
        compileCues({
            beats,
            marchers: [{ id: 1, section: "Rifle", carries: "rifle" }],
            cues: [
                {
                    id: 1,
                    type: "position",
                    beatId: 104,
                    value,
                    marcherIds: [1],
                    length: 2,
                    ...(settings ? { settings } : {}),
                },
            ],
            sections: [],
        })
            .segments(1, "position")
            .find((s) => s.kind === "momentary");

    it("is one value, momentary and locked, a count long unless its cue says, with its number as a setting", () => {
        const toss = cueLibraryValue("builtin:rifle.toss");
        expect(toss).toMatchObject({
            id: "builtin:rifle.toss",
            name: "Toss",
            label: "Toss",
            natural: "momentary",
            locked: true,
            defaultLength: 1,
            fits: ["rifle"],
            settings: [{ key: "turns", kind: "number", default: 1 }],
        });
        expect(
            values.filter((v) => v.natural === "momentary").map((v) => v.id),
        ).toEqual(["builtin:rifle.dropSpin", "builtin:rifle.toss"]);
    });

    it("offers one toss value per weapon and resolves the old ids to it", () => {
        const ids = CUE_LIBRARY.map((v) => v.id);
        for (const old of [
            "builtin:rifle.toss1",
            "builtin:rifle.toss2",
            "builtin:sabre.toss1",
        ])
            expect(ids).not.toContain(old);
        expect(ids.filter((id) => /^builtin:rifle\.toss/.test(id))).toEqual([
            "builtin:rifle.toss",
        ]);
        expect(ids.filter((id) => /^builtin:sabre\.toss/.test(id))).toEqual([
            "builtin:sabre.toss",
        ]);
        expect(cueLibraryValue("builtin:rifle.toss1")?.id).toBe(
            "builtin:rifle.toss",
        );
        expect(cueLibraryValue("builtin:rifle.toss2")?.id).toBe(
            "builtin:rifle.toss",
        );
        expect(cueLibraryValue("builtin:sabre.toss1")?.id).toBe(
            "builtin:sabre.toss",
        );
        expect(cueValueLookup()("builtin:rifle.toss2")?.id).toBe(
            "builtin:rifle.toss",
        );
    });

    it("compiles a toss with its number: 1 unless the cue sets it", () => {
        expect(compiled("builtin:rifle.toss")).toMatchObject({
            value: "builtin:rifle.toss",
            settings: { turns: 1 },
        });
        expect(compiled("builtin:rifle.toss", { turns: 6 })).toMatchObject({
            value: "builtin:rifle.toss",
            settings: { turns: 6 },
        });
    });

    it("compiles a stored single as a 1 and a stored double as a 2", () => {
        expect(compiled("builtin:rifle.toss1")).toMatchObject({
            value: "builtin:rifle.toss",
            settings: { turns: 1 },
        });
        expect(compiled("builtin:rifle.toss2")).toMatchObject({
            value: "builtin:rifle.toss",
            settings: { turns: 2 },
        });
        // the double is the toss with another default, not another value
        expect(cueLibraryValue("builtin:rifle.toss2")).toMatchObject({
            id: "builtin:rifle.toss",
            settings: [{ key: "turns", kind: "number", default: 2 }],
        });
        expect(CUE_ALIAS_SETTINGS).toEqual({
            "builtin:rifle.toss2": { turns: 2 },
        });
        // a cue's own number still wins
        expect(compiled("builtin:rifle.toss2", { turns: 5 })).toMatchObject({
            settings: { turns: 5 },
        });
    });
});
