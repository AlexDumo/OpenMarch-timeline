import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslate } from "@tolgee/react";
import { RobotIcon } from "@phosphor-icons/react";
import type { FieldTheme } from "@openmarch/core";
import {
    clearAgentHighlight,
    useAgentHighlightStore,
} from "@/agents/agentHighlightStore";
import { ringShapeOf, type MarkerShape } from "../markerShape";
import type { FieldItems } from "./fieldItems";
import type { FieldMarchers } from "./fieldMarchers";
import {
    fieldSvgTransform,
    fieldToElement,
    useFieldViewStore,
} from "./fieldView";
import MarkerSvg from "./MarkerSvg";
import { ringReach } from "./selectionRing";
import { marcherShapes } from "./useMarcherShapes";

/**
 * Temporary agent highlight drawn over the 2D field (`show_on_field` in `"highlight"` mode).
 * Reuses the field's own `MarkerSvg` + `ringShapeOf` rings (for performers) and prop outlines
 * (for items) in the theme's accent color so it reads distinctly from the blue selection ring
 * without ever touching `SelectedMarchersStore`. Clears on the person's next click/tap anywhere.
 */

const RING_GAP_PX = 2;
const RING_STROKE_PX = 2.5;
const HALO_STROKE_PX = 7;
const BADGE_OFFSET_PX = 14;
const BADGE_EDGE_PAD_PX = 12;

interface HighlightedPoint {
    readonly id: number;
    readonly x: number;
    readonly y: number;
    readonly shape: MarkerShape;
}

interface HighlightedOutline {
    readonly id: number;
    readonly points: readonly { readonly x: number; readonly y: number }[];
    readonly closed: boolean;
}

interface HighlightDrawData {
    readonly points: readonly HighlightedPoint[];
    readonly outlines: readonly HighlightedOutline[];
}

function collectHighlightData(
    ids: readonly number[],
    marchers: FieldMarchers,
    items: FieldItems,
    theme: FieldTheme,
): HighlightDrawData {
    const wanted = new Set(ids);
    const shapes = marcherShapes(marchers, theme);
    const points: HighlightedPoint[] = [];
    const outlines: HighlightedOutline[] = [];

    for (let i = 0; i < marchers.ids.length; i++) {
        const id = marchers.ids[i]!;
        if (!wanted.has(id) || marchers.hidden[i]) continue;
        if (marchers.isItem[i]) {
            const outline = items.outlineOf(id);
            if (outline && outline.points.length > 0) {
                outlines.push({
                    id,
                    points: outline.points,
                    closed: outline.closed,
                });
            }
            continue;
        }
        points.push({
            id,
            x: marchers.positions[i * 2]!,
            y: marchers.positions[i * 2 + 1]!,
            shape: ringShapeOf(shapes.get(id)),
        });
    }

    return { points, outlines };
}

function useFieldVersions(marchers: FieldMarchers, items: FieldItems): string {
    const subscribe = useCallback(
        (listener: () => void) => {
            const offMarchers = marchers.subscribe(listener);
            const offItems = items.subscribe(listener);
            return () => {
                offMarchers();
                offItems();
            };
        },
        [marchers, items],
    );
    return useSyncExternalStore(
        subscribe,
        () =>
            `${marchers.version}:${marchers.appearanceVersion}:${items.version}`,
    );
}

