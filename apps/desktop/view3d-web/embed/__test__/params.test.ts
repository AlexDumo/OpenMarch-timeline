import { describe, expect, it, vi } from "vitest";
import {
    captureSize,
    EmbedError,
    fileNameOf,
    isRedrawRequest,
    parseEmbedParams,
    parseParentRequest,
    postToParent,
    replyTo,
    showNameOf,
} from "../params";

const SHOW = "https://community.openmarch.com/shows/abc123/file.dots";

describe("parseEmbedParams", () => {
    it("reads an encoded src and the reserved options", () => {
        const params = parseEmbedParams(
            `?src=${encodeURIComponent(SHOW)}&autoplay=1&camera=pressBox`,
        );
        expect(params).toEqual({
            src: SHOW,
            autoplay: true,
            camera: "pressBox",
            thumbnail: false,
        });
    });

    it("takes the show from the parent with src=parent", () => {
        expect(parseEmbedParams("?src=parent&thumbnail=1")).toEqual({
            src: "parent",
            autoplay: false,
            camera: null,
            thumbnail: true,
        });
    });

    it("defaults autoplay off and the camera to the venue's own", () => {
        expect(parseEmbedParams(`?src=${encodeURIComponent(SHOW)}`)).toEqual({
            src: SHOW,
            autoplay: false,
            camera: null,
            thumbnail: false,
        });
        expect(
            parseEmbedParams(
                `?src=${encodeURIComponent(SHOW)}&autoplay=0&camera=`,
            ),
        ).toMatchObject({ autoplay: false, camera: null });
    });

    it.each([
        ["", "no src parameter"],
        ["?src=", "no src parameter"],
        ["?src=not%20a%20url", "isn't a valid web address"],
        ["?src=Parent", "isn't a valid web address"],
        ["?src=/shows/abc/file.dots", "isn't a valid web address"],
        [
            // eslint-disable-next-line no-script-url -- the link it refuses
            `?src=${encodeURIComponent("javascript:alert(1)")}`,
            "isn't a valid web address",
        ],
        [
            `?src=${encodeURIComponent("file:///etc/passwd")}`,
            "isn't a valid web address",
        ],
    ])("refuses %j", (search, message) => {
        expect(() => parseEmbedParams(search)).toThrow(EmbedError);
        expect(() => parseEmbedParams(search)).toThrow(message);
    });
});

describe("fileNameOf", () => {
    it("names the show after its file", () => {
        expect(fileNameOf("https://x.test/files/My%20Show.dots")).toBe(
            "My Show",
        );
    });

    it("gives no name for om-online's file route", () => {
        expect(fileNameOf(SHOW)).toBe("");
    });
});

describe("showNameOf", () => {
    it("drops .dots, and om-online's file name", () => {
        expect(showNameOf("Finale 2026.DOTS")).toBe("Finale 2026");
        expect(showNameOf("file.dots")).toBe("");
        expect(showNameOf("")).toBe("");
    });
});

