import { afterEach, describe, expect, it, vi } from "vitest";
import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import FieldPropertiesTemplates from "@/global/classes/FieldProperties.templates";
import { usePlacedBoxStore } from "@/shapes/placed/placedBoxStore";
import type { PlacedRecipe } from "@/shapes/placed/placedBox";
import { outlineCircle } from "@/shapes/circle/circleGeometry";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { PathEditor } from "../PathEditor";
import { clearPath, setOwnLines, showPath } from "../pathPenStore";
import type { PathTarget } from "../pathTarget";

/**
 * The link's label on the path bar (bean council D6, P6; #1208): a walk round a shape says which
 * shape it follows and where it starts, with Unlink from shape in its menu; several walkers of one
 * walk share it.
 */

/** Pages 13, 14 and 15 of eight counts each after the first page: page 14's flag is at count 16 */
const pages = [
    { id: 1, name: "1", beats: [] },
    ...[13, 14, 15].map((page, i) => ({
        id: i + 2,
        name: String(page),
        beats: Array.from({ length: 8 }, (_, b) => ({ index: i * 8 + b })),
    })),
];
vi.mock("@/hooks/useTimingObjects", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@/hooks/useTimingObjects")>();
    return {
        ...actual,
        useTimingObjects: () => ({ ...actual.useTimingObjects(), pages }),
    };
});

const fieldProperties =
    FieldPropertiesTemplates.COLLEGE_FOOTBALL_FIELD_NO_END_ZONES;

const walker = (marcherId: number, routeId: number): PathTarget => ({
    timelineId: 1,
    transitionId: 7,
    marcherId,
    start: 16,
    end: 24,
    from: { x: 0, y: 0 },
    to: { x: 80, y: 0 },
    routeId,
    points: [],
    ends: null,
    group: null,
    walk: { shapeKey: 7, start: 16 },
});

const show = () =>
    render(
        <QueryClientProvider client={new QueryClient()}>
            <PathEditor fieldProperties={fieldProperties} />
        </QueryClientProvider>,
    );

afterEach(() => {
    act(() => {
        clearPath();
        setOwnLines([]);
        usePlacedBoxStore.setState({ recipes: [] });
        useEditorModeStore.setState({ mode: null });
    });
    cleanup();
});

describe("the walk's label on the path bar", () => {
    it.each([
        ["basic", "Follows Circle (page 14)"],
        ["expert", "Follows Circle (count 16)"],
    ] as const)(
        "names the shape it follows and where it starts (%s), with Unlink from shape in its menu",
        async (mode, text) => {
            act(() => {
                useEditorModeStore.setState({ mode });
                usePlacedBoxStore.setState({
                    recipes: [
                        {
                            id: 70,
                            shapeKey: 7,
                            beat: 8,
                            kind: "circle",
                            kindVersion: 2,
                            params: outlineCircle({ x: 0, y: 0 }, 24, 0),
                            members: [],
                        } as unknown as PlacedRecipe,
                    ],
                });
                showPath(walker(3, 5), "T4");
            });
            show();
            const label = screen.getByTestId("path-walk-follows");
            expect(label.textContent).toBe(text);
            if (mode === "expert") return;
            fireEvent.keyDown(label, { key: "ArrowDown" });
            const unlink = await screen.findByTestId("path-walk-unlink");
            expect(unlink.textContent).toBe("Unlink from shape");
        },
    );

    it("isn't there for a path that isn't a walk", () => {
        const { walk: _, ...plain } = walker(3, 5);
        act(() => showPath(plain, "T4"));
        show();
        expect(screen.getByTestId("path-editor")).toBeTruthy();
        expect(screen.queryByTestId("path-walk-follows")).toBeNull();
    });

    it("several walkers of one walk share it; walkers of different walks don't", () => {
        act(() =>
            setOwnLines([
                { target: walker(3, 5), drill: "T4" },
                { target: walker(4, 6), drill: "T5" },
            ]),
        );
        show();
        expect(screen.getAllByTestId("path-walk-follows")).toHaveLength(1);
        act(() =>
            setOwnLines([
                { target: walker(3, 5), drill: "T4" },
                {
                    target: {
                        ...walker(4, 6),
                        walk: { shapeKey: 8, start: 16 },
                    },
                    drill: "T5",
                },
            ]),
        );
        expect(screen.queryByTestId("path-walk-follows")).toBeNull();
    });
});
