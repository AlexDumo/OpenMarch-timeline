import { describe, expect, it } from "vitest";
import { parsePresence } from "@/collab/presence";
import {
    CLAIM_AFTER_EDIT_MS,
    claimLabel,
    claimsTouching,
    createClaimTracker,
    othersClaims,
    sectionIndex,
    summarizeClaim,
} from "../claims";

const t = (key: string, params?: Record<string, string | number>) =>
    `${key}${params ? JSON.stringify(params) : ""}`;

describe("claim lifetime", () => {
    it("holds the selection while it is held, and nothing without one", () => {
        let now = 0;
        const tracker = createClaimTracker(() => now);
        expect(tracker.claim([], "active")).toBeUndefined();
        expect(tracker.claim([3, 4], "active")).toEqual({
            ids: [3, 4],
            count: 2,
        });
        now = 60_000;
        expect(tracker.claim([3, 4], "idle")).toEqual({
            ids: [3, 4],
            count: 2,
        });
    });

    it("lasts about ten seconds after the last edit, then lapses", () => {
        let now = 1000;
        const tracker = createClaimTracker(() => now);
        tracker.noteEdit([7, 8]);
        expect(tracker.lapsesAt()).toBe(1000 + CLAIM_AFTER_EDIT_MS);
        now += CLAIM_AFTER_EDIT_MS - 1;
        expect(tracker.claim([], "active")).toEqual({ ids: [7, 8], count: 2 });
        now += 1;
        expect(tracker.claim([], "active")).toBeUndefined();
        expect(tracker.lapsesAt()).toBeNull();
    });

    it("a new edit restarts the ten seconds", () => {
        let now = 0;
        const tracker = createClaimTracker(() => now);
        tracker.noteEdit([1]);
        now = 9000;
        tracker.noteEdit([1]);
        now = 15_000;
        expect(tracker.claim([], "active")?.ids).toEqual([1]);
        now = 19_000;
        expect(tracker.claim([], "active")).toBeUndefined();
    });

    it("joins the selection and the recent edit", () => {
        const tracker = createClaimTracker(() => 0);
        tracker.noteEdit([1, 2]);
        expect(tracker.claim([2, 3], "active")).toEqual({
            ids: [2, 3, 1],
            count: 3,
        });
    });

    it("a hidden window keeps only its recent edit", () => {
        const tracker = createClaimTracker(() => 0);
        expect(tracker.claim([5], "away")).toBeUndefined();
        tracker.noteEdit([6]);
        expect(tracker.claim([5], "away")).toEqual({ ids: [6], count: 1 });
    });
});

describe("claim labels", () => {
    const index = sectionIndex([
        { id: 1, section: "Color Guard" },
        { id: 2, section: "Color Guard" },
        { id: 3, section: "Color Guard" },
        { id: 4, section: "Brass" },
        { id: 5, section: "Brass" },
        { id: 6, section: "Battery" },
    ]);

    it("names a section claimed whole", () => {
        const summary = summarizeClaim({ ids: [3, 1, 2], count: 3 }, index);
        expect(summary).toEqual({
            kind: "sections",
            sections: ["Color Guard"],
        });
        expect(claimLabel("Sam", summary, t)).toBe(
            'collab.claims.sections{"name":"Sam","sections":"Color Guard"}',
        );
    });

    it("names several whole sections in order", () => {
        const summary = summarizeClaim(
            { ids: [1, 2, 3, 4, 5], count: 5 },
            index,
        );
        expect(summary).toEqual({
            kind: "sections",
            sections: ["Brass", "Color Guard"],
        });
        expect(claimLabel("Sam", summary, t)).toContain(
            'collab.claims.andList{\\"first\\":\\"Brass\\",\\"last\\":\\"Color Guard\\"}',
        );
    });

    it("counts performers when a section is only partly claimed", () => {
        const summary = summarizeClaim({ ids: [1, 2, 3, 4], count: 4 }, index);
        expect(summary).toEqual({ kind: "performers", count: 4 });
        expect(claimLabel("Sam", summary, t)).toBe(
            'collab.claims.performers{"name":"Sam","count":4}',
        );
    });

    it("counts performers when ids overflowed presence or are unknown", () => {
        expect(summarizeClaim({ ids: [6], count: 400 }, index)).toEqual({
            kind: "performers",
            count: 400,
        });
        expect(summarizeClaim({ ids: [99], count: 1 }, index)).toEqual({
            kind: "performers",
            count: 1,
        });
    });
});

describe("others' claims", () => {
    const person = (
        clientId: string,
        claim: unknown,
        extra: Partial<{ isMe: boolean; connected: boolean }> = {},
    ) => ({
        clientId,
        name: clientId,
        color: "#fff",
        isMe: false,
        connected: true,
        ...extra,
        presence: parsePresence({
            v: 1,
            time: { at: 0, pageId: null },
            playing: false,
            range: null,
            selection: { ids: [], count: 0 },
            cursor: null,
            activity: "active",
            following: null,
            ...(claim ? { claim } : {}),
        }),
    });

    it("parses claims from presence and skips me and the disconnected", () => {
        const claims = othersClaims([
            person("sam", { ids: [1, 2], count: 2 }),
            person("me", { ids: [3], count: 1 }, { isMe: true }),
            person("gone", { ids: [4], count: 1 }, { connected: false }),
            person("idle", null),
            person("junk", { ids: ["x", -1], count: 0 }),
            // A watcher's selection is reading, never a claim
            {
                ...person("dana", { ids: [5], count: 1 }),
                role: "watch" as const,
            },
        ]);
        expect(claims.map((c) => c.clientId)).toEqual(["sam"]);
        expect(claimsTouching(claims, [2, 9]).map((c) => c.clientId)).toEqual([
            "sam",
        ]);
        expect(claimsTouching(claims, [9])).toEqual([]);
    });
});
