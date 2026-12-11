import { memo, useMemo } from "react";
import type { KeyboardEvent, ReactElement } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { CircleIcon, LineSegmentIcon, SquareIcon } from "@phosphor-icons/react";
import clsx from "clsx";
import tolgee from "@/global/singletons/Tolgee";
import { getActionLabel } from "@/shortcuts/labels";
import {
    joinedSpan,
    markOffsets,
    shapeMarkState,
    type ShapeMark,
    type ShapeMarkGlyph,
    type ShapeMarkState,
} from "@/shapes/placed/shapeMarks";
import { MENU_ITEM_CLASS } from "@/components/ui/popupClasses";
import { TouchHitArea } from "./TouchHitArea";
import type { TimelinePageMarker } from "./TimelineViewModel";
import {
    beatToX,
    getPageCountAt,
    TIMELINE_PAGE_ROW_TOP,
} from "./TimelineGeometry";
import { ShortcutTooltip, TransportTooltipProvider } from "./ShortcutTooltip";
import {
    KEEP_MENU_EVENTS,
    TIMELINE_MENU_CONTENT_CLASS,
} from "./TimelineRangeMenu";

/**
 * The show's shape marks (ADR 0006 §8.7): a diamond with the shape kind's glyph at the count of
 * every recipe that describes a shape, in Basic and in Expert (§3). One diamond: the shape doesn't
 * change; two or more: it changes between them.
 */
export interface TimelineShapeMarks {
    readonly marks: readonly ShapeMark[];
    /** The shape selected whole on the field (its `shapeKey`), or null */
    readonly selectedKey: number | null;
}

/** A diamond's right-click **Make shape match previous page** (§8.5), by its shape and beat */
export interface TimelineShapeMarkMenu {
    /** Read when the menu opens: why it can't run there, or null when it can */
    readonly reasonFor: (shapeKey: number, beat: number) => string | null;
    readonly run: (shapeKey: number, beat: number) => void;
}

/** A diamond's width and height corner to corner (px), its square's side, and its press target */
const DIAMOND_ACROSS = 14;
const DIAMOND_SIDE = Math.round(DIAMOND_ACROSS / Math.SQRT2);
const TARGET_SIZE = 16;
/**
 * The diamonds' middle, a little under the page row's top edge: the playhead's head and the start
 * flag's pennant (11 px tall, in the headroom strip above) stay clear of them, and a page's name,
 * kept 8 px left of its flag and centered in the row, is never reached. The selected shape's line
 * runs along here too.
 */
export const SHAPE_MARK_CENTER_Y = TIMELINE_PAGE_ROW_TOP + 4;
/** How far apart diamonds at one count sit, side by side (px) */
const SIDE_BY_SIDE = TARGET_SIZE;

/**
 * Every shape mark's diamond on the page row's top edge, with the selected shape's marks lit and
 * joined along it and the other shapes' dimmed (§9.2); with nothing selected all show at normal
 * strength. Today's keyframe diamonds stay on the row's bottom edge (`TimelineKeyframes`). A click
 * puts the playhead on the mark's count; a right-click (or a long press, the context-menu key or
 * Shift+F10) offers **Make shape match previous page** there. Marks at one count sit side by side,
 * the first on the count and the rest to its right (`markOffsets`).
 */
