import { z } from "zod";

/**
 * Typed ids at the agent boundary (council plan 2026-12-11, ADR 0022 second amendment). Inside the
 * app, marchers and pages are plain integers. An agent sees them with a kind prefix, `m_41` for a
 * marcher or prop and `pg_31` for a page, so a page id can't be mistaken for a page number (page
 * 31 by id may be the show's 5th page) or a marcher id for a page id.
 *
 * Commands keep integer parameters; an id parameter is marked with `idSchema(kind)`. The agent's
 * input schema shows it as a prefixed string (`agentIdOverride`), and `decodeAgentIds` turns the
 * agent's strings back into integers before the command's own parsing. A bare number where an id
 * belongs is refused, which is the mix-up this prevents. Results are encoded on the way out.
 */

export type IdKind = "m" | "pg";

/** What each prefix names, for descriptions */
export const ID_KIND_NAMES: Record<IdKind, string> = {
    m: "marcher or prop",
    pg: "page",
};

const PATTERN: Record<IdKind, RegExp> = {
    m: /^m_([1-9][0-9]*)$/,
    pg: /^pg_(0|[1-9][0-9]*)$/,
};

/** An id parameter of `kind`: an integer inside the app, a prefixed string for agents */
export function idSchema(kind: IdKind, description?: string) {
    const base =
        kind === "pg" ? z.number().int().min(0) : z.number().int().positive();
    return base.meta({
        agentId: kind,
        ...(description === undefined ? {} : { description }),
    });
}

/** `n` as an agent sees it: `m_41`, `pg_31` */
export const encodeId = (kind: IdKind, n: number): string => `${kind}_${n}`;

/** Several ids as an agent sees them */
export const encodeIds = (kind: IdKind, ids: readonly number[]): string[] =>
    ids.map((id) => encodeId(kind, id));

/** The kind an id schema carries, if it is one */
function idKindOf(schema: z.ZodType): IdKind | undefined {
    const meta = schema.meta() as { agentId?: IdKind } | undefined;
    return meta?.agentId;
}

/**
 * For `z.toJSONSchema(…, { override })`: an id parameter is listed as a string with its prefix
 * pattern, its description kept
 */
export function agentIdOverride(ctx: {
    zodSchema: unknown;
    jsonSchema: Record<string, unknown>;
}): void {
    const kind = idKindOf(ctx.zodSchema as z.ZodType);
    if (!kind) return;
    const description = ctx.jsonSchema.description;
    for (const key of Object.keys(ctx.jsonSchema)) delete ctx.jsonSchema[key];
    Object.assign(ctx.jsonSchema, {
        type: "string",
        pattern: PATTERN[kind].source,
        description:
            typeof description === "string"
                ? description
                : `A ${ID_KIND_NAMES[kind]} id, like ${encodeId(kind, kind === "pg" ? 31 : 41)}.`,
    });
}

/** Where the agent put a value an id parameter can't take */
export interface IdDecodeError {
    readonly path: string;
    readonly kind: IdKind;
}

type Def = {
    type: string;
    shape?: Record<string, z.ZodType>;
    element?: z.ZodType;
    innerType?: z.ZodType;
    options?: z.ZodType[];
    in?: z.ZodType;
};

const defOf = (schema: z.ZodType): Def =>
    (schema as unknown as { def: Def }).def;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The agent's `value` for `schema` with every id string turned into its integer. Anything the
 * walk doesn't recognize is passed through for the command's own parsing to judge; only an id in
 * the wrong form is reported here.
 */
export function decodeAgentIds(
    schema: z.ZodType,
    value: unknown,
    path: readonly (string | number)[] = [],
): { value: unknown } | { error: IdDecodeError } {
    const kind = idKindOf(schema);
    if (kind) {
        const match =
            typeof value === "string" ? PATTERN[kind].exec(value) : null;
        if (!match)
            return { error: { path: path.join(".") || "(root)", kind } };
        return { value: Number(match[1]) };
    }
    const def = defOf(schema);
    switch (def.type) {
        case "object": {
            if (!isRecord(value) || !def.shape) return { value };
            const out: Record<string, unknown> = { ...value };
            for (const [key, child] of Object.entries(def.shape)) {
                if (!(key in value)) continue;
                const decoded = decodeAgentIds(child, value[key], [
                    ...path,
                    key,
                ]);
                if ("error" in decoded) return decoded;
                out[key] = decoded.value;
            }
            return { value: out };
        }
        case "array": {
            if (!Array.isArray(value) || !def.element) return { value };
            const out: unknown[] = [];
            for (const [index, item] of value.entries()) {
                const decoded = decodeAgentIds(def.element, item, [
                    ...path,
                    index,
                ]);
                if ("error" in decoded) return decoded;
                out.push(decoded.value);
            }
            return { value: out };
        }
        case "optional":
        case "nullable":
        case "default":
        case "readonly":
            if (value === undefined || value === null || !def.innerType)
                return { value };
            return decodeAgentIds(def.innerType, value, path);
        case "pipe":
            return def.in ? decodeAgentIds(def.in, value, path) : { value };
        case "union": {
            // The option whose keys the value uses (objects), else the first that decodes
            let firstError: { error: IdDecodeError } | undefined;
            for (const option of def.options ?? []) {
                const optionDef = defOf(option);
                if (
                    optionDef.type === "object" &&
                    isRecord(value) &&
                    optionDef.shape &&
                    !Object.keys(value).every((key) => key in optionDef.shape!)
                )
                    continue;
                const decoded = decodeAgentIds(option, value, path);
                if ("value" in decoded) return decoded;
                firstError ??= decoded;
            }
            return firstError ?? { value };
        }
        default:
            return { value };
    }
}