/** SVG rings and prop outlines rendered inside `<svg data-testid="fieldOverlay">`. */
export function AgentHighlightRings({
    marchers,
    items,
    theme,
}: {
    marchers: FieldMarchers;
    items: FieldItems;
    theme: FieldTheme;
}) {
    const highlight = useAgentHighlightStore((s) => s.highlight);
    const versions = useFieldVersions(marchers, items);
    const view = useFieldViewStore();

    const data = useMemo(() => {
        if (!highlight) return null;
        return collectHighlightData(
            highlight.marcherIds,
            marchers,
            items,
            theme,
        );
        // `versions` tracks live mutations of `marchers` and `items`.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [highlight, marchers, items, theme, versions]);

    if (!highlight || !data) return null;
    if (data.points.length === 0 && data.outlines.length === 0) return null;

    const ringRadius = ringReach(view.zoom) + RING_GAP_PX / view.zoom;
    const stroke = "var(--color-accent)";

    return (
        <g
            key={highlight.token}
            transform={fieldSvgTransform(view)}
            data-testid="agentFieldHighlightRings"
            pointerEvents="none"
        >
            {data.points.map((pt) => (
                <g key={pt.id} data-testid="agentFieldHighlightRing">
                    <MarkerSvg
                        shape={pt.shape}
                        x={pt.x}
                        y={pt.y}
                        r={ringRadius}
                        fill="none"
                        stroke={stroke}
                        strokeOpacity={0.22}
                        strokeWidth={HALO_STROKE_PX}
                        vectorEffect="non-scaling-stroke"
                    />
                    <MarkerSvg
                        shape={pt.shape}
                        x={pt.x}
                        y={pt.y}
                        r={ringRadius}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={RING_STROKE_PX}
                        vectorEffect="non-scaling-stroke"
                    />
                </g>
            ))}
            {data.outlines.map((outline) => {
                const pts = outline.points
                    .map((p) => `${p.x},${p.y}`)
                    .join(" ");
                const ShapeTag = outline.closed ? "polygon" : "polyline";
                return (
                    <g key={outline.id} data-testid="agentFieldHighlightRing">
                        <ShapeTag
                            points={pts}
                            fill="none"
                            stroke={stroke}
                            strokeOpacity={0.22}
                            strokeWidth={HALO_STROKE_PX}
                            vectorEffect="non-scaling-stroke"
                        />
                        <ShapeTag
                            points={pts}
                            fill="none"
                            stroke={stroke}
                            strokeWidth={RING_STROKE_PX}
                            vectorEffect="non-scaling-stroke"
                        />
                    </g>
                );
            })}
        </g>
    );
}

/**
 * Compact badge naming the agent that pointed at performers on the field, plus the capture
 * click/tap listener that clears the highlight on the person's next pointer press.
 */
export function AgentHighlightBadge({
    marchers,
    items,
    theme,
}: {
    marchers: FieldMarchers;
    items: FieldItems;
    theme: FieldTheme;
}) {
    const { t } = useTranslate();
    const highlight = useAgentHighlightStore((s) => s.highlight);
    const versions = useFieldVersions(marchers, items);
    const view = useFieldViewStore();

    useEffect(() => {
        if (!highlight) return;
        const onPointerDown = () => clearAgentHighlight();
        window.addEventListener("pointerdown", onPointerDown, {
            capture: true,
        });
        return () =>
            window.removeEventListener("pointerdown", onPointerDown, {
                capture: true,
            });
    }, [highlight]);

    const anchor = useMemo(() => {
        if (!highlight) return null;
        const data = collectHighlightData(
            highlight.marcherIds,
            marchers,
            items,
            theme,
        );
        const screenPoints: { x: number; y: number }[] = [];
        for (const pt of data.points) {
            screenPoints.push(fieldToElement(view, pt.x, pt.y));
        }
        for (const outline of data.outlines) {
            for (const pt of outline.points) {
                screenPoints.push(fieldToElement(view, pt.x, pt.y));
            }
        }
        if (screenPoints.length === 0) return null;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        for (const p of screenPoints) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
        }
        const cx = (minX + maxX) / 2;
        const clampedX =
            view.width > 0
                ? Math.min(
                      Math.max(cx, BADGE_EDGE_PAD_PX),
                      Math.max(
                          BADGE_EDGE_PAD_PX,
                          view.width - BADGE_EDGE_PAD_PX,
                      ),
                  )
                : cx;
        const top = Math.max(BADGE_EDGE_PAD_PX, minY - BADGE_OFFSET_PX);
        return { x: clampedX, y: top };
        // `versions` tracks live mutations of `marchers` and `items`.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [highlight, marchers, items, theme, view, versions]);

    if (!highlight || !anchor) return null;

    return (
        <div
            key={highlight.token}
            data-testid="agentFieldHighlightBadge"
            className="bg-modal border-stroke shadow-modal text-sub text-text animate-scale-in backdrop-blur-32 pointer-events-none absolute z-20 flex -translate-x-1/2 -translate-y-full items-center gap-6 rounded-full border px-8 py-4 whitespace-nowrap"
            style={{ left: anchor.x, top: anchor.y }}
        >
            <RobotIcon
                size={14}
                weight="fill"
                className="text-accent shrink-0"
                aria-hidden
            />
            <span>
                {t("agents.field.pointedAt", { agent: highlight.agent })}
            </span>
        </div>
    );
}
