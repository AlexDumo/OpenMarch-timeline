import { memo, useMemo } from "react";
import type { KeyboardEvent, ReactElement } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { CircleIcon, LineSegmentIcon, SquareIcon } from "@phosphor-icons/react";
import clsx from "clsx";
import tolgee from "@/global/singletons/Tolgee";
import { getActionLabel } from "@/shortcuts/labels";
import {
    joinedSpan,
    stackShapeMarks,
    type ShapeMark,
    type ShapeMarkGlyph,
    type ShapeMarkStack,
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
 * The shape marks the timeline shows (ADR 0006 §8.7): a diamond with the shape kind's glyph at the
 * count of every recipe that describes a shape, in Basic and in Expert (§3), for the shapes that
 * list a selected marcher and the selected shape (owner, 2026-12-11). One diamond: the shape
 * doesn't change; two or more: it changes between them.
 */
export interface TimelineShapeMarks {
    /** The marks shown, by count (`useShapeMarks`) */
    readonly marks: readonly ShapeMark[];
    /** The shape selected whole on the field (its `shapeKey`), or null: its marks are lit */
    readonly selectedKey: number | null;
    /** The shape whose marks are joined by a line (`joinedShapeKey`), or null */
    readonly joinedKey: number | null;
}

/** A diamond's right-click **Make shape match previous page** (§8.5), by its shape and beat */
export interface TimelineShapeMarkMenu {
    /** Read when the menu opens: why it can't run there, or null when it can */
    readonly reasonFor: (shapeKey: number, beat: number) => string | null;
    readonly run: (shapeKey: number, beat: number) => void;
    /** Who a shape lists, by name ("T1–T8"): tells apart the shapes sharing a numbered diamond */
    readonly whoOf: (marcherIds: readonly number[]) => string;
}

/** A diamond's width and height corner to corner (px), its square's side, and its press target */
const DIAMOND_ACROSS = 14;
const DIAMOND_SIDE = Math.round(DIAMOND_ACROSS / Math.SQRT2);
const TARGET_SIZE = 16;
/**
 * The diamonds' middle, a little under the page row's top edge: the playhead's head and the start
 * flag's pennant (11 px tall, in the headroom strip above) stay clear of them, and a page's name,
 * kept 8 px left of its flag and centered in the row, is never reached. The joined shape's line
 * runs along here too.
 */
export const SHAPE_MARK_CENTER_Y = TIMELINE_PAGE_ROW_TOP + 4;

/**
 * One diamond per count with shown marks on the page row's top edge (`stackShapeMarks`): several
 * shapes at one count share it, with a number. The selected shape's diamonds are lit; the joined
 * shape's (the selected one, or the only one shown) are joined along the edge; the rest show at
 * normal strength (§9.2). Today's keyframe diamonds stay on the row's bottom edge
 * (`TimelineKeyframes`). A click puts the playhead on the count and keeps the selection; a
 * right-click (or a long press, the context-menu key or Shift+F10) offers **Make shape match
 * previous page** there, one entry per shape when several share the diamond.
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
    const { marks, selectedKey, joinedKey } = shapeMarks;
    const stacks = useMemo(
        () => stackShapeMarks(marks, selectedKey),
        [marks, selectedKey],
    );
    // Worked out when the marks or pages change, not on every render (a scrub re-renders)
    const titles = useMemo(
        () => stacks.map((stack) => shapeMarkTitle(stack, pages)),
        [stacks, pages],
    );
    if (stacks.length === 0) return null;
    const span = joinedSpan(marks, joinedKey);
    const lineFrom = span ? beatToX(span.start, pixelsPerBeat) : 0;
    const lineTo = span ? beatToX(span.end, pixelsPerBeat) : 0;
    return (
        <TransportTooltipProvider disableHoverableContent>
            {span && (
                <span
                    aria-hidden="true"
                    data-testid="timeline-shape-mark-join"
                    data-from={span.start}
                    data-to={span.end}
                    data-shape-key={joinedKey}
                    // Under the diamonds it joins and the playhead, over the flag grips (z-35)
                    className="bg-accent pointer-events-none absolute z-[36] h-2 -translate-y-1/2 rounded-full"
                    style={{
                        left: lineFrom,
                        width: lineTo - lineFrom,
                        top: SHAPE_MARK_CENTER_Y,
                    }}
                />
            )}
            {stacks.map((stack, index) => (
                <ShapeMarkDiamond
                    key={stack.beat}
                    stack={stack}
                    title={titles[index]!}
                    left={beatToX(stack.beat, pixelsPerBeat)}
                    onSeek={onSeek}
                    menu={menu}
                />
            ))}
        </TransportTooltipProvider>
    );
});

/**
 * A diamond's tooltip and accessible name: "Box · Page 4, count 8", or "3 shapes · Page 4, count
 * 8" for several shapes at one count
 */
function shapeMarkTitle(
    stack: ShapeMarkStack,
    pages: readonly TimelinePageMarker[],
): string {
    const { pageLabel, count } = getPageCountAt({ pages }, stack.beat);
    if (stack.marks.length > 1)
        return tolgee.t(
            "timeline.shapeMarks.stackTitle",
            "{shapes, plural, other {# shapes}} · Page {page}, count {count}",
            { shapes: stack.marks.length, page: pageLabel, count },
        );
    return tolgee.t(
        "timeline.shapeMarks.title",
        "{shape, select, block {Box} circle {Circle} arc {Arc} line {Line} group {Group} other {Shape}} · Page {page}, count {count}",
        { shape: stack.marks[0]!.kind, page: pageLabel, count },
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
};

/** One count's diamond (`TimelineShapeMarkLayer`), with its number and right-click menu */
const ShapeMarkDiamond = memo(function ShapeMarkDiamond({
    stack,
    title,
    left,
    onSeek,
    menu,
}: {
    stack: ShapeMarkStack;
    title: string;
    left: number;
    onSeek?: (beat: number) => void;
    menu?: TimelineShapeMarkMenu;
}) {
    const first = stack.marks[0]!;
    const stacked = stack.marks.length > 1;
    const Glyph = GLYPHS[first.glyph];
    const button = (
        <button
            type="button"
            data-testid={`timeline-shape-mark-${stack.beat}-${first.shapeKey}`}
            data-shape-key={first.shapeKey}
            data-shape-keys={stack.marks.map((m) => m.shapeKey).join(" ")}
            data-beat={stack.beat}
            data-state={stack.state}
            data-glyph={first.glyph}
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
            onClick={() => onSeek?.(stack.beat)}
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
                    STATE_CLASS[stack.state],
                )}
                style={{ width: DIAMOND_SIDE, height: DIAMOND_SIDE }}
            >
                <span className="flex size-full -rotate-45 items-center justify-center">
                    <Glyph size={8} weight="bold" />
                </span>
            </span>
            {stacked && (
                <span
                    aria-hidden="true"
                    data-testid="timeline-shape-mark-count"
                    // On the diamond's upper right shoulder, toward the next page's box: clear
                    // of the page's name before its flag, and of the playhead's head above
                    className="bg-text text-text-invert text-micro pointer-events-none absolute -top-5 left-10 h-12 min-w-12 rounded-full px-2 text-center font-sans leading-[12px] font-medium tabular-nums"
                >
                    {stack.marks.length}
                </span>
            )}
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
                    {stack.marks.map((mark) => (
                        <MatchPreviousItem
                            key={mark.id}
                            mark={mark}
                            beat={stack.beat}
                            label={
                                stacked
                                    ? matchPreviousEntryLabel(mark, menu.whoOf)
                                    : matchPreviousLabel()
                            }
                            menu={menu}
                        />
                    ))}
                </ContextMenu.Content>
            </ContextMenu.Portal>
        </ContextMenu.Root>
    );
});

