import { describe, expect, it } from "vitest";
import {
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
 * ids working through `CUE_VALUE_ALIASES`.
 */
const IDS = [
    "builtin:rifle.rightFlat",
    "builtin:rifle.leftFlat",
    "builtin:rifle.vertical",
    "builtin:rifle.dropSpin",
    "builtin:rifle.toss1",
    "builtin:rifle.toss2",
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
        expect(currentCueValueId("builtin:rifle.toss1")).toBe(
            "builtin:rifle.toss1",
        );
        expect(currentCueValueId("constructor")).toBe("constructor");
    });

    it("makes right flat the rifle's default position", () => {
        expect(defaultCueValue("position", "rifle")).toBe(
            "builtin:rifle.rightFlat",
        );
    });
});