export const TimelineShapeMarkLayer = memo(function TimelineShapeMarkLayer({
    shapeMarks,
    pages,
    pixelsPerBeat,
    onSeek,
    menu,
}: {
    shapeMarks: TimelineShapeMarks;
    pages: readonly TimelinePageMarker[];
    pixelsPerBeat: number;
    onSeek?: (beat: number) => void;
    menu?: TimelineShapeMarkMenu;
}) {
    const { marks, selectedKey } = shapeMarks;
    const offsets = useMemo(() => markOffsets(marks), [marks]);
    // Worked out when the marks or pages change, not on every render (a scrub re-renders)
    const titles = useMemo(
        () => marks.map((mark) => shapeMarkTitle(mark, pages)),
        [marks, pages],
    );
    if (marks.length === 0) return null;
    const xOf = (mark: ShapeMark) =>
        beatToX(mark.beat, pixelsPerBeat) +
        (offsets.get(mark.id) ?? 0) * SIDE_BY_SIDE;
    const span = joinedSpan(marks, selectedKey);
    const lit = span ? marks.filter((m) => m.shapeKey === selectedKey) : [];
    const lineFrom = lit.length > 0 ? Math.min(...lit.map(xOf)) : 0;
    const lineTo = lit.length > 0 ? Math.max(...lit.map(xOf)) : 0;
    return (
        <TransportTooltipProvider disableHoverableContent>
            {span && (
                <span
                    aria-hidden="true"
                    data-testid="timeline-shape-mark-join"
                    data-from={span.start}
                    data-to={span.end}
                    // Under the diamonds it joins and the playhead, over the flag grips (z-35)
                    className="bg-accent pointer-events-none absolute z-[36] h-2 -translate-y-1/2 rounded-full"
                    style={{
                        left: lineFrom,
                        width: lineTo - lineFrom,
                        top: SHAPE_MARK_CENTER_Y,
                    }}
                />
            )}
            {marks.map((mark, index) => (
                <ShapeMarkDiamond
                    key={mark.id}
                    mark={mark}
                    state={shapeMarkState(mark, selectedKey)}
                    title={titles[index]!}
                    left={xOf(mark)}
                    onSeek={onSeek}
                    menu={menu}
                />
            ))}
        </TransportTooltipProvider>
    );
});

/** A diamond's tooltip and accessible name: "Box · Page 4, count 8" */
function shapeMarkTitle(
    mark: ShapeMark,
    pages: readonly TimelinePageMarker[],
): string {
    const { pageLabel, count } = getPageCountAt({ pages }, mark.beat);
    return tolgee.t(
        "timeline.shapeMarks.title",
        "{shape, select, block {Box} circle {Circle} arc {Arc} line {Line} group {Group} other {Shape}} · Page {page}, count {count}",
        { shape: mark.kind, page: pageLabel, count },
    );
}

/** The glyph drawn inside a diamond, upright, at the diamond's inner size */
const GLYPHS: Record<ShapeMarkGlyph, typeof SquareIcon> = {
    box: SquareIcon,
    ring: CircleIcon,
    line: LineSegmentIcon,
};

/** How each state draws the diamond and its glyph */
const STATE_CLASS: Record<ShapeMarkState, string> = {
    normal: "border-text bg-bg-1 text-text",
    lit: "border-accent bg-accent text-text-invert",
    dim: "border-text bg-bg-1 text-text opacity-40",
};

