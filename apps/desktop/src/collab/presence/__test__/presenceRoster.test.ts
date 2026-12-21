import { describe, expect, it } from "vitest";
import { createPresenceRoster, initialsOf } from "../presenceRoster";
import { FakeCollabEngine } from "../FakeCollabEngine";

const state = (at: number, x = 0) => ({
    v: 1,
    time: { at, pageId: null },
    playing: true,
    range: null,
    selection: { ids: [], count: 0 },
    cursor: { x, y: 0 },
    activity: "active",
    following: null,
});

describe("createPresenceRoster", () => {
    it("parses each person's state and stamps when it changed", () => {
        const engine = new FakeCollabEngine([
            {
                clientId: "me",
                name: "Me",
                color: 0,
                connected: true,
                isMe: true,
            },
        ]);
        let now = 100;
        const roster = createPresenceRoster(engine, () => now);
        engine.setMember("sam", {
            name: "Sam Rivera",
            color: 9,
            presence: state(4),
        });
        const sam = roster.people().find((p) => p.clientId === "sam")!;
        expect(sam.presence?.time.at).toBe(4);
        expect(sam.receivedAt).toBe(100);
        expect(sam.initials).toBe("SR");
        expect(sam.color).toBe("#f5b014"); // index 9 wraps to 1

        // The same state again, as a new object: not news
        now = 200;
        engine.setMember("sam", { presence: state(4) });
        expect(roster.people().find((p) => p.clientId === "sam")).toBe(sam);

        // A new state is
        engine.setMember("sam", { presence: state(5) });
        const later = roster.people().find((p) => p.clientId === "sam")!;
        expect(later.receivedAt).toBe(200);
        expect(later.presence?.time.at).toBe(5);
    });

    it("keeps a state that isn't valid as no state", () => {
        const engine = new FakeCollabEngine();
        const roster = createPresenceRoster(engine);
        engine.setMember("jo", { presence: { v: 7 } });
        expect(roster.people()[0]!.presence).toBeNull();
    });

    it("notifies only when something changed, and stops after dispose", () => {
        const engine = new FakeCollabEngine();
        const roster = createPresenceRoster(engine);
        let calls = 0;
        roster.subscribe(() => calls++);
        engine.setMember("jo", { presence: state(1) });
        engine.setMember("jo", { presence: state(1) });
        expect(calls).toBe(1);
        engine.removeMember("jo");
        expect(calls).toBe(2);
        expect(roster.people()).toHaveLength(0);
        roster.dispose();
        engine.setMember("jo", { presence: state(2) });
        expect(calls).toBe(2);
    });
});

describe("initialsOf", () => {
    it("takes the first letters of the first two words", () => {
        expect(initialsOf("Sam Rivera")).toBe("SR");
        expect(initialsOf("riley")).toBe("R");
        expect(initialsOf("  Ana Maria Lopez ")).toBe("AM");
        expect(initialsOf("")).toBe("?");
    });
});
