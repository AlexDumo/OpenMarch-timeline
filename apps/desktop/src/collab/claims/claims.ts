import type { PresenceActivity, PresenceStateV1 } from "@/collab/presence";
import { PRESENCE_MAX_SELECTION } from "@/collab/presence";
import type { Translate } from "@/shortcuts/labels";

/**
 * Soft performer claims (council 3, `claims` track). Someone who selects or edits performers
 * claims them for as long as the selection is held and for {@link CLAIM_AFTER_EDIT_MS} after
 * their last edit. Others see a ring and "Sam has Guard", and get an "Edit anyway" prompt before
 * they edit those performers. Never a lock: nothing here refuses a write.
 *
 * Everything here is pure (clock passed in), for tests.
 */

/** A claim outlives the last edit by this long */
export const CLAIM_AFTER_EDIT_MS = 10_000;

export type Claim = NonNullable<PresenceStateV1["claim"]>;

/** This person's own claim, from their selection and their recent edits */
export interface ClaimTracker {
    /** An edit of these performers happened now */
    readonly noteEdit: (ids: readonly number[]) => void;
    /** The claim now, for presence: selection ∪ recently edited, or undefined for none */
    readonly claim: (
        selection: readonly number[],
        activity: PresenceActivity,
    ) => Claim | undefined;
    /** When the edit part lapses (ms on the tracker's clock), or null when nothing will */
    readonly lapsesAt: () => number | null;
}

export function createClaimTracker(now: () => number): ClaimTracker {
    let edited: readonly number[] = [];
    let editedAt = -Infinity;
    const editLive = () => now() - editedAt < CLAIM_AFTER_EDIT_MS;
    return {
        noteEdit(ids) {
            if (ids.length === 0) return;
            edited = [...ids];
            editedAt = now();
        },
        claim(selection, activity) {
            // A hidden window holds no claim: a selection left behind isn't someone working
            const held = activity === "away" ? [] : selection;
            const recent = editLive() ? edited : [];
            if (held.length === 0 && recent.length === 0) return undefined;
            const ids = [...new Set([...held, ...recent])];
            return {
                ids: ids.slice(0, PRESENCE_MAX_SELECTION),
                count: ids.length,
            };
        },
        lapsesAt: () =>
            editLive() && edited.length > 0
                ? editedAt + CLAIM_AFTER_EDIT_MS
                : null,
    };
}

/** A performer's section, as the show has it */
export interface SectionIndex {
    /** Section of each performer id */
    readonly sectionOf: ReadonlyMap<number, string>;
    /** How many performers each section has */
    readonly sizeOf: ReadonlyMap<string, number>;
}

export function sectionIndex(
    performers: readonly { id: number; section: string }[],
): SectionIndex {
    const sectionOf = new Map<number, string>();
    const sizeOf = new Map<string, number>();
    for (const p of performers) {
        sectionOf.set(p.id, p.section);
        sizeOf.set(p.section, (sizeOf.get(p.section) ?? 0) + 1);
    }
    return { sectionOf, sizeOf };
}

/**
 * What a claim is, in words' terms: whole sections when every claimed performer is in a section
 * claimed whole, otherwise a number of performers.
 */
export type ClaimSummary =
    | { readonly kind: "sections"; readonly sections: readonly string[] }
    | { readonly kind: "performers"; readonly count: number };

export function summarizeClaim(
    claim: Claim,
    index: SectionIndex,
): ClaimSummary {
    const performers = { kind: "performers", count: claim.count } as const;
    // Ids that didn't fit in presence: we can't tell which sections they are
    if (claim.ids.length < claim.count) return performers;
    const bySection = new Map<string, number>();
    for (const id of claim.ids) {
        const section = index.sectionOf.get(id);
        if (section === undefined) return performers;
        bySection.set(section, (bySection.get(section) ?? 0) + 1);
    }
    for (const [section, n] of bySection)
        if (index.sizeOf.get(section) !== n) return performers;
    return {
        kind: "sections",
        sections: [...bySection.keys()].sort((a, b) => a.localeCompare(b)),
    };
}

/** "Sam has Color Guard", "Sam has Brass and Color Guard", or "Sam · 4 performers" */
export function claimLabel(
    name: string,
    summary: ClaimSummary,
    t: Translate,
): string {
    if (summary.kind === "performers")
        return t("collab.claims.performers", { name, count: summary.count });
    const sections = summary.sections;
    const list =
        sections.length === 1
            ? sections[0]!
            : t("collab.claims.andList", {
                  first: sections.slice(0, -1).join(", "),
                  last: sections[sections.length - 1]!,
              });
    return t("collab.claims.sections", { name, sections: list });
}

/** One other person's claim, as the field and the prompt use it */
export interface OtherClaim {
    readonly clientId: string;
    readonly name: string;
    readonly color: string;
    readonly claim: Claim;
}

/** Others' live claims: connected people other than me, with a claim in their presence */
export function othersClaims(
    people: readonly {
        clientId: string;
        name: string;
        color: string;
        isMe: boolean;
        connected: boolean;
        role?: "watch";
        presence: PresenceStateV1 | null;
    }[],
): OtherClaim[] {
    const out: OtherClaim[] = [];
    for (const p of people) {
        // A watcher's selection is reading, not editing: it never claims
        if (p.isMe || !p.connected || p.role === "watch" || !p.presence?.claim)
            continue;
        out.push({
            clientId: p.clientId,
            name: p.name,
            color: p.color,
            claim: p.presence.claim,
        });
    }
    return out;
}

/** The claims that hold any of `ids` (claims that overflowed presence match on their sent ids) */
export function claimsTouching(
    claims: readonly OtherClaim[],
    ids: readonly number[],
): OtherClaim[] {
    if (ids.length === 0) return [];
    const wanted = new Set(ids);
    return claims.filter((c) => c.claim.ids.some((id) => wanted.has(id)));
}

/**
 * "Edit anyway" is remembered per claim: until the claimer's claim lapses, you aren't asked again
 * about it, even as they select a few more performers. A claim is identified by who holds it.
 */
export const claimKey = (c: OtherClaim): string => c.clientId;

/** Forgets acknowledgements of claims that are gone */
export function pruneAcknowledged(
    acknowledged: Set<string>,
    claims: readonly OtherClaim[],
): void {
    const live = new Set(claims.map(claimKey));
    for (const key of [...acknowledged])
        if (!live.has(key)) acknowledged.delete(key);
}