describe("postToParent", () => {
    it("posts to the framing page with any origin", () => {
        const parent = { postMessage: vi.fn() } as unknown as Window;
        postToParent({ type: "om-viewer:ready" }, parent);
        expect(parent.postMessage).toHaveBeenCalledWith(
            { type: "om-viewer:ready" },
            "*",
        );
    });

    it("does nothing when the page isn't framed", () => {
        const spy = vi.spyOn(window, "postMessage");
        postToParent({ type: "om-viewer:error", message: "x" }, window);
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
});

describe("isRedrawRequest", () => {
    const parent = {} as Window;

    it("accepts the parent's redraw message", () => {
        expect(
            isRedrawRequest(
                { data: { type: "om-viewer:redraw" }, source: parent },
                parent,
            ),
        ).toBe(true);
    });

    it("ignores other senders, other messages and an unframed page", () => {
        const other = {} as Window;
        const redraw = { type: "om-viewer:redraw" };
        expect(isRedrawRequest({ data: redraw, source: other }, parent)).toBe(
            false,
        );
        expect(
            isRedrawRequest({ data: { type: "x" }, source: parent }, parent),
        ).toBe(false);
        expect(isRedrawRequest({ data: null, source: parent }, parent)).toBe(
            false,
        );
        expect(isRedrawRequest({ data: redraw, source: null }, null)).toBe(
            false,
        );
    });
});

describe("parseParentRequest", () => {
    const parent = {} as Window;
    const from = (data: unknown, source: unknown = parent) =>
        parseParentRequest({ data, source: source as Window }, parent);

    it("reads the file the parent sends, keeping its bytes", () => {
        const buffer = new Uint8Array([1, 2, 3]).buffer;
        const request = from({
            type: "om-viewer:load",
            bytes: buffer,
            fileName: "Opener.dots",
        });
        expect(request).toMatchObject({
            type: "om-viewer:load",
            fileName: "Opener",
        });
        expect(
            request?.type === "om-viewer:load" && [...request.bytes],
        ).toEqual([1, 2, 3]);
        // A view of the bytes works too, and the name is optional
        expect(
            from({
                type: "om-viewer:load",
                bytes: new Uint8Array([0, 9, 8]).subarray(1),
            }),
        ).toEqual({
            type: "om-viewer:load",
            bytes: new Uint8Array([9, 8]),
            fileName: "",
        });
    });

    it("refuses a file without bytes", () => {
        expect(from({ type: "om-viewer:load" })).toBeNull();
        expect(from({ type: "om-viewer:load", bytes: "abc" })).toBeNull();
        expect(from({ type: "om-viewer:load", bytes: [1, 2] })).toBeNull();
    });

    it("reads a set by index or at random", () => {
        expect(from({ type: "om-viewer:show-set", set: "random" })).toEqual({
            type: "om-viewer:show-set",
            set: "random",
        });
        expect(from({ type: "om-viewer:show-set", set: 3 })).toEqual({
            type: "om-viewer:show-set",
            set: 3,
        });
        for (const set of [-1, 1.5, NaN, "2", "2A", null, undefined])
            expect(from({ type: "om-viewer:show-set", set })).toBeNull();
    });

    it("reads a capture's id and size", () => {
        expect(
            from({
                type: "om-viewer:capture",
                id: "a1",
                width: 1200,
                height: 630,
            }),
        ).toEqual({
            type: "om-viewer:capture",
            id: "a1",
            size: { width: 1200, height: 630 },
        });
        // A bad size is still a request, to answer with an error
        expect(
            from({ type: "om-viewer:capture", id: "a2", width: 0, height: 9 }),
        ).toEqual({ type: "om-viewer:capture", id: "a2", size: null });
        // No id: nothing to answer
        expect(
            from({ type: "om-viewer:capture", width: 100, height: 100 }),
        ).toBeNull();
    });

    it("takes requests only from the parent", () => {
        const load = { type: "om-viewer:load", bytes: new ArrayBuffer(4) };
        const capture = {
            type: "om-viewer:capture",
            id: "a",
            width: 10,
            height: 10,
        };
        const set = { type: "om-viewer:show-set", set: "random" };
        for (const data of [load, capture, set]) {
            expect(from(data, {})).toBeNull();
            expect(from(data, null)).toBeNull();
            expect(
                parseParentRequest({ data, source: window }, window),
            ).toBeNull();
        }
    });

    it("ignores other messages", () => {
        expect(from({ type: "om-viewer:ready" })).toBeNull();
        expect(from("om-viewer:capture")).toBeNull();
        expect(from(null)).toBeNull();
    });
});

describe("captureSize", () => {
    it("rounds to whole pixels", () => {
        expect(captureSize(1200, 630)).toEqual({ width: 1200, height: 630 });
        expect(captureSize(99.6, 0.2)).toEqual({ width: 100, height: 1 });
    });

    it("fits a bigger picture in 1920 by 1080, keeping its shape", () => {
        expect(captureSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
        expect(captureSize(2400, 1260)).toEqual({ width: 1920, height: 1008 });
        expect(captureSize(1000, 2000)).toEqual({ width: 540, height: 1080 });
    });

    it("is null for no size", () => {
        for (const [w, h] of [
            [0, 10],
            [10, -1],
            [Infinity, 10],
            [NaN, 10],
            ["1200", 630],
            [undefined, undefined],
        ])
            expect(captureSize(w, h)).toBeNull();
    });
});

describe("replyTo", () => {
    it("answers the origin that asked, transferring what it is given", () => {
        const source = { postMessage: vi.fn() };
        const png = new ArrayBuffer(8);
        replyTo(
            {
                source: source as unknown as Window,
                origin: "https://community.test",
            },
            { type: "om-viewer:capture-result", id: "a", png },
            [png],
        );
        expect(source.postMessage).toHaveBeenCalledWith(
            { type: "om-viewer:capture-result", id: "a", png },
            { targetOrigin: "https://community.test", transfer: [png] },
        );
    });

    it("answers a parent without an origin of its own with *", () => {
        const source = { postMessage: vi.fn() };
        replyTo(
            { source: source as unknown as Window, origin: "null" },
            { type: "om-viewer:set-shown", index: 1, name: "2A" },
        );
        expect(source.postMessage).toHaveBeenCalledWith(
            { type: "om-viewer:set-shown", index: 1, name: "2A" },
            { targetOrigin: "*", transfer: [] },
        );
    });
});
