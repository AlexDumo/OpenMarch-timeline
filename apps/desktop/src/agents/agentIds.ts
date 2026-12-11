// cspell:words prefault nonoptional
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
    discriminator?: string;
    in?: z.ZodType;
    out?: z.ZodType;
    valueType?: z.ZodType;
    items?: z.ZodType[];
    rest?: z.ZodType | null;
    left?: z.ZodType;
    right?: z.ZodType;
    values?: unknown[];
};

const defOf = (schema: z.ZodType): Def =>
    (schema as unknown as { def: Def }).def;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Wrappers whose inner schema is the one that matters */
const WRAPPERS = new Set([
    "optional",
    "nullable",
    "default",
    "prefault",
    "readonly",
    "catch",
    "nonoptional",
]);

/** A union's option for `value`: by its discriminator's literal, else by the keys it uses */
function optionsFor(def: Def, value: unknown): z.ZodType[] {
    const options = def.options ?? [];
    if (!isRecord(value)) return options;
    if (def.discriminator !== undefined) {
        const tag = value[def.discriminator];
        const tagged = options.filter((option) => {
            const field = defOf(option).shape?.[def.discriminator!];
            const values = field ? defOf(field).values : undefined;
            return values?.includes(tag) ?? false;
        });
        if (tagged.length > 0) return tagged;
    }
    return options.filter((option) => {
        const shape = defOf(option).shape;
        return !shape || Object.keys(value).every((key) => key in shape);
    });
}

/**
 * The agent's `value` for `schema` with every id string turned into its integer. Anything the
 * walk doesn't recognize is passed through for the command's own parsing to judge; only an id in
 * the wrong form is reported here. A missing or null id is left to that parsing too; its refusal
 * names the id's form through `idKindAt`.
 */
export function decodeAgentIds(
    schema: z.ZodType,
    value: unknown,
    path: readonly (string | number)[] = [],
): { value: unknown } | { error: IdDecodeError } {
    const kind = idKindOf(schema);
    if (kind) {
        if (value === undefined || value === null) return { value };
        const match =
            typeof value === "string" ? PATTERN[kind].exec(value) : null;
        if (!match)
            return { error: { path: path.join(".") || "(root)", kind } };
        return { value: Number(match[1]) };
    }
    const def = defOf(schema);
    if (WRAPPERS.has(def.type)) {
        if (value === undefined || value === null || !def.innerType)
            return { value };
        return decodeAgentIds(def.innerType, value, path);
    }
    switch (def.type) {
        case "object":
            return decodeObject(def, value, path);
        case "array": {
            if (!Array.isArray(value) || !def.element) return { value };
            return decodeEach(value, () => def.element!, path);
        }
        case "tuple": {
            if (!Array.isArray(value) || !def.items) return { value };
            return decodeEach(
                value,
                (index) => def.items![index] ?? def.rest ?? undefined,
                path,
            );
        }
        case "record":
            return decodeRecord(def, value, path);
        case "intersection": {
            if (!def.left || !def.right) return { value };
            const left = decodeAgentIds(def.left, value, path);
            if ("error" in left) return left;
            return decodeAgentIds(def.right, left.value, path);
        }
        case "pipe": {
            // A preprocess's input is a transform: the schema that matters is its output
            const first =
                def.in && defOf(def.in).type !== "transform" ? def.in : def.out;
            return first ? decodeAgentIds(first, value, path) : { value };
        }
        case "union": {
            let firstError: { error: IdDecodeError } | undefined;
            for (const option of optionsFor(def, value)) {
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

function decodeObject(
    def: Def,
    value: unknown,
    path: readonly (string | number)[],
): { value: unknown } | { error: IdDecodeError } {
    if (!isRecord(value) || !def.shape) return { value };
    const out: Record<string, unknown> = { ...value };
    for (const [key, child] of Object.entries(def.shape)) {
        if (!(key in value)) continue;
        const decoded = decodeAgentIds(child, value[key], [...path, key]);
        if ("error" in decoded) return decoded;
        out[key] = decoded.value;
    }
    return { value: out };
}

function decodeRecord(
    def: Def,
    value: unknown,
    path: readonly (string | number)[],
): { value: unknown } | { error: IdDecodeError } {
    if (!isRecord(value) || !def.valueType) return { value };
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
        const decoded = decodeAgentIds(def.valueType, item, [...path, key]);
        if ("error" in decoded) return decoded;
        out[key] = decoded.value;
    }
    return { value: out };
}

function decodeEach(
    value: readonly unknown[],
    schemaAt: (index: number) => z.ZodType | undefined,
    path: readonly (string | number)[],
): { value: unknown } | { error: IdDecodeError } {
    const out: unknown[] = [];
    for (const [index, item] of value.entries()) {
        const schema = schemaAt(index);
        if (!schema) {
            out.push(item);
            continue;
        }
        const decoded = decodeAgentIds(schema, item, [...path, index]);
        if ("error" in decoded) return decoded;
        out.push(decoded.value);
    }
    return { value: out };
}

/**
 * The id kind of the parameter at `path` ("when.page", "marchers.1", or "marchers" for a list of
 * ids), if it is one. For refusals: which prefix their ids take, and what an id parameter
 * expects. Union options are searched in order.
 */
export function idKindAt(
    schema: z.ZodType,
    path: readonly string[],
): IdKind | undefined {
    const kind = idKindOf(schema);
    if (kind) return kind;
    const def = defOf(schema);
    if (WRAPPERS.has(def.type))
        return def.innerType ? idKindAt(def.innerType, path) : undefined;
    const [head, ...rest] = path;
    switch (def.type) {
        case "object":
            if (head === undefined) return undefined;
            return def.shape?.[head]
                ? idKindAt(def.shape[head], rest)
                : undefined;
        case "array":
            // "marchers" names the list, "marchers.1" an item: both are ids of its kind
            if (!def.element) return undefined;
            return idKindAt(
                def.element,
                head !== undefined && /^\d+$/.test(head) ? rest : path,
            );
        case "tuple": {
            const item =
                head !== undefined && /^\d+$/.test(head)
                    ? def.items?.[Number(head)]
                    : undefined;
            return item ? idKindAt(item, rest) : undefined;
        }
        case "record":
            return def.valueType && head !== undefined
                ? idKindAt(def.valueType, rest)
                : undefined;
        case "intersection":
            return (
                (def.left && idKindAt(def.left, path)) ||
                (def.right && idKindAt(def.right, path)) ||
                undefined
            );
        case "pipe":
            return (
                (def.in && idKindAt(def.in, path)) ||
                (def.out && idKindAt(def.out, path)) ||
                undefined
            );
        case "union":
            for (const option of def.options ?? []) {
                const found = idKindAt(option, path);
                if (found) return found;
            }
            return undefined;
        default:
            return undefined;
    }
}

/** What an id parameter of `kind` expects, for refusals */
export const expectedId = (kind: IdKind): string =>
    `a ${ID_KIND_NAMES[kind]} id like ${encodeId(kind, kind === "pg" ? 31 : 41)}`;
