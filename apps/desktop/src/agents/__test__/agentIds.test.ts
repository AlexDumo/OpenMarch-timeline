import { describe, expect, it } from "vitest";
import { z } from "zod";
import { whenSchema } from "@/commands/when";
import {
    agentIdOverride,
    decodeAgentIds,
    encodeId,
    idKindAt,
    idSchema,
} from "../agentIds";
import { agentRefusal, agentResult } from "../agentResults";
import { SERVER_INSTRUCTIONS } from "@om-electron/main/agents/mcpServer";

/**
 * Typed ids at the agent boundary (council plan 2026-12-11): `m_41` and `pg_31` for agents,
 * integers inside the app.
 */

const params = z
    .object({
        marchers: z.array(idSchema("m")).length(2),
        when: whenSchema.optional(),
        note: z.string().optional(),
    })
    .strict();

describe("decoding an agent's ids", () => {
    it("turns prefixed strings into integers, inside arrays and unions", () => {
        expect(
            decodeAgentIds(params, {
                marchers: ["m_8", "m_9"],
                when: { page: "pg_0" },
                note: "pg_3 stays text",
            }),
        ).toEqual({
            value: {
                marchers: [8, 9],
                when: { page: 0 },
                note: "pg_3 stays text",
            },
        });
        // The other union form passes through
        expect(
            decodeAgentIds(params, {
                marchers: ["m_1", "m_2"],
                when: { context: "cx_abc" },
            }),
        ).toEqual({
            value: { marchers: [1, 2], when: { context: "cx_abc" } },
        });
    });

    it("refuses a bare number or the wrong kind, naming the full path", () => {
        expect(decodeAgentIds(params, { marchers: [8, "m_9"] })).toEqual({
            error: { path: "marchers.0", kind: "m" },
        });
        expect(
            decodeAgentIds(params, {
                marchers: ["m_1", "m_2"],
                when: { page: "m_5" },
            }),
        ).toEqual({ error: { path: "when.page", kind: "pg" } });
        expect(
            decodeAgentIds(params, {
                marchers: ["m_1", "m_2"],
                when: { page: 5 },
            }),
        ).toEqual({ error: { path: "when.page", kind: "pg" } });
    });

    it("decodes discriminated unions by their tag, records, tuples and preprocessed ids", () => {
        const tagged = z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("page"), id: idSchema("pg") }),
            z.object({ kind: z.literal("marcher"), id: idSchema("m") }),
        ]);
        expect(decodeAgentIds(tagged, { kind: "marcher", id: "m_5" })).toEqual({
            value: { kind: "marcher", id: 5 },
        });
        expect(decodeAgentIds(tagged, { kind: "marcher", id: 5 })).toEqual({
            error: { path: "id", kind: "m" },
        });
        expect(
            decodeAgentIds(z.record(z.string(), idSchema("pg")), { a: "pg_3" }),
        ).toEqual({ value: { a: 3 } });
        expect(
            decodeAgentIds(z.tuple([idSchema("m"), idSchema("pg")]), [
                "m_1",
                "pg_2",
            ]),
        ).toEqual({ value: [1, 2] });
        expect(
            decodeAgentIds(
                z.preprocess((v) => v, idSchema("pg")),
                "pg_4",
            ),
        ).toEqual({ value: 4 });
    });

    it("finds the id kind of a parameter path, for refusals", () => {
        expect(idKindAt(params, ["when", "page"])).toBe("pg");
        expect(idKindAt(params, ["marchers"])).toBe("m");
        expect(idKindAt(params, ["marchers", "1"])).toBe("m");
        expect(idKindAt(params, ["note"])).toBeUndefined();
        // A missing or null id says what it takes, never "a number"
        expect(
            agentRefusal(
                {
                    ok: false,
                    code: "invalid_params",
                    reason: "R.",
                    param: "when.page",
                    expected: "a number",
                },
                params,
            ),
        ).toMatchObject({ expected: "a page id like pg_31" });
        // An id whose kind can't be told is a bug: loud in tests
        expect(() =>
            agentRefusal(
                {
                    ok: false,
                    code: "not_found",
                    reason: "R.",
                    param: "note",
                    ids: [1],
                },
                params,
            ),
        ).toThrow(/id kind/);
        expect(() =>
            agentResult({ ok: true, summary: "S.", changed: { cues: [1] } }),
        ).toThrow(/id kind/);
    });

    it("leaves what it doesn't know for the command's own parsing", () => {
        expect(decodeAgentIds(params, { extra: 1 })).toEqual({
            value: { extra: 1 },
        });
        expect(decodeAgentIds(params, null)).toEqual({ value: null });
    });

    it("lists ids as prefixed strings in the agent's schema", () => {
        const json = z.toJSONSchema(params, {
            target: "draft-2020-12",
            io: "input",
            override: agentIdOverride,
        }) as { properties: Record<string, { items?: unknown }> };
        expect(json.properties.marchers!.items).toMatchObject({
            type: "string",
            pattern: "^m_([1-9][0-9]*)$",
        });
    });
});

describe("encoding a command's result", () => {
    it("prefixes every id by its kind", () => {
        expect(
            agentResult({
                ok: true,
                summary: "Done.",
                target: { page: 3, start_beat: 9, end_beat: 17 },
                changed: { marchers: [8], pages: [3] },
                warnings: [{ code: "w", message: "M.", ids: [8] }],
            }),
        ).toEqual({
            ok: true,
            summary: "Done.",
            target: { page: "pg_3", start_beat: 9, end_beat: 17 },
            changed: { marchers: ["m_8"], pages: ["pg_3"] },
            warnings: [{ code: "w", message: "M.", ids: ["m_8"] }],
        });
        expect(
            agentResult(
                {
                    ok: false,
                    code: "not_found",
                    reason: "R.",
                    param: "when.page",
                    ids: [3],
                },
                params,
            ),
        ).toMatchObject({ ids: ["pg_3"] });
        expect(encodeId("m", 41)).toBe("m_41");
    });

    it("the server tells agents once what every tool shares", () => {
        for (const term of ["pg_31", "expect_revision", "get_context", "undo"])
            expect(SERVER_INSTRUCTIONS).toContain(term);
    });
});
