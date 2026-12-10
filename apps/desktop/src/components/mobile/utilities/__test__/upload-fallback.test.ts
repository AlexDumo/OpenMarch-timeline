// @vitest-environment node
import fs from "fs";
import { createRequire } from "module";
import { describe, expect, it } from "vitest";
import {
    safeValidateOpenMarchData,
    validateOpenMarchData,
    type OpenMarchShowData,
} from "@openmarch/schema";
import { fitShowForUpload } from "../upload-fallback";

/** The schema package's own example: 3 performers, 4 props, facing and visible tracks */
const example = (): OpenMarchShowData => {
    const require = createRequire(import.meta.url);
    const file = require.resolve("@openmarch/schema/examples/props.om");
    return validateOpenMarchData(JSON.parse(fs.readFileSync(file, "utf8")));
};

const names = {
    props: new Map([
        ["1", "Tarp"],
        ["2", "Platform"],
        ["3", "Backdrop"],
        ["4", "Marimba"],
    ]),
    performers: new Map([
        ["1", "B1"],
        ["2", "T1"],
        ["3", "M1"],
    ]),
};

/** A deep copy to break */
const copy = (show: OpenMarchShowData) =>
    JSON.parse(JSON.stringify(show)) as OpenMarchShowData & {
        [k: string]: unknown;
    };

const arcPath = {
    v: 1,
    from: [0, 0],
    shapes: [{ kind: "arc", to: [8, 0], bend: 0.5 }],
    keys: [
        { tick: 0, u: 0 },
        { tick: 960, u: 1 },
    ],
};

describe("fitShowForUpload", () => {
    it("keeps a valid show as it is", () => {
        const show = example();
        const fit = fitShowForUpload(show, names);
        expect(fit.simplified).toEqual([]);
        expect(fit.show).toEqual(show);
    });

    it("leaves out only a prop that breaks a rule, and names it", () => {
        const show = copy(example());
        // PR-2: a ring point outside its box
        (show.props!.items[1]!.rings[0]!.points as number[][])[0] = [0.9, 0];
        const fit = fitShowForUpload(show, names);
        expect(fit.simplified).toEqual([
            { kind: "prop", id: "2", name: "Platform" },
        ]);
        expect(fit.show.props!.items.map((p) => p.id)).toEqual(["1", "3", "4"]);
        // Its coordinates go with it; everything else stays
        expect(fit.show.props!.coordinates.some((c) => c.propId === "2")).toBe(
            false,
        );
        expect(fit.show.facing).toEqual(example().facing);
        expect(fit.show.visible).toEqual(example().visible);
        expect(safeValidateOpenMarchData(fit.show).success).toBe(true);
    });

    it("leaves out only a prop's broken track, keeping the prop", () => {
        const show = copy(example());
        const prop = show.props!.items[0]! as { facing?: unknown };
        // TR-3: an ease that starts before the show
        prop.facing = [{ tick: 100, easeTicks: 500, degrees: 90 }];
        const fit = fitShowForUpload(show, names);
        expect(fit.simplified).toEqual([
            { kind: "prop", id: "1", name: "Tarp" },
        ]);
        expect(fit.show.props!.items[0]!.facing).toBeUndefined();
        expect(fit.show.props!.items).toHaveLength(4);
    });

    it("leaves out only a performer's broken track", () => {
        const show = copy(example());
        (show.facing![1]!.keys as unknown[]).push({
            tick: 0,
            easeTicks: 0,
            degrees: 10,
        });
        const fit = fitShowForUpload(show, names);
        expect(fit.simplified).toEqual([
            { kind: "performer", id: "2", name: "T1" },
        ]);
        expect(fit.show.facing!.map((f) => f.marcherId)).toEqual(["1"]);
    });

    it("leaves out every exact path of a performer one of whose paths breaks a rule", () => {
        const show = copy(example());
        show.exactPaths = [
            { marcherId: "1", startTick: 0, endTick: 960, path: arcPath },
            // EP-P2: the end isn't the start plus the path's length
            { marcherId: "3", startTick: 0, endTick: 900, path: arcPath },
            { marcherId: "3", startTick: 960, endTick: 1920, path: arcPath },
        ] as OpenMarchShowData["exactPaths"];
        const fit = fitShowForUpload(show, names);
        expect(fit.simplified).toEqual([
            { kind: "performer", id: "3", name: "M1" },
        ]);
        expect(fit.show.exactPaths!.map((e) => e.marcherId)).toEqual(["1"]);
    });

    it("still refuses a show whose older parts break a rule", () => {
        const show = copy(example());
        (show.coordinates[0] as { xSteps: unknown }).xSteps = "left";
        expect(() => fitShowForUpload(show, names)).toThrow(
            /schema validation failed/,
        );
    });
});
