import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TolgeeProvider } from "@tolgee/react";
import { DEFAULT_FIELD_THEME } from "@openmarch/core";
import tolgee from "@/global/singletons/Tolgee";
import {
    clearAgentHighlight,
    setAgentHighlight,
    useAgentHighlightStore,
} from "@/agents/agentHighlightStore";
import {
    getSelectedMarchers,
    setSelectedMarchers,
} from "@/stores/SelectedMarchersStore";
import {
    AgentHighlightBadge,
    AgentHighlightRings,
} from "../AgentHighlightOverlay";
import { FieldItems } from "../fieldItems";
import { FieldMarchers } from "../fieldMarchers";
import { useFieldViewStore } from "../fieldView";

/**
 * Tests the short agent field highlight (`show_on_field` default `"highlight"` mode):
 * draws rings and the "Pointed at by <agent>" badge without touching selection, and clears on
 * the person's next pointer press.
 */

const theme = DEFAULT_FIELD_THEME;

function makeFieldData() {
    const marchers = new FieldMarchers({
        marcherIds: () => [1, 2],
        positionsAt: (_beat, out) => {
            out[0] = 100;
            out[1] = 120;
            out[2] = 200;
            out[3] = 140;
            return true;
        },
    });
    marchers.fill(0);
    const items = new FieldItems(marchers);
    return { marchers, items };
}

beforeAll(async () => {
    await tolgee.run();
});

beforeEach(() => {
    clearAgentHighlight();
    setSelectedMarchers([]);
    useFieldViewStore.setState({
        zoom: 1,
        panX: 0,
        panY: 0,
        width: 800,
        height: 600,
        turn: 0,
        angle: 0,
    });
});

afterEach(() => {
    cleanup();
    clearAgentHighlight();
});

describe("AgentHighlightOverlay", () => {
    it("draws rings and a badge for highlighted performers and clears on the next click without touching selection", () => {
        const { marchers, items } = makeFieldData();
        const existing = {
            id: 1,
            name: "Alice",
            section: "Trumpet",
            drill_prefix: "T",
            drill_order: 1,
            drill_number: "T1",
            notes: null,
            year: null,
            type: "marcher" as const,
        };
        setSelectedMarchers([existing]);

        render(
            <TolgeeProvider tolgee={tolgee} fallback="">
                <svg>
                    <AgentHighlightRings
                        marchers={marchers}
                        items={items}
                        theme={theme}
                    />
                </svg>
                <AgentHighlightBadge
                    marchers={marchers}
                    items={items}
                    theme={theme}
                />
            </TolgeeProvider>,
        );

        // Nothing drawn initially
        expect(screen.queryByTestId("agentFieldHighlightRings")).toBeNull();
        expect(screen.queryByTestId("agentFieldHighlightBadge")).toBeNull();

        // Agent points at marcher 2
        act(() => {
            setAgentHighlight([2], "Claude Desktop");
        });

        expect(screen.getAllByTestId("agentFieldHighlightRing")).toHaveLength(
            1,
        );
        const badge = screen.getByTestId("agentFieldHighlightBadge");
        expect(badge.textContent).toContain("Pointed at by Claude Desktop");
        // Selection is untouched
        expect(getSelectedMarchers().map((m) => m.id)).toEqual([1]);

        // Person's next click anywhere clears the highlight
        fireEvent.pointerDown(window);
        expect(useAgentHighlightStore.getState().highlight).toBeNull();
        expect(screen.queryByTestId("agentFieldHighlightRings")).toBeNull();
        expect(screen.queryByTestId("agentFieldHighlightBadge")).toBeNull();
        // Selection still untouched
        expect(getSelectedMarchers().map((m) => m.id)).toEqual([1]);
    });
});
