import { describe, expect, it } from "vitest";
import {
    COORD_BOUND,
    validateDestination,
    validateDestinations,
    validateHome,
    validatePathParams,
    type ValidationResult,
} from "../validate";

/** What `JSON.parse("1e999")` yields: SQLite json_valid accepts it (QA-DB-31) */
const JSON_1E999: number = JSON.parse("1e999");
const B = COORD_BOUND;
/** Just beyond the bound, as the next double above 1e6 */
const BEYOND = B + 1e-9;

const ok = (r: { ok: boolean }) => expect(r.ok).toBe(true);
function rejects(r: ValidationResult, code: string, path?: string) {
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.length).toBeGreaterThan(0);
    for (const e of r.errors) {
        expect(e.code).toBe(code);
        expect(e.message.length).toBeGreaterThan(0);
    }
    if (path !== undefined) expect(r.errors.map((e) => e.path)).toContain(path);
}

describe("validatePathParams", () => {
    const paramsBad = (
        style: Parameters<typeof validatePathParams>[0],
        p: unknown,
        path?: string,
    ) => rejects(validatePathParams(style, p), "E-P1", path);

    it("direct requires null", () => {
        ok(validatePathParams("direct", null));
        paramsBad("direct", {});
        paramsBad("direct", { bulge: 0.1 });
        paramsBad("direct", undefined);
        paramsBad("direct", 0);
    });
    it("arc accepts |bulge| <= 1/2 including exactly at the bound", () => {
        ok(validatePathParams("arc", { bulge: 0 }));
        ok(validatePathParams("arc", { bulge: 0.5 }));
        ok(validatePathParams("arc", { bulge: -0.5 }));
        ok(validatePathParams("arc", { bulge: 1e-300 }));
    });
    it("arc rejects |bulge| just beyond 1/2", () => {
        paramsBad("arc", { bulge: 0.5000000001 }, "bulge");
        paramsBad("arc", { bulge: -0.5000000001 }, "bulge");
        paramsBad("arc", { bulge: 2 }, "bulge");
        paramsBad("arc", { bulge: 1e200 }, "bulge");
    });
    it("arc rejects non-numeric and non-finite bulge (QA-DB-31)", () => {
        paramsBad("arc", { bulge: Infinity }, "bulge");
        paramsBad("arc", { bulge: JSON_1E999 }, "bulge");
        paramsBad("arc", { bulge: -Infinity }, "bulge");
        paramsBad("arc", { bulge: NaN }, "bulge");
        paramsBad("arc", { bulge: "0.1" }, "bulge");
        paramsBad("arc", { bulge: null }, "bulge");
    });
    it("arc rejects the wrong params for the style (QA-DB-25)", () => {
        paramsBad("arc", null);
        paramsBad("arc", {}, "bulge");
        paramsBad("arc", { waypoints: [] });
        paramsBad("arc", { bulge: 0.1, waypoints: [] }, "waypoints");
        paramsBad("arc", [0.1]);
    });
    it("follow_the_leader accepts empty and in-bound waypoints, at the bound", () => {
        ok(validatePathParams("follow_the_leader", { waypoints: [] }));
        ok(
            validatePathParams("follow_the_leader", {
                waypoints: [
                    [1, 2],
                    [3, 4],
                ],
            }),
        );
        ok(
            validatePathParams("follow_the_leader", {
                waypoints: [
                    [B, -B],
                    [-B, B],
                ],
            }),
        );
        // Repeated waypoints are legal
        ok(
            validatePathParams("follow_the_leader", {
                waypoints: [
                    [1, 1],
                    [1, 1],
                ],
            }),
        );
    });
    it("follow_the_leader rejects waypoints beyond the bound or non-finite", () => {
        paramsBad(
            "follow_the_leader",
            { waypoints: [[BEYOND, 0]] },
            "waypoints[0][0]",
        );
        paramsBad(
            "follow_the_leader",
            {
                waypoints: [
                    [0, 0],
                    [0, -BEYOND],
                ],
            },
            "waypoints[1][1]",
        );
        paramsBad(
            "follow_the_leader",
            { waypoints: [[Infinity, 0]] },
            "waypoints[0][0]",
        );
        paramsBad(
            "follow_the_leader",
            { waypoints: [[0, JSON_1E999]] },
            "waypoints[0][1]",
        );
        paramsBad(
            "follow_the_leader",
            { waypoints: [[NaN, 0]] },
            "waypoints[0][0]",
        );
    });
    it("follow_the_leader rejects the wrong params for the style (QA-DB-25)", () => {
        paramsBad("follow_the_leader", null);
        paramsBad("follow_the_leader", {}, "waypoints");
        paramsBad("follow_the_leader", { bulge: 0.1 });
        paramsBad("follow_the_leader", { waypoints: "x" }, "waypoints");
        paramsBad("follow_the_leader", { waypoints: [[1]] }, "waypoints[0]");
        paramsBad(
            "follow_the_leader",
            { waypoints: [["1", 2]] },
            "waypoints[0][0]",
        );
        paramsBad("follow_the_leader", [[0, 0]]);
    });
    it("rejects an unknown style", () => {
        rejects(validatePathParams("teleport" as never, null), "E-P1");
    });
});

