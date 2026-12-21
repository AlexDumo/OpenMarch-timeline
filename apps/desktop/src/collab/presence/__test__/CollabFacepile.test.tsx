import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TolgeeProvider } from "@tolgee/react";
import tolgee from "@/global/singletons/Tolgee";
import type { PresenceStateV1 } from "@/collab/presence";
import { CollabFacepile, FacepileView } from "../CollabFacepile";
import { presenceColor } from "../presenceColors";
import { initialsOf, type PresencePerson } from "../presenceRoster";

const names = ["Sam Rivera", "Jo Park", "Alex Kim", "Riley", "Morgan Lee"];

const state = (change: Partial<PresenceStateV1> = {}): PresenceStateV1 => ({
    v: 1,
    time: { at: 24, pageId: 3 },
    playing: false,
    range: null,
    selection: { ids: [], count: 0 },
    cursor: null,
    activity: "active",
    following: null,
    ...change,
});

const people = (count: number): PresencePerson[] =>
    names.slice(0, count).map((name, i) => ({
        clientId: `c${i}`,
        name,
        initials: initialsOf(name),
        colorIndex: i,
        color: presenceColor(i),
        connected: true,
        isMe: false,
        presence: state(),
        receivedAt: 0,
    }));

const renderPile = (
    list: PresencePerson[],
    onToggleFollow = vi.fn(),
    following: string | null = null,
) =>
    render(
        <TolgeeProvider tolgee={tolgee} fallback="">
            <FacepileView
                people={list}
                following={following}
                pageName={(id) => (id === 3 ? "12" : null)}
                onToggleFollow={onToggleFollow}
            />
        </TolgeeProvider>,
    );

describe("FacepileView", () => {
    it("shows watchers after the editors, apart, each with an eye", async () => {
        const [sam, jo, alex] = people(3);
        renderPile([
            { ...sam!, role: "watch" },
            jo!,
            { ...alex!, role: "watch" },
        ]);
        const avatars = await screen.findAllByTestId("collab-avatar");
        expect(avatars.map((a) => a.dataset.clientId)).toEqual([
            "c1",
            "c0",
            "c2",
        ]);
        const watchers = screen.getByTestId("collab-facepile-watchers");
        expect(
            watchers.querySelectorAll("[data-testid=collab-avatar]"),
        ).toHaveLength(2);
        expect(screen.getAllByTestId("collab-avatar-watching")).toHaveLength(2);
    });

    it.each([1, 2, 3])("shows %i people as %i avatars and no +N", async (n) => {
        renderPile(people(n));
        expect(await screen.findAllByTestId("collab-avatar")).toHaveLength(n);
        expect(screen.queryByTestId("collab-facepile-more")).toBeNull();
    });

    it.each([
        [4, 1],
        [5, 2],
    ])("shows %i people as three avatars and +%i", async (n, more) => {
        renderPile(people(n));
        expect(await screen.findAllByTestId("collab-avatar")).toHaveLength(3);
        expect(screen.getByTestId("collab-facepile-more")).toHaveTextContent(
            `+${more}`,
        );
    });

    it("shows initials and nothing at all when nobody else is here", async () => {
        const { container } = renderPile([]);
        expect(
            container.querySelector("[data-testid=collab-facepile]"),
        ).toBeNull();
        renderPile(people(2));
        expect(await screen.findByText("SR")).toBeInTheDocument();
        expect(screen.getByText("JP")).toBeInTheDocument();
    });

    it("follows on a click, and says whom", async () => {
        const onToggleFollow = vi.fn();
        renderPile(people(2), onToggleFollow);
        const sam = (await screen.findAllByTestId("collab-avatar"))[0]!;
        expect(sam).toHaveAccessibleName("Follow Sam Rivera");
        fireEvent.click(sam);
        expect(onToggleFollow).toHaveBeenCalledWith(
            expect.objectContaining({ clientId: "c0" }),
        );
    });

    it("marks the person followed and offers to stop", async () => {
        renderPile(people(2), vi.fn(), "c1");
        const jo = (await screen.findAllByTestId("collab-avatar"))[1]!;
        expect(jo).toHaveAttribute("aria-pressed", "true");
        expect(jo).toHaveAccessibleName("Stop following Jo Park");
    });

    it("can't follow someone whose connection dropped, and lists them last", async () => {
        const list = people(3);
        list[0] = { ...list[0]!, connected: false };
        const onToggleFollow = vi.fn();
        renderPile(list, onToggleFollow);
        const avatars = await screen.findAllByTestId("collab-avatar");
        expect(avatars[2]).toHaveAttribute("data-client-id", "c0");
        expect(avatars[2]).toHaveAttribute("aria-disabled", "true");
        fireEvent.click(avatars[2]!);
        expect(onToggleFollow).not.toHaveBeenCalled();
    });

    it("badges someone who is playing", async () => {
        const list = people(2);
        list[1] = { ...list[1]!, presence: state({ playing: true }) };
        renderPile(list);
        expect(
            await screen.findAllByTestId("collab-avatar-playing"),
        ).toHaveLength(1);
    });
});

describe("CollabFacepile", () => {
    it("renders nothing without a session", () => {
        const { container } = render(
            <TolgeeProvider tolgee={tolgee} fallback="">
                <CollabFacepile />
            </TolgeeProvider>,
        );
        expect(container).toBeEmptyDOMElement();
    });
});
