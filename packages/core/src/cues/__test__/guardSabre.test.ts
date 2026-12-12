import { describe, expect, it } from "vitest";
import { cueLibraryValue } from "../library";
import { values } from "../library/guardSabre";

/**
 * The sabre's Position cue ids, in the order `CUE_LIBRARY` lists them. Shows
 * store these ids: never rename or remove one. A new value is a new line
 * here and in `library/guardSabre.ts`, in the same place in both, and
 * touches no other family's file. The single toss became the toss, thrown
 * by its number (owner, 2026-12-12); its old id resolves through
 * `CUE_VALUE_ALIASES`.
 */
const IDS = ["builtin:sabre.set", "builtin:sabre.toss"];

describe("the sabre's cue values", () => {
    it("keep the same ids in the same order", () => {
        expect(values.map((v) => v.id)).toEqual(IDS);
    });

    it("has one toss, thrown by its number, a count long unless its cue says", () => {
        expect(cueLibraryValue("builtin:sabre.toss")).toMatchObject({
            name: "Toss",
            label: "Toss",
            natural: "momentary",
            locked: true,
            defaultLength: 1,
            settings: [{ key: "turns", kind: "number", default: 1 }],
        });
        expect(cueLibraryValue("builtin:sabre.toss1")?.id).toBe(
            "builtin:sabre.toss",
        );
    });
});