describe("validateDestinations, validateDestination and validateHome", () => {
    it("accepts one in-bound point per slot, at the bound", () => {
        ok(
            validateDestinations(
                [
                    [0, 0],
                    [B, -B],
                ],
                2,
            ),
        );
        ok(validateDestinations([[1, 1]], 1));
        ok(validateDestination([-B, B]));
        ok(validateHome([B, B]));
        ok(validateHome([-B, -B]));
        ok(validateHome([0, 0]));
    });
    it("rejects a wrong count", () => {
        rejects(validateDestinations([[0, 0]], 2), "E-D2");
        rejects(
            validateDestinations(
                [
                    [0, 0],
                    [1, 1],
                ],
                1,
            ),
            "E-D2",
        );
        rejects(validateDestinations([], 0), "E-D2");
        rejects(validateDestinations([[0, 0]], 1.5), "E-D2");
    });
    it("rejects points beyond the bound", () => {
        rejects(
            validateDestinations(
                [
                    [0, 0],
                    [BEYOND, 0],
                ],
                2,
            ),
            "E-D2",
            "[1][0]",
        );
        rejects(validateDestination([0, -BEYOND]), "E-D2", "point[1]");
        rejects(validateHome([BEYOND, 0]), "E-N2", "home[0]");
        rejects(validateHome([0, -BEYOND]), "E-N2", "home[1]");
    });
    it("rejects non-finite and non-numeric coordinates (QA-DB-31, QA-DB-40)", () => {
        rejects(validateDestinations([[Infinity, 0]], 1), "E-D2", "[0][0]");
        rejects(validateDestinations([[0, JSON_1E999]], 1), "E-D2", "[0][1]");
        rejects(validateDestinations([[NaN, 0]], 1), "E-D2", "[0][0]");
        rejects(validateDestinations([["3", 0]], 1), "E-D2", "[0][0]");
        rejects(validateHome([NaN, 0]), "E-N2", "home[0]");
        rejects(validateHome([0, Infinity]), "E-N2", "home[1]");
        rejects(validateHome([0, -JSON_1E999]), "E-N2", "home[1]");
    });
    it("rejects non-array and malformed input", () => {
        rejects(validateDestinations("nope", 1), "E-D2");
        rejects(validateDestinations([[1, 2, 3]], 1), "E-D2", "[0]");
        rejects(validateHome(null), "E-N2");
        rejects(validateHome([1]), "E-N2");
        rejects(validateDestination({ x: 1, y: 2 }), "E-D2");
    });
});
