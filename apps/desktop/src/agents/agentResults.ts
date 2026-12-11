import type {
    AgentCommandResult,
    AgentRefusal,
    CommandRefusal,
    CommandResult,
} from "@/commands/result";
import { ID_KIND_NAMES, encodeId, encodeIds, type IdKind } from "./agentIds";

/**
 * Command results as agents get them (council plan 2026-12-11): every id with its kind prefix.
 * Commands keep integer ids; this is the one place they are encoded on the way out.
 */

/** The kind of the ids under each `changed` key */
const CHANGED_KINDS: Record<string, IdKind> = {
    marchers: "m",
    props: "m",
    pages: "pg",
};

/** The kind of a refusal's `ids`, from the parameter it names */
const kindOfParam = (param: string | undefined): IdKind =>
    param !== undefined && /^(when|page|pages)(\.|$)/.test(param) ? "pg" : "m";

export function agentRefusal(refusal: CommandRefusal): AgentRefusal {
    const { ids, ...rest } = refusal;
    return {
        ...rest,
        ...(ids === undefined
            ? {}
            : { ids: encodeIds(kindOfParam(refusal.param), ids) }),
    };
}

export function agentResult(result: CommandResult): AgentCommandResult {
    if (!result.ok) return agentRefusal(result);
    const { changed, warnings, target, ...rest } = result;
    return {
        ...rest,
        ...(changed === undefined
            ? {}
            : {
                  changed: Object.fromEntries(
                      Object.entries(changed).map(([kind, ids]) => [
                          kind,
                          encodeIds(CHANGED_KINDS[kind] ?? "m", ids),
                      ]),
                  ),
              }),
        ...(warnings === undefined
            ? {}
            : {
                  warnings: warnings.map(({ ids, ...warning }) => ({
                      ...warning,
                      ...(ids === undefined
                          ? {}
                          : { ids: encodeIds("m", ids) }),
                  })),
              }),
        ...(target === undefined
            ? {}
            : {
                  target: {
                      ...target,
                      ...(target.page === undefined || target.page === null
                          ? {}
                          : { page: encodeId("pg", target.page) }),
                      ...(target.pages === undefined
                          ? {}
                          : { pages: encodeIds("pg", target.pages) }),
                  },
              }),
    } as AgentCommandResult;
}

/** The refusal for an id given in the wrong form */
export function idRefusal(
    path: string,
    kind: IdKind,
    reason: string,
): AgentRefusal {
    return {
        ok: false,
        code: "invalid_params",
        reason,
        param: path,
        expected: `a ${ID_KIND_NAMES[kind]} id like ${encodeId(kind, kind === "pg" ? 31 : 41)}`,
    };
}
