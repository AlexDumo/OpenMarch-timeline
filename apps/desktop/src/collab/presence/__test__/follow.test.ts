import { afterEach, describe, expect, it } from "vitest";
import {
    endsFollowing,
    FOLLOW_PLAYING_TOLERANCE,
    followedView,
    followLost,
    followStep,
    getFollowing,
    PRESENCE_UI_ATTRIBUTE,
    setFollowing,
    toggleFollowing,
} from "../follow";

afterEach(() => setFollowing(null));

const person = (clientId: string, connected = true, isMe = false) => ({
    clientId,
    connected,
    isMe,
});

describe("following starts and stops", () => {
    it("a click on an avatar follows; a click again stops", () => {
        toggleFollowing({ clientId: "sam" });
        expect(getFollowing()).toBe("sam");
        toggleFollowing({ clientId: "jo" });
        expect(getFollowing()).toBe("jo");
        toggleFollowing({ clientId: "jo" });
        expect(getFollowing()).toBeNull();
    });

    it("ends when they leave or lose their connection", () => {
        const people = [person("me", true, true), person("sam")];
        expect(followLost(null, people)).toBe(false);
        expect(followLost("sam", people)).toBe(false);
        expect(followLost("sam", [people[0]!])).toBe(true);
        expect(followLost("sam", [people[0]!, person("sam", false)])).toBe(
            true,
        );
        // Never yourself
        expect(followLost("me", people)).toBe(true);
    });
});

describe("endsFollowing", () => {
    const field = document.createElement("div");
    field.dataset.testid = "threeField";
    const inField = document.createElement("canvas");
    field.append(inField);
    const bar = document.createElement("div");
    bar.setAttribute(PRESENCE_UI_ATTRIBUTE, "");
    const stop = document.createElement("button");
    bar.append(stop);
    const sidebar = document.createElement("div");
    document.body.append(field, bar, sidebar);

    const event = (type: string, target: Element, key?: string) => ({
        type,
        target,
        key,
        isTrusted: true,
    });

    it("ends on your own press, anywhere but the presence controls", () => {
        expect(endsFollowing(event("pointerdown", inField))).toBe(true);
        expect(endsFollowing(event("pointerdown", sidebar))).toBe(true);
        expect(endsFollowing(event("pointerdown", stop))).toBe(false);
    });

    it("ends on a pan or zoom over the field, not on a scroll elsewhere", () => {
        expect(endsFollowing(event("wheel", inField))).toBe(true);
        expect(endsFollowing(event("wheel", sidebar))).toBe(false);
    });

    it("ends on Esc and on keys that do something, not on a modifier alone", () => {
        expect(endsFollowing(event("keydown", document.body, "Escape"))).toBe(
            true,
        );
        expect(endsFollowing(event("keydown", document.body, " "))).toBe(true);
        expect(
            endsFollowing(event("keydown", document.body, "ArrowRight")),
        ).toBe(true);
        expect(endsFollowing(event("keydown", document.body, "Shift"))).toBe(
            false,
        );
        expect(endsFollowing(event("keydown", document.body, "Meta"))).toBe(
            false,
        );
    });

    it("ends on Esc even with the focus on an avatar, where other keys press it", () => {
        expect(endsFollowing(event("keydown", stop, "Escape"))).toBe(true);
        expect(endsFollowing(event("keydown", stop, "Enter"))).toBe(false);
    });

    it("never ends on input the app made itself", () => {
        expect(
            endsFollowing({
                ...event("pointerdown", inField),
                isTrusted: false,
            }),
        ).toBe(false);
        expect(endsFollowing(event("pointermove", inField))).toBe(false);
    });
});

describe("followStep", () => {
    it("paused both: goes to their beat, or stays when already there", () => {
        expect(
            followStep(
                { playing: false, beat: 12 },
                { playing: false, beat: 4 },
            ),
        ).toEqual({
            kind: "seek",
            beat: 12,
        });
        expect(
            followStep(
                { playing: false, beat: 12 },
                { playing: false, beat: 12 },
            ),
        ).toEqual({
            kind: "none",
        });
    });

    it("they play: you play from their beat, and jump only when you've drifted", () => {
        expect(
            followStep(
                { playing: true, beat: 20 },
                { playing: false, beat: 4 },
            ),
        ).toEqual({
            kind: "play",
            beat: 20,
        });
        expect(
            followStep(
                { playing: true, beat: 20 },
                { playing: true, beat: 20 + FOLLOW_PLAYING_TOLERANCE / 2 },
            ),
        ).toEqual({ kind: "none" });
        expect(
            followStep(
                { playing: true, beat: 20 },
                { playing: true, beat: 23 },
            ),
        ).toEqual({
            kind: "jump",
            beat: 20,
        });
    });

    it("they stop: you stop", () => {
        expect(
            followStep(
                { playing: false, beat: 30 },
                { playing: true, beat: 29 },
            ),
        ).toEqual({
            kind: "stop",
        });
    });
});

describe("followedView", () => {
    it("fits all of what they see, centred", () => {
        expect(
            followedView({ x: 80, y: 40, width: 100, height: 50 }, 1000, 1000),
        ).toEqual({
            zoom: 10,
            middle: { x: 80, y: 40 },
        });
    });

    it("swaps across and down when your field is turned a quarter", () => {
        expect(
            followedView(
                { x: 80, y: 40, width: 100, height: 50 },
                1000,
                1000,
                true,
            )!.zoom,
        ).toBe(10);
        expect(
            followedView(
                { x: 80, y: 40, width: 100, height: 50 },
                500,
                1000,
                true,
            )!.zoom,
        ).toBe(10);
        expect(
            followedView({ x: 80, y: 40, width: 100, height: 50 }, 500, 1000)!
                .zoom,
        ).toBe(5);
    });

    it("can't fit an empty element", () => {
        expect(
            followedView({ x: 0, y: 0, width: 10, height: 10 }, 0, 100),
        ).toBeNull();
    });
});
