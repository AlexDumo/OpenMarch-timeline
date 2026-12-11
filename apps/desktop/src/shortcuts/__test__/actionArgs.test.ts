import { describe, expect, it } from "vitest";
import { ACTION_IDS, getActionDefinition } from "../definitions";
import { getDefaultActionArgs } from "../actionArgs";

describe("getDefaultActionArgs", () => {
    it("matches getActionDefinition(id).args for every registered action", () => {
        for (const id of ACTION_IDS) {
            expect(getDefaultActionArgs(id), `mismatch for ${id}`).toEqual(
                getActionDefinition(id).args,
            );
        }
    });
});
