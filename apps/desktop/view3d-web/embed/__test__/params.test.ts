import { describe, expect, it, vi } from "vitest";
import {
    EmbedError,
    fileNameOf,
    isRedrawRequest,
    parseEmbedParams,
    postToParent,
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
        });
    });

    it("defaults autoplay off and the camera to the venue's own", () => {
        expect(parseEmbedParams(`?src=${encodeURIComponent(SHOW)}`)).toEqual({
            src: SHOW,
            autoplay: false,
            camera: null,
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