/** One shape mark's diamond (`TimelineShapeMarkLayer`), with its right-click menu */
const ShapeMarkDiamond = memo(function ShapeMarkDiamond({
    mark,
    state,
    title,
    left,
    onSeek,
    menu,
}: {
    mark: ShapeMark;
    state: ShapeMarkState;
    title: string;
    left: number;
    onSeek?: (beat: number) => void;
    menu?: TimelineShapeMarkMenu;
}) {
    const Glyph = GLYPHS[mark.glyph];
    const button = (
        <button
            type="button"
            data-testid={`timeline-shape-mark-${mark.beat}-${mark.shapeKey}`}
            data-shape-key={mark.shapeKey}
            data-beat={mark.beat}
            data-state={state}
            data-glyph={mark.glyph}
            data-timeline-interactive="true"
            aria-label={title}
            aria-haspopup={menu ? "menu" : undefined}
            // Over the playhead (z-50): a diamond the playhead stands on (after a click on it)
            // still takes its right-click, and the playhead is still grabbed by its head above
            // and its line below. Over the start flag (z-40) and the flag grips (z-35) too
            className="group/shape-mark focus-visible:ring-accent pointer-events-auto absolute z-[51] flex -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 outline-hidden focus-visible:ring-2"
            style={{
                left,
                top: SHAPE_MARK_CENTER_Y,
                width: TARGET_SIZE,
                height: TARGET_SIZE,
            }}
            // A press here is the diamond's: the timeline under it mustn't scrub. A finger's
            // press is kept from the menu's own long press, which opens while the finger is
            // still down: the timeline's long press opens it on release (tablet 3.4)
            onPointerDown={(event) => {
                event.stopPropagation();
                if (event.pointerType === "touch") event.preventDefault();
            }}
            onClick={() => onSeek?.(mark.beat)}
            // With a menu, a finger's long press opens it (tablet 3.4), not the button's hint
            data-own-long-press={menu ? "" : undefined}
            // With its own menu, the page menu on the surface must not open too
            onContextMenu={
                menu ? (event) => event.stopPropagation() : undefined
            }
            onKeyDown={menu ? openMenuFromKeyboard : undefined}
        >
            <span
                aria-hidden="true"
                data-touch-drawn=""
                className={clsx(
                    "block rotate-45 border-[1.5px] duration-150 group-hover/shape-mark:scale-110",
                    STATE_CLASS[state],
                )}
                style={{ width: DIAMOND_SIDE, height: DIAMOND_SIDE }}
            >
                <span className="flex size-full -rotate-45 items-center justify-center">
                    <Glyph size={8} weight="bold" />
                </span>
            </span>
            <TouchHitArea />
        </button>
    );
    const tooltip = (child: ReactElement) => (
        <ShortcutTooltip label={title} side="top" closeOnPress>
            {child}
        </ShortcutTooltip>
    );
    if (!menu) return tooltip(button);
    return (
        <ContextMenu.Root>
            {tooltip(
                <ContextMenu.Trigger asChild>{button}</ContextMenu.Trigger>,
            )}
            <ContextMenu.Portal>
                <ContextMenu.Content
                    // React bubbles the portal's presses to the timeline, which would scrub
                    // and capture the pointer
                    data-timeline-interactive="true"
                    data-testid="timeline-shape-mark-menu"
                    className={TIMELINE_MENU_CONTENT_CLASS}
                    {...KEEP_MENU_EVENTS}
                >
                    <MatchPreviousItem mark={mark} menu={menu} />
                </ContextMenu.Content>
            </ContextMenu.Portal>
        </ContextMenu.Root>
    );
});

/**
 * **Make shape match previous page**, read only while the menu is open. With a reason it can't run
 * there, it stays in the menu, dimmed, with the reason under it, and a press keeps the menu open
 * rather than doing nothing (owner rule: no dead clicks).
 */
function MatchPreviousItem({
    mark,
    menu,
}: {
    mark: ShapeMark;
    menu: TimelineShapeMarkMenu;
}) {
    const reason = menu.reasonFor(mark.shapeKey, mark.beat);
    const label = getActionLabel("shapeMatchPreviousPage", (key, params) =>
        tolgee.t(key, params as never),
    );
    if (reason === null)
        return (
            <ContextMenu.Item
                data-testid="timeline-shape-mark-match-previous"
                className={MENU_ITEM_CLASS}
                onSelect={() => menu.run(mark.shapeKey, mark.beat)}
            >
                {label}
            </ContextMenu.Item>
        );
    return (
        <ContextMenu.Item
            data-testid="timeline-shape-mark-match-previous"
            aria-disabled="true"
            className={`${MENU_ITEM_CLASS} max-w-240 flex-col items-start gap-2`}
            onSelect={(event) => event.preventDefault()}
        >
            <span className="opacity-50">{label}</span>
            <span
                data-testid="timeline-shape-mark-match-previous-reason"
                className="text-sub text-text-subtitle whitespace-normal"
            >
                {reason}
            </span>
        </ContextMenu.Item>
    );
}

/**
 * The context-menu key or Shift+F10 on a focused diamond opens its menu below it. Browsers don't
 * all send a `contextmenu` for them, so the diamond sends its own.
 */
function openMenuFromKeyboard(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
        return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.dispatchEvent(
        new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + rect.width / 2,
            clientY: rect.bottom,
        }),
    );
}
