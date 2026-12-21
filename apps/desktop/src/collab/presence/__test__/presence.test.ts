import { describe, expect, it } from "vitest";
import {
    parsePresence,
    presenceBytes,
    PRESENCE_MAX_BEAT,
    PRESENCE_MAX_BYTES,
    PRESENCE_MAX_SELECTION,
    selectionForPresence,
    type PresenceStateV1,
} from "@/collab/presence";

const valid: PresenceStateV1 = {
    v: 1,
    time: { at: 12.5, pageId: 3 },
    playing: false,
    range: { start: 8, end: 16 },
    selection: { ids: [1, 2, 3], count: 3 },
    cursor: { x: 40, y: 20 },
    view: { x: 80, y: 42, width: 160, height: 85 },
    activity: "idle",
    following: "client-b",
};

describe("parsePresence", () => {
    it("keeps a valid state as it is", () => {
        expect(parsePresence(valid)).toEqual(valid);
    });

    it("refuses anything that isn't a version 1 state with a time", () => {
        expect(parsePresence(null)).toBeNull();
        expect(parsePresence("hello")).toBeNull();
        expect(parsePresence([valid])).toBeNull();
        expect(parsePresence({ ...valid, v: 2 })).toBeNull();
        expect(parsePresence({ ...valid, time: undefined })).toBeNull();
        expect(parsePresence({ ...valid, time: { at: "12" } })).toBeNull();
        expect(parsePresence({ ...valid, time: { at: NaN } })).toBeNull();
    });

    it("clamps the playhead into the show and drops a bad page id", () => {
        expect(
            parsePresence({ ...valid, time: { at: -4, pageId: 2.5 } })!.time,
        ).toEqual({
            at: 0,
            pageId: null,
        });
        expect(
            parsePresence({ ...valid, time: { at: 1e12, pageId: -1 } })!.time,
        ).toEqual({ at: PRESENCE_MAX_BEAT, pageId: null });
    });

    it("puts a backwards range the right way round and drops an empty one", () => {
        expect(
            parsePresence({ ...valid, range: { start: 16, end: 8 } })!.range,
        ).toEqual({
            start: 8,
            end: 16,
        });
        expect(
            parsePresence({ ...valid, range: { start: 8, end: 8 } })!.range,
        ).toBeNull();
        expect(
            parsePresence({ ...valid, range: { start: 8 } })!.range,
        ).toBeNull();
    });

    it("keeps only positive whole ids, once each, at most 300, with a count at least as large", () => {
        const ids = [
            1,
            1,
            -3,
            2.5,
            "7",
            9,
            ...Array.from({ length: 400 }, (_, i) => i + 10),
        ];
        const parsed = parsePresence({
            ...valid,
            selection: { ids, count: 2 },
        })!.selection;
        expect(parsed.ids.slice(0, 3)).toEqual([1, 9, 10]);
        expect(parsed.ids).toHaveLength(PRESENCE_MAX_SELECTION);
        expect(parsed.count).toBe(PRESENCE_MAX_SELECTION);
        expect(
            parsePresence({ ...valid, selection: { ids: [4], count: 900 } })!
                .selection,
        ).toEqual({ ids: [4], count: 900 });
        expect(
            parsePresence({ ...valid, selection: "all" })!.selection,
        ).toEqual({
            ids: [],
            count: 0,
        });
    });

    it("drops a pointer or view with numbers that aren't finite, and clamps far-off ones", () => {
        expect(
            parsePresence({ ...valid, cursor: { x: Infinity, y: 0 } })!.cursor,
        ).toBeNull();
        expect(
            parsePresence({ ...valid, cursor: { x: 1e9, y: -1e9 } })!.cursor,
        ).toEqual({
            x: 100_000,
            y: -100_000,
        });
        expect(
            parsePresence({
                ...valid,
                view: { x: 0, y: 0, width: 0, height: 10 },
            })!.view,
        ).toBeUndefined();
    });

    it("falls back to active for an unknown activity and drops a bad following", () => {
        const parsed = parsePresence({
            ...valid,
            activity: "dancing",
            following: "x".repeat(500),
        })!;
        expect(parsed.activity).toBe("active");
        expect(parsed.following).toBeNull();
        expect(parsePresence({ ...valid, following: 4 })!.following).toBeNull();
    });

    it("keeps a speed only while playing, within 0.1 to 8", () => {
        expect(
            parsePresence({ ...valid, playing: true, speed: 50 })!.speed,
        ).toBe(8);
        expect(
            parsePresence({ ...valid, playing: true, speed: 0.5 })!.speed,
        ).toBe(0.5);
        expect(
            parsePresence({ ...valid, playing: true, speed: 1 })!.speed,
        ).toBeUndefined();
        expect(
            parsePresence({ ...valid, playing: false, speed: 2 })!.speed,
        ).toBeUndefined();
        expect(parsePresence({ ...valid, playing: "yes" })!.playing).toBe(
            false,
        );
    });

    it("drops fields it doesn't know", () => {
        expect(parsePresence({ ...valid, secret: "x" })).not.toHaveProperty(
            "secret",
        );
    });
});

describe("selectionForPresence", () => {
    it("sends the first 300 ids and the whole count", () => {
        const ids = Array.from({ length: 1000 }, (_, i) => i + 1);
        const selection = selectionForPresence(ids);
        expect(selection.ids).toHaveLength(PRESENCE_MAX_SELECTION);
        expect(selection.count).toBe(1000);
    });

    it("keeps a full state with the largest selection under the referee's 8 KiB", () => {
        const ids = Array.from({ length: 1000 }, (_, i) => 1_000_000 + i);
        const state: PresenceStateV1 = {
            ...valid,
            selection: selectionForPresence(ids),
        };
        expect(presenceBytes(state)).toBeLessThan(PRESENCE_MAX_BYTES);
    });
});