/** The action's own name, for a diamond of one shape: "Make shape match previous page" */
const matchPreviousLabel = () =>
    getActionLabel("shapeMatchPreviousPage", (key, params) =>
        tolgee.t(key, params as never),
    );

/**
 * One shape's entry in a numbered diamond's menu, named by its kind and who it lists, so two
 * shapes of one kind read apart: "Make box (T1–T8) match previous page". The action's own name
 * ("Make shape match previous page") with the shape in place of "shape".
 */
export const matchPreviousEntryLabel = (
    mark: Pick<ShapeMark, "kind" | "marcherIds">,
    whoOf: (marcherIds: readonly number[]) => string,
): string =>
    tolgee.t(
        "timeline.shapeMarks.matchPreviousOf",
        "Make {shape, select, block {box} circle {circle} arc {arc} line {line} group {group} other {shape}} ({who}) match previous page",
        { shape: mark.kind, who: whoOf(mark.marcherIds) },
    );

/**
 * **Make shape match previous page** for `mark`'s shape at the diamond's count, read only while the
 * menu is open. With a reason it can't run there, it stays in the menu, dimmed, with the reason
 * under it, and a press keeps the menu open rather than doing nothing (owner rule: no dead clicks).
 */
function MatchPreviousItem({
    mark,
    beat,
    label,
    menu,
}: {
    mark: ShapeMark;
    beat: number;
    label: string;
    menu: TimelineShapeMarkMenu;
}) {
    const reason = menu.reasonFor(mark.shapeKey, beat);
    if (reason === null)
        return (
            <ContextMenu.Item
                data-testid="timeline-shape-mark-match-previous"
                data-shape-key={mark.shapeKey}
                className={MENU_ITEM_CLASS}
                onSelect={() => menu.run(mark.shapeKey, beat)}
            >
                {label}
            </ContextMenu.Item>
        );
    return (
        <ContextMenu.Item
            data-testid="timeline-shape-mark-match-previous"
            data-shape-key={mark.shapeKey}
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
