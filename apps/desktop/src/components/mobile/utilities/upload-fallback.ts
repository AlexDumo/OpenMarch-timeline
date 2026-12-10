/**
 * An upload never fails because of the parts the phone app learned last (owner, 2026-12-09):
 * props, Facing and Visible tracks, and exact paths. The export checks the show strictly
 * (`safeValidateOpenMarchData`, as a writer should); when only those parts break a rule, it
 * leaves out exactly what broke (a prop, one of its tracks or exact paths, a performer's track
 * or exact paths) and uploads the rest, and the user is told whose drill looks simpler on
 * phones. Anything else that breaks a rule still stops the upload, as before.
 *
 * Pure: no React or database.
 */
import {
    formatValidationErrors,
    safeValidateOpenMarchData,
    skipBrokenParts,
    type OpenMarchShowData,
    type SkippedPart,
} from "@openmarch/schema";

/** Who a part left out belongs to. */
export interface SimplifiedPart {
    kind: "prop" | "performer";
    /** The prop's or performer's id in the file */
    id: string;
    /** What the user calls it: the prop's name, or the drill number */
    name: string;
}

/** The show to upload, and whose drill looks simpler on phones because parts were left out. */
export interface FitShow {
    show: OpenMarchShowData;
    simplified: SimplifiedPart[];
    /** Why each part was left out, for the console */
    reasons: string[];
}

type Names = {
    props: ReadonlyMap<string, string>;
    performers: ReadonlyMap<string, string>;
};

/** Who a skipped part belongs to: a prop under `props`, else a performer's track. */
function ownerOf(part: SkippedPart, names: Names): SimplifiedPart | null {
    const isProp = part.path[0] === "props";
    // A part the reader names only by where it was (a malformed coordinate) has no owner
    if (part.id === undefined) return null;
    const id = String(part.id);
    return isProp
        ? { kind: "prop", id, name: names.props.get(id) ?? part.label ?? id }
        : { kind: "performer", id, name: names.performers.get(id) ?? id };
}

const withoutField = (
    show: Record<string, unknown>,
    field: string,
): Record<string, unknown> => {
    const { [field]: _left, ...rest } = show;
    return rest;
};

/**
 * Performers' exact paths that break a rule, by the issues' paths (`["exactPaths", i, ...]`):
 * every path of those performers is left out, so they walk straight lines between sets rather
 * than standing still through the move that broke (EP-R2).
 */
function withoutBrokenExactPaths(
    show: Record<string, unknown>,
    issuePaths: readonly (readonly PropertyKey[])[],
): { show: Record<string, unknown>; marcherIds: string[] } | null {
    const entries = show.exactPaths;
    if (!Array.isArray(entries)) return null;
    const broken = new Set<string>();
    for (const path of issuePaths) {
        if (path[0] !== "exactPaths") continue;
        const entry: unknown =
            typeof path[1] === "number" ? entries[path[1]] : undefined;
        const id = (entry as { marcherId?: unknown } | undefined)?.marcherId;
        if (typeof id !== "string") return null;
        broken.add(id);
    }
    if (broken.size === 0) return null;
    const kept = entries.filter(
        (e) => !broken.has((e as { marcherId: string }).marcherId),
    );
    return {
        show:
            kept.length > 0
                ? { ...show, exactPaths: kept }
                : withoutField(show, "exactPaths"),
        marcherIds: [...broken],
    };
}

const unique = (parts: readonly SimplifiedPart[]) => {
    const seen = new Set<string>();
    return parts.filter((p) => {
        const key = `${p.kind}:${p.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

/**
 * The show as it can be uploaded. Strictly valid: as it is. Otherwise, step by step until it
 * is valid: the props and tracks that break a rule are left out (`skipBrokenParts`, what a
 * reader would skip); then the exact paths of performers whose paths break one; then every
 * prop and track; then every exact path. When even the show without any of them breaks a rule,
 * it throws as the export always has.
 *
 * `names` gives each prop's and performer's name by their id in the file, for the message.
 */
export function fitShowForUpload(
    show: OpenMarchShowData,
    names: Names,
): FitShow {
    const first = safeValidateOpenMarchData(show);
    if (first.success) return { show: first.data, simplified: [], reasons: [] };

    const simplified: SimplifiedPart[] = [];
    const reasons: string[] = [];
    const raw = show as unknown as Record<string, unknown>;

    // 1. What a reader would skip: a prop, a prop's track or path, a performer's track
    const { data, skipped } = skipBrokenParts(raw);
    let candidate = data as Record<string, unknown>;
    for (const part of skipped) {
        reasons.push(`${part.path.join(".")}: ${part.message}`);
        const owner = ownerOf(part, names);
        if (owner) simplified.push(owner);
    }
    let result = safeValidateOpenMarchData(candidate);

    // 2. Performers' exact paths that break a rule
    if (!result.success) {
        const fixed = withoutBrokenExactPaths(
            candidate,
            result.error.issues.map((i) => i.path),
        );
        if (fixed) {
            for (const id of fixed.marcherIds) {
                simplified.push({
                    kind: "performer",
                    id,
                    name: names.performers.get(id) ?? id,
                });
            }
            reasons.push(...formatValidationErrors(result.error));
            candidate = fixed.show;
            result = safeValidateOpenMarchData(candidate);
        }
    }

    // 3. and 4. Whole new parts, last resort
    for (const fields of [
        ["props", "facing", "visible"],
        ["exactPaths"],
    ] as const) {
        if (result.success) break;
        reasons.push(...formatValidationErrors(result.error));
        for (const field of fields) {
            const value = candidate[field];
            if (field === "props") {
                const items = (
                    value as { items?: { id: string }[] } | undefined
                )?.items;
                for (const item of items ?? [])
                    simplified.push({
                        kind: "prop",
                        id: item.id,
                        name: names.props.get(item.id) ?? item.id,
                    });
            } else if (Array.isArray(value)) {
                for (const entry of value as { marcherId: string }[])
                    simplified.push({
                        kind: "performer",
                        id: entry.marcherId,
                        name:
                            names.performers.get(entry.marcherId) ??
                            entry.marcherId,
                    });
            }
            candidate = withoutField(candidate, field);
        }
        result = safeValidateOpenMarchData(candidate);
    }

    if (!result.success) {
        // The parts every phone reads break a rule: refuse as the export always has
        const msgs = formatValidationErrors(result.error);
        throw new Error(
            `OpenMarch schema validation failed:\n${msgs.join("\n")}`,
        );
    }
    return { show: result.data, simplified: unique(simplified), reasons };
}
