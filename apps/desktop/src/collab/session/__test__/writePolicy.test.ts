import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
    collabWritePolicy,
    WRITE_POLICY,
    WRITE_POLICY_PREFIXES,
    writePolicyRow,
} from "../writePolicy";

const DOC = path.resolve(
    __dirname,
    "../../../../../../docs/collaboration/write-policy.md",
);

describe("collabWritePolicy", () => {
    it("blocks step names it doesn't know", () => {
        expect(collabWritePolicy("someNewWrite")).toBe("block");
        expect(writePolicyRow("someNewWrite")).toBeUndefined();
        // Not fooled by the object's own properties
        expect(collabWritePolicy("constructor")).toBe("block");
        expect(collabWritePolicy("toString")).toBe("block");
    });

    it("sends the person's common edits as a replacement", () => {
        for (const name of [
            "moveMarchers",
            "movePageFlag",
            "createMarchers",
            "updateUtility",
        ])
            expect(collabWritePolicy(name)).toBe("replace");
    });

    it("blocks imports and the writes a session's file mustn't take", () => {
        for (const name of [
            "importDrill",
            "updateFieldsPropertiesJSON",
            "loadTimelineFixture",
            "createBeatsAndPages",
        ])
            expect(collabWritePolicy(name)).toBe("block");
    });

    it("follows the fieldEdit: prefix", () => {
        expect(collabWritePolicy("fieldEdit:resize")).toBe("replace");
        expect(writePolicyRow("fieldEdit:anything")?.command).toBe(
            "configureField",
        );
        expect(collabWritePolicy("fieldEditing")).toBe("block");
    });

    it("gives every row a reason", () => {
        for (const [name, row] of Object.entries(WRITE_POLICY)) {
            expect(row.why.length, name).toBeGreaterThan(0);
            expect(["replace", "block"]).toContain(row.policy);
        }
    });
});

describe("docs/collaboration/write-policy.md", () => {
    const doc = fs.readFileSync(DOC, "utf8");

    it("lists every step name with its policy", () => {
        const missing = Object.entries(WRITE_POLICY).filter(
            ([name, row]) =>
                !new RegExp(
                    `^\\| \`${name}\` +\\|[^\\n]*\\| ${row.policy} +\\|`,
                    "m",
                ).test(doc),
        );
        expect(missing.map(([name]) => name)).toEqual([]);
    });

    it("names every prefix", () => {
        for (const prefix of WRITE_POLICY_PREFIXES)
            expect(doc).toContain(`\`${prefix}\``);
    });
});
