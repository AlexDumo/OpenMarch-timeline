import { useEffect, useMemo } from "react";
import { rgbaToString, type FieldTheme } from "@openmarch/core";
import { useSelectedMarchers } from "@/context/SelectedMarchersContext";
import tolgee from "@/global/singletons/Tolgee";
import { fieldToElement, useFieldViewStore } from "@/field/three/fieldView";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import {
    resolverSpans,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { editingPositionAt } from "@/timeline/timelineIsolationPlan";
import { beatWhere } from "@/timeline/timelineRangeWords";
import { translateTimelineText } from "@/timeline/translateTimelineText";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { DOT_RADIUS } from "@/field/editor/hitTest";
import { frameCorners } from "../frame/frame";
import { shapeOutline } from "../frame/gestures";
import { lineSegments, type LineParams } from "../line/lineGeometry";
import { lineTool } from "../line/lineTool";
import { useShapeToolStore } from "../tool/shapeToolStore";
import type { XY } from "../types";
import { useBoxSelectionStore } from "./boxSelectionStore";
import type { PlacedBox } from "./placedBox";
import { nameOf } from "./memberName";
import { openSpotLabel, openSpotStatus } from "./openSpotStatus";
import { sameCount } from "./recipeCount";
import { placedNumbers } from "./placedBoxText";
import {
    followPlacedBoxChanges,
    invalidatePlacedBoxes,
    placedBoxesAt,
    usePlacedBoxStore,
    usePlacedBoxBeat,
} from "./placedBoxStore";
import { closedOf } from "../distribute/modes";
import { spotlightOpacity } from "@/field/fieldSpotlight";
import { useFieldSpotlight } from "@/field/useFieldSpotlight";
import { turningShapeAt, type TurningShape } from "./turnSight";

/** One placed shape as the field outlines it, in field units */
export interface PlacedBoxDrawing {
    readonly id: number;
    /** The rectangle around its outline, half a step out so it doesn't cut the dots */
    readonly rect: {
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
    };
    /**
     * Its outline as drawn, turned with it: a box's back-left corner first, half a step out. A
     * line's runs along its path through its marchers, as the selected one's does.
     */
    readonly corners: readonly { readonly x: number; readonly y: number }[];
    /** Whether the outline is open, drawn without joining its last point to its first (a line) */
    readonly open: boolean;
    /** Its other rows (spec #1190), each drawn as its own line is */
    readonly rows: readonly (readonly XY[])[];
    readonly label: string;
    /** Whether its outline and label are drawn here: not for the selected one, which draws its own */
    readonly outlined: boolean;
    /** Its open spots (ADR 0006 §9.1), each a ring, with its status where it's shown */
    readonly openSpots: readonly DrawnOpenSpot[];
}

/** An open spot as the field draws it, in field units */
export interface DrawnOpenSpot {
    readonly marcherId: number;
    readonly x: number;
    readonly y: number;
    /** Its marcher joined another shape */
    readonly taken: boolean;
    /** Its status kind (`openSpotStatus`), when worked out */
    readonly status: string | null;
    /** The words beside it: at the shape's own count, and at a carried count while it's selected */
    readonly label: string | null;
}

/** The label's size, and how far it stands above the box's back edge (over the back rank's own labels), in CSS px */
const LABEL_PX = 11;
const LABEL_GAP_PX = 30;
/** An open spot's ring at its smallest, and the gap before its words, in CSS px */
const OPEN_RING_MIN_PX = 4;
const OPEN_LABEL_GAP_PX = 4;

/**
 * "Box 5 × 4 · 2 steps" (or "· 2 × 1½ steps" when the intervals differ), "Circle · 2 steps": the
 * kind and the numbers it declares, as the field shows them
 */
export function boxLabel(box: PlacedBox, stepPx: number): string {
    const { counts, intervals, intervalCount } = placedNumbers(box, stepPx);
    // The Curve tool saves a Line recipe, so read the name from the saved geometry.
    const shape =
        box.kind === lineTool &&
        lineSegments(box.params as LineParams).some(
            ({ type }) => type !== "line",
        )
            ? tolgee.t("shapes.kinds.curve.label", "Curve")
            : box.kind.shape.label;
    const name = counts
        ? tolgee.t("shapes.placed.name", "{shape} {size}", {
              shape,
              size: counts,
          })
        : shape;
    return intervals === null
        ? name
        : tolgee.t(
              "shapes.placed.label",
              "{name} · {count, plural, one {{interval} step} other {{interval} steps}}",
              { name, interval: intervals, count: intervalCount },
          );
}

/**
 * How the field outlines `box` when it isn't the one being edited. A line, curve or arc (a kind
 * with an open outline, closed or not) is drawn as the selected one is (`LiveBoxMode`): along its
 * path through its marchers, with its other rows, never as the box around its chord. Other kinds
 * are outlined half a step out (`pad`).
 */
export function placedOutline(
    box: Pick<PlacedBox, "kind" | "params" | "spots">,
    pad: number,
    stepPx: number,
): Pick<PlacedBoxDrawing, "corners" | "open" | "rows"> {
    const { kind, params, spots } = box;
    if (kind.outlineOpen === undefined)
        return { corners: outlineOut(box, pad), open: false, rows: [] };
    return {
        corners: shapeOutline(kind, params, spots),
        open: kind.outlineOpen(params, spots),
        rows: kind.rowOutlines?.(params, spots, stepPx) ?? [],
    };
}

/**
 * The shape's outline `pad` further out. A shape with corners (or none of its own) grows its
 * frame, so every edge moves out the same; a round one grows from its center.
 */
function outlineOut(
    box: Pick<PlacedBox, "kind" | "params" | "spots">,
    pad: number,
): XY[] {
    const { kind, params, spots } = box;
    const frame = kind.frameOf(params, spots);
    const round =
        kind.outline !== undefined &&
        closedOf(kind, params, spots)?.region(params, spots).corners.length ===
            0;
    if (!round)
        return frameCorners({
            ...frame,
            halfWidth: frame.halfWidth + pad,
            halfDepth: frame.halfDepth + pad,
        });
    const c = frame.center;
    return shapeOutline(kind, params, spots).map((p) => {
        const d = Math.hypot(p.x - c.x, p.y - c.y);
        const k = d > 0 ? (d + pad) / d : 1;
        return { x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k };
    });
}

/** The field-aligned rectangle around the shape's outline and rows, however it's turned */
function boundsOf(box: PlacedBox, rows: readonly (readonly XY[])[]) {
    const outline = [
        ...shapeOutline(box.kind, box.params, box.spots),
        ...rows.flat(),
    ];
    const xs = outline.map((p) => p.x);
    const ys = outline.map((p) => p.y);
    return {
        left: Math.min(...xs),
        right: Math.max(...xs),
        top: Math.min(...ys),
        bottom: Math.max(...ys),
    };
}

/**
 * The selected shape part way through a move that turns it (#355, bean council P9): its outline
 * as it stands at the playhead, drawn as the selected shape's is but with no handles, in field units
 */
export interface InBetweenDrawing {
    /** The shape's key: the id of its first mark */
    readonly shapeKey: number;
    /** `turn`: turning between two marks; `walk`: walked round, standing still (#1208) */
    readonly role: "turn" | "walk";
    /** The marks it turns between, by recipe id; a walk's mark in force, and no `to` */
    readonly from: number;
    readonly to: number | null;
    /** How far through its riders' walk, or the walk round it, the playhead is, 0 to 1 */
    readonly p: number;
    readonly corners: readonly XY[];
    readonly open: boolean;
    readonly rows: readonly (readonly XY[])[];
}

/** `turning`'s outline where it stands, half a step out as a placed shape's is */
export function inBetweenDrawing(
    turning: TurningShape,
    stepPx: number,
): InBetweenDrawing {
    const { between } = turning;
    const outline = placedOutline(between, stepPx / 2, stepPx);
    return {
        role: turning.role,
        shapeKey: turning.shapeKey,
        from: turning.from.id,
        to: turning.to?.id ?? null,
        p: between.p,
        corners: outline.corners.map(between.place),
        open: outline.open,
        rows: outline.rows.map((row) => row.map(between.place)),
    };
}

let drawn: readonly PlacedBoxDrawing[] = [];
let drawnBetween: InBetweenDrawing | null = null;

/** The placed boxes outlined on the field now, for the field test API */
export const drawnPlacedBoxes = (): readonly PlacedBoxDrawing[] => drawn;

/** The in-between outline drawn on the field now, if any, for the field test API */
export const drawnInBetween = (): InBetweenDrawing | null => drawnBetween;

/**
 * The marcher whose open spot drawn now is nearest `point`, within `radius` (field units): what a
 * right-click or long press there opens Remove from shape for (`FieldEditorPorts.openSpotAt`)
 */
export function openSpotAt(
    point: { x: number; y: number },
    radius: number,
): number | null {
    let best: number | null = null;
    let bestD = radius;
    for (const box of drawn)
        for (const spot of box.openSpots) {
            const d = Math.hypot(spot.x - point.x, spot.y - point.y);
            if (d <= bestD) {
                bestD = d;
                best = spot.marcherId;
            }
        }
    return best;
}

/**
 * Each open spot of `box` at `beat`, with its status and words where they're shown: at the shape's
 * own count, and at a count it's carried onto only while it's `selected`. Statuses read the
 * resolver, so they're worked out only for the shapes drawn, and only where shown.
 */
function openSpotsOf(
    box: PlacedBox,
    beat: number,
    selected: boolean,
): DrawnOpenSpot[] {
    if (box.open.length === 0) return [];
    const shown = selected || sameCount(box.endBeat, beat);
    const resolver = useTimelineResolverStore.getState().resolver;
    const pageBoxes = useTimelineSelectionStore.getState().pageBoxes;
    const where = (at: number) => {
        const named = beatWhere(at, pageBoxes);
        return named
            ? translateTimelineText(named)
            : tolgee.t("shapes.placed.open.count", { count: String(at) });
    };
    return box.open.map((spot) => {
        if (!shown || !resolver) return { ...spot, status: null, label: null };
        const status = openSpotStatus({
            spot,
            markBeat: box.endBeat,
            beat,
            spans: resolverSpans(resolver, spot.marcherId),
            positionAt: (b) => {
                try {
                    const [x, y] = editingPositionAt(
                        resolver,
                        spot.marcherId,
                        b,
                    );
                    return { x, y };
                } catch {
                    return undefined;
                }
            },
        });
        return {
            marcherId: spot.marcherId,
            x: spot.x,
            y: spot.y,
            taken: spot.taken,
            status: status.kind,
            label: openSpotLabel(
                status,
                nameOf(spot.marcherId),
                where,
                (key, params) => tolgee.t(key, params),
            ),
        };
    });
}

/**
 * Placed shapes on the field (docs/timeline/research/shapes/07-placed-boxes.md), by the View tab's
 * **Shapes** setting: while any member is selected (the default), always, or never. A thin
 * outline through each shape's edge marchers, half a step out, and its label above it, in the
 * theme's shape color. Hidden during playback and while the Shape tool is open, which draws its
 * own; the selected box draws its own outline and handles (`LiveBoxMode`). Each spot no member
 * stands on is an open ring in the warning color (ADR 0006 §9.1), the selected box's too, with
 * its status beside it at the shape's own count, and at a count it's carried onto while selected. Few boxes, so SVG
 * over the field, like the editor's overlay. It takes no pointer events, and exports don't draw
 * it.
 */
export function PlacedBoxesOverlay({
    isPlaying,
    theme,
    stepPx,
}: {
    isPlaying: boolean;
    theme: FieldTheme;
    stepPx: number;
}) {
    const mode = useUiSettingsStore((s) => s.uiSettings.shapes ?? "selected");
    const recipes = usePlacedBoxStore((s) => s.recipes);
    const walks = usePlacedBoxStore((s) => s.walks);
    const version = useTimelineResolverStore((s) => s.version);
    const beat = usePlacedBoxBeat();
    const toolOpen = useShapeToolStore((s) => s.tool !== null);
    const editing = useBoxSelectionStore((s) => s.selected?.recipe.id ?? null);
    const pageBoxes = useTimelineSelectionStore((s) => s.pageBoxes);
    const selected = useSelectedMarchers()?.selectedMarchers;
    const view = useFieldViewStore();
    // The other shapes step back while who goes where is picked by hand on one (`fieldSpotlight.ts`)
    const spotlight = useFieldSpotlight();

    // The recipes change with the show: every resolver change re-reads them, and so does every
    // undoable edit, undo and redo, for those that change only a recipe
    useEffect(() => {
        invalidatePlacedBoxes();
    }, [version]);
    useEffect(() => followPlacedBoxChanges(), []);

    // The selected shape part way through a turn, or a walk round it: its outline where it stands,
    // with no handles (taste call 7: only while it's selected). At a mark it's selected as ever,
    // with its handles
    const between = useMemo(() => {
        if (mode === "off" || isPlaying || toolOpen || editing !== null)
            return null;
        const turning = turningShapeAt({
            beat,
            recipes,
            selected: new Set((selected ?? []).map((m) => m.id)),
        });
        return turning && inBetweenDrawing(turning, stepPx);
        // turningShapeAt reads the resolver, which `version` stands for, and the walks' links
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        mode,
        isPlaying,
        toolOpen,
        editing,
        selected,
        recipes,
        walks,
        beat,
        version,
        stepPx,
    ]);

    const drawings = useMemo(() => {
        if (mode === "off" || isPlaying || toolOpen) return [];
        const ids = new Set((selected ?? []).map((m) => m.id));
        const pad = stepPx / 2;
        return (
            placedBoxesAt(beat, recipes)
                .filter(
                    (box) =>
                        box.recipe.id === editing ||
                        mode === "always" ||
                        box.recipe.members.some((m) => ids.has(m.marcherId)),
                )
                // Part way through its turn it's drawn where it stands, not where it started
                .filter((box) => box.recipe.shapeKey !== between?.shapeKey)
                .map((box): PlacedBoxDrawing => {
                    const outline = placedOutline(box, pad, stepPx);
                    const f = boundsOf(box, outline.rows);
                    return {
                        id: box.recipe.id,
                        rect: {
                            left: f.left - pad,
                            top: f.top - pad,
                            right: f.right + pad,
                            bottom: f.bottom + pad,
                        },
                        ...outline,
                        label: boxLabel(box, stepPx),
                        outlined: box.recipe.id !== editing,
                        openSpots: openSpotsOf(
                            box,
                            beat,
                            box.recipe.id === editing,
                        ),
                    };
                })
        );
        // placedBoxesAt reads the resolver and the move end beats, which these stand for
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        mode,
        isPlaying,
        toolOpen,
        selected,
        recipes,
        beat,
        version,
        editing,
        stepPx,
        pageBoxes,
        between,
    ]);
    useEffect(() => {
        drawn = drawings;
        return () => {
            drawn = [];
        };
    }, [drawings]);
    useEffect(() => {
        drawnBetween = between;
        return () => {
            drawnBetween = null;
        };
    }, [between]);

    if (drawings.length === 0 && !between) return null;
    const color = rgbaToString(theme.shape);
    const halo = rgbaToString(theme.background);
    // An open spot's ring is as big as a marcher's dot, and never smaller than a finger's target
    const ring = Math.max(OPEN_RING_MIN_PX, DOT_RADIUS * view.zoom);
    return (
        <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            data-testid="placedBoxes"
            style={{ opacity: spotlightOpacity(spotlight) }}
        >
            {between && (
                <InBetweenOutline
                    between={between}
                    color={color}
                    toPoint={(p) => fieldToElement(view, p.x, p.y)}
                />
            )}
            {drawings.map(
                ({ id, corners, open, rows, label, outlined, openSpots }) => {
                    const toPoints = (line: readonly XY[]) =>
                        line.map((c) => fieldToElement(view, c.x, c.y));
                    const points = toPoints(corners);
                    const rowPoints = rows.map(toPoints);
                    const attr = (line: readonly XY[]) =>
                        line.map((p) => `${p.x},${p.y}`).join(" ");
                    // The label sits over the point highest on screen; no outline without one
                    const all = [...points, ...rowPoints.flat()];
                    const a =
                        all.length === 0
                            ? null
                            : all.reduce((top, p) => (p.y < top.y ? p : top));
                    return (
                        <g
                            key={id}
                            data-testid="placedBox"
                            data-outlined={outlined}
                        >
                            {outlined && a && (
                                <>
                                    {open ? (
                                        // A line is drawn along its path, as the selected one is
                                        <polyline
                                            points={attr(points)}
                                            fill="none"
                                            stroke={color}
                                            strokeWidth={1}
                                            strokeLinejoin="round"
                                            strokeLinecap="round"
                                        />
                                    ) : (
                                        <polygon
                                            points={attr(points)}
                                            fill="none"
                                            stroke={color}
                                            strokeWidth={1}
                                        />
                                    )}
                                    {rowPoints.map((row, i) => (
                                        <polyline
                                            key={i}
                                            points={attr(row)}
                                            fill="none"
                                            stroke={color}
                                            strokeWidth={1}
                                            strokeLinejoin="round"
                                            strokeLinecap="round"
                                        />
                                    ))}
                                    <text
                                        x={a.x}
                                        y={a.y - LABEL_GAP_PX}
                                        fontSize={LABEL_PX}
                                        className="font-sans"
                                        fill={color}
                                        dominantBaseline="hanging"
                                    >
                                        {label}
                                    </text>
                                </>
                            )}
                            {openSpots.map((spot) => {
                                const p = fieldToElement(view, spot.x, spot.y);
                                return (
                                    <g
                                        key={spot.marcherId}
                                        data-testid="placedOpenSpot"
                                        data-marcher-id={spot.marcherId}
                                        data-status={spot.status ?? undefined}
                                    >
                                        <circle
                                            cx={p.x}
                                            cy={p.y}
                                            r={ring}
                                            fill="none"
                                            className="stroke-yellow"
                                            strokeWidth={1.5}
                                            strokeDasharray={
                                                spot.taken ? "2 2" : undefined
                                            }
                                        />
                                        {spot.label && (
                                            <text
                                                x={
                                                    p.x +
                                                    ring +
                                                    OPEN_LABEL_GAP_PX
                                                }
                                                y={p.y}
                                                fontSize={LABEL_PX}
                                                className="fill-yellow font-sans"
                                                dominantBaseline="middle"
                                                stroke={halo}
                                                strokeWidth={3}
                                                paintOrder="stroke"
                                            >
                                                {spot.label}
                                            </text>
                                        )}
                                    </g>
                                );
                            })}
                        </g>
                    );
                },
            )}
        </svg>
    );
}

/**
 * The selected shape's outline part way through a turn: drawn as the selected shape's outline is
 * (`FieldOverlay`, solid, 1 px, the theme's shape color), with no handles and no label, and
 * nothing to press
 */
function InBetweenOutline({
    between,
    color,
    toPoint,
}: {
    between: InBetweenDrawing;
    color: string;
    toPoint: (p: XY) => XY;
}) {
    const attr = (line: readonly XY[]) =>
        line
            .map(toPoint)
            .map((p) => `${p.x},${p.y}`)
            .join(" ");
    return (
        <g data-testid="placedInBetween" data-shape-key={between.shapeKey}>
            {between.open ? (
                <polyline
                    points={attr(between.corners)}
                    fill="none"
                    stroke={color}
                    strokeWidth={1}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                />
            ) : (
                <polygon
                    points={attr(between.corners)}
                    fill="none"
                    stroke={color}
                    strokeWidth={1}
                />
            )}
            {between.rows.map((row, i) => (
                <polyline
                    key={i}
                    points={attr(row)}
                    fill="none"
                    stroke={color}
                    strokeWidth={1}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                />
            ))}
        </g>
    );
}
