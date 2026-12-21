import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslate } from "@tolgee/react";
import {
    ArrowCounterClockwiseIcon,
    PencilSimpleIcon,
    TrashIcon,
    XIcon,
} from "@phosphor-icons/react";
import { Button } from "@openmarch/ui";
import clsx from "clsx";
import type { SessionComment } from "@openmarch/collab";
import { POPOVER_CLASS } from "@/components/ui/popupClasses";
import {
    elementToField,
    fieldToElement,
    useFieldViewStore,
} from "@/field/three/fieldView";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { useSelectedMarchersStore } from "@/stores/SelectedMarchersStore";
import {
    fieldBeat,
    useTimelineSelectionStore,
} from "@/stores/TimelineSelectionStore";
import { pageAtBeatOfFlags, pageFlags } from "@/timeline/timelinePlayhead";
import { presenceColor, PRESENCE_INK } from "../presence/presenceColors";
import { useCollabStore } from "../session/collabStore";
import { CommentThread } from "./CommentThread";
import { strokePath } from "./commentPlace";
import {
    commentActions,
    readAnchor,
    useCommentsStore,
    type CommentAnchor,
} from "./commentsStore";

/**
 * Comments on the field (council-3 comments track), over the WebGL field in the field overlay:
 *
 * - pins on the page the playhead is on, in their author's color, faded when the playhead isn't
 *   on the count they were made at; resolved ones hide unless the list shows them or they're open;
 * - each pin's drawing (freehand pen strokes) in its author's color;
 * - with the comment tool on, a layer over the field that takes the next press as a pin and, with
 *   the pen on, drags as strokes; the draft's card (type, draw, Comment) and an open pin's thread.
 *
 * Pointer events only, so touch and a pen reach everything a mouse does. Renders nothing without
 * a session.
 */
export function FieldComments() {
    const engine = useCommentsStore((s) => s.engine);
    if (!engine) return null;
    return <LiveFieldComments />;
}

const STROKE_WIDTH_PX = 3;
const PIN_PX = 26;
const FADED = 0.45;
/** Card width (px), and its gap from the pin */
const CARD_W = 288;
const CARD_GAP = 14;

function LiveFieldComments() {
    const root = useRef<HTMLDivElement>(null);
    const comments = useCommentsStore((s) => s.comments);
    const tool = useCommentsStore((s) => s.tool);
    const draft = useCommentsStore((s) => s.draft);
    const openId = useCommentsStore((s) => s.openId);
    const showResolved = useCommentsStore((s) => s.showResolved);
    const myColor = useMyColor();
    const view = useFieldViewStore();
    const { pages } = useTimingObjects();
    const flags = useMemo(() => pageFlags(pages), [pages]);
    const beat = useTimelineSelectionStore((s) => fieldBeat(s));
    const page = pageAtBeatOfFlags(flags, beat);

    const toElement = (x: number, y: number) => fieldToElement(view, x, y);

    const shown = comments.flatMap((comment) => {
        const anchor = readAnchor(comment.anchor);
        if (!anchor || anchor.pageId !== page?.id) return [];
        if (comment.resolved && !showResolved && comment.id !== openId)
            return [];
        return [{ comment, anchor }];
    });
    const open = shown.find((s) => s.comment.id === openId) ?? null;

    // Esc puts the tool away, or closes the thread
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            const state = useCommentsStore.getState();
            if (state.tool !== "off") commentActions.cancel();
            else if (state.openId) commentActions.open(null);
            else return;
            event.stopPropagation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, []);

    return (
        <div
            ref={root}
            className="pointer-events-none absolute inset-0 overflow-hidden"
            data-testid="collab-field-comments"
        >
            <svg className="absolute inset-0 h-full w-full" aria-hidden="true">
                {shown.map(({ comment, anchor }) =>
                    comment.strokes.map((stroke, i) => (
                        <path
                            key={`${comment.id}:${i}`}
                            data-testid="collab-comment-stroke"
                            d={strokePath(stroke.points, toElement)}
                            fill="none"
                            stroke={presenceColor(comment.author.color)}
                            strokeWidth={STROKE_WIDTH_PX}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            opacity={anchor.beat === beat ? 1 : FADED}
                        />
                    )),
                )}
                {draft?.strokes.map((points, i) => (
                    <path
                        key={`draft:${i}`}
                        data-testid="collab-comment-draft-stroke"
                        d={strokePath(points, toElement)}
                        fill="none"
                        stroke={myColor}
                        strokeWidth={STROKE_WIDTH_PX}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                ))}
            </svg>
            {tool !== "off" && page && (
                <CaptureLayer
                    root={root}
                    color={myColor}
                    pageId={page.id}
                    beat={beat}
                />
            )}
            {shown.map(({ comment, anchor }) => (
                <Pin
                    key={comment.id}
                    comment={comment}
                    at={toElement(anchor.x, anchor.y)}
                    faded={anchor.beat !== beat}
                    open={comment.id === openId}
                />
            ))}
            {draft && (
                <>
                    <PinMark
                        at={toElement(draft.anchor.x, draft.anchor.y)}
                        color={myColor}
                        letter="+"
                        testId="collab-comment-draft-pin"
                    />
                    <Card
                        at={toElement(draft.anchor.x, draft.anchor.y)}
                        bounds={{ width: view.width, height: view.height }}
                    >
                        <Composer />
                    </Card>
                </>
            )}
            {open && !draft && (
                <Card
                    at={toElement(open.anchor.x, open.anchor.y)}
                    bounds={{ width: view.width, height: view.height }}
                >
                    <CommentThread comment={open.comment} />
                </Card>
            )}
        </div>
    );
}

/** Your own color in the session, for the draft */
function useMyColor(): string {
    const index = useCollabStore(
        (s) => s.members.find((m) => m.isMe)?.color ?? 0,
    );
    return presenceColor(index);
}

/**
 * Takes presses on the field while the comment tool is on: a press places (or moves) the pin; with
 * the pen on, a drag draws a stroke. Marked as a field control, so the field's own navigation
 * leaves the press alone (the wheel still zooms).
 */
function CaptureLayer({
    root,
    color,
    pageId,
    beat,
}: {
    root: React.RefObject<HTMLDivElement | null>;
    color: string;
    /** The page and beat the playhead is on: a new pin's */
    pageId: number;
    beat: number;
}) {
    const pen = useCommentsStore((s) => s.pen && s.tool === "compose");
    const [live, setLive] = useState<number[] | null>(null);
    const drawing = useRef<{ id: number; points: number[] } | null>(null);
    const view = useFieldViewStore();

    const fieldAt = (event: React.PointerEvent) => {
        const rect = root.current!.getBoundingClientRect();
        const v = useFieldViewStore.getState();
        return elementToField(
            v,
            event.clientX - rect.left,
            event.clientY - rect.top,
        );
    };

    return (
        <div
            data-field-control=""
            data-testid="collab-comment-capture"
            className={clsx(
                "pointer-events-auto absolute inset-0 touch-none",
                pen ? "cursor-crosshair" : "cursor-cell",
            )}
            onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                const at = fieldAt(event);
                if (pen) {
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drawing.current = {
                        id: event.pointerId,
                        points: [round(at.x), round(at.y)],
                    };
                    setLive(drawing.current.points);
                    return;
                }
                commentActions.place(anchorAt(at, pageId, beat));
            }}
            onPointerMove={(event) => {
                const d = drawing.current;
                if (!d || d.id !== event.pointerId) return;
                const at = fieldAt(event);
                const n = d.points.length;
                // Skip points closer than a tenth of a step to the last
                if (
                    Math.hypot(
                        at.x - d.points[n - 2]!,
                        at.y - d.points[n - 1]!,
                    ) < 0.1
                )
                    return;
                d.points = [...d.points, round(at.x), round(at.y)];
                setLive(d.points);
            }}
            onPointerUp={(event) => {
                const d = drawing.current;
                if (!d || d.id !== event.pointerId) return;
                drawing.current = null;
                setLive(null);
                commentActions.addStroke(d.points);
            }}
            onPointerCancel={() => {
                drawing.current = null;
                setLive(null);
            }}
        >
            {live && (
                <svg
                    className="absolute inset-0 h-full w-full"
                    aria-hidden="true"
                >
                    <path
                        d={strokePath(live, (x, y) =>
                            fieldToElement(view, x, y),
                        )}
                        fill="none"
                        stroke={color}
                        strokeWidth={STROKE_WIDTH_PX}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </svg>
            )}
        </div>
    );
}

const round = (n: number) => Math.round(n * 100) / 100;

/** A pin at a field point, on the page and count the playhead is on, with the selection */
function anchorAt(
    at: { x: number; y: number },
    pageId: number,
    beat: number,
): CommentAnchor {
    // Moving the draft's pin keeps its page, count and performers
    const existing = useCommentsStore.getState().draft;
    if (existing) return { ...existing.anchor, x: round(at.x), y: round(at.y) };
    return {
        pageId,
        beat,
        x: round(at.x),
        y: round(at.y),
        marcherIds: useSelectedMarchersStore
            .getState()
            .selectedMarchers.map((m) => m.id),
    };
}

function PinMark({
    at,
    color,
    letter,
    faded,
    testId,
    selected,
}: {
    at: { x: number; y: number };
    color: string;
    letter: string;
    faded?: boolean;
    testId: string;
    selected?: boolean;
}) {
    return (
        <span
            data-testid={testId}
            className={clsx(
                "text-sub pointer-events-none absolute flex items-center justify-center rounded-full rounded-bl-none border-2 font-medium",
                selected ? "border-text" : "border-[#151419]/40",
            )}
            style={{
                left: at.x,
                top: at.y - PIN_PX,
                width: PIN_PX,
                height: PIN_PX,
                background: color,
                color: PRESENCE_INK,
                opacity: faded ? FADED : 1,
            }}
        >
            {letter}
        </span>
    );
}

function Pin({
    comment,
    at,
    faded,
    open,
}: {
    comment: SessionComment;
    at: { x: number; y: number };
    faded: boolean;
    open: boolean;
}) {
    const { t } = useTranslate();
    const label = t("collab.comments.pinLabel", {
        name: comment.author.name,
        text: comment.text,
    });
    return (
        <button
            type="button"
            data-field-control=""
            data-testid="collab-comment-pin"
            data-comment-id={comment.id}
            data-resolved={comment.resolved ? "" : undefined}
            aria-label={label}
            title={label}
            aria-expanded={open}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => commentActions.open(open ? null : comment.id)}
            className="touch:size-44 pointer-events-auto absolute flex items-end justify-start"
            style={{
                left: at.x,
                top: at.y - PIN_PX,
                width: PIN_PX,
                height: PIN_PX,
            }}
        >
            <PinMark
                at={{ x: 0, y: PIN_PX }}
                color={presenceColor(comment.author.color)}
                letter={
                    comment.resolved
                        ? "✓"
                        : (comment.author.name.trim()[0] ?? "?").toUpperCase()
                }
                faded={faded}
                selected={open}
                testId="collab-comment-pin-mark"
            />
        </button>
    );
}

/** A card beside a pin, kept inside the field */
function Card({
    at,
    bounds,
    children,
}: {
    at: { x: number; y: number };
    bounds: { width: number; height: number };
    children: ReactNode;
}) {
    const right = at.x + PIN_PX + CARD_GAP;
    const left =
        right + CARD_W <= bounds.width - 8
            ? right
            : Math.max(8, at.x - CARD_GAP - CARD_W);
    const top = Math.max(8, Math.min(at.y - PIN_PX, bounds.height - 260));
    return (
        <div
            data-field-control=""
            role="dialog"
            className={clsx(
                POPOVER_CLASS,
                "pointer-events-auto absolute flex flex-col gap-8",
            )}
            style={{ left, top, width: CARD_W }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {children}
        </div>
    );
}

/** The draft's card: words, the pen, Undo stroke, Clear, Cancel and Comment */
function Composer() {
    const { t } = useTranslate();
    const draft = useCommentsStore((s) => s.draft)!;
    const pen = useCommentsStore((s) => s.pen);
    const online = useCommentsStore((s) => s.engine !== null);
    const [text, setText] = useState("");
    const [failed, setFailed] = useState(false);
    const area = useRef<HTMLTextAreaElement>(null);
    useEffect(() => area.current?.focus(), []);
    const empty = text.trim() === "" && draft.strokes.length === 0;
    const submit = () => {
        if (empty) return;
        setFailed(!commentActions.submit(text));
    };
    const strokes = draft.strokes.length;
    return (
        <>
            <textarea
                ref={area}
                data-testid="collab-comment-text"
                aria-label={t("collab.comments.textLabel")}
                placeholder={t("collab.comments.placeholder")}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        submit();
                    }
                }}
                className="border-stroke bg-fg-2 rounded-6 text-body placeholder:text-text-subtitle focus-visible:ring-accent min-h-64 w-full resize-none border px-8 py-6 focus-visible:ring focus-visible:outline-none"
            />
            <div className="flex items-center gap-4">
                <Button
                    variant={pen ? "primary" : "secondary"}
                    size="compact"
                    content="icon"
                    data-testid="collab-comment-pen"
                    aria-pressed={pen}
                    aria-label={t("collab.comments.pen")}
                    title={t("collab.comments.pen")}
                    onClick={() => commentActions.setPen(!pen)}
                >
                    <PencilSimpleIcon />
                </Button>
                <Button
                    variant="secondary"
                    size="compact"
                    content="icon"
                    data-testid="collab-comment-undo-stroke"
                    aria-label={t("collab.comments.undoStroke")}
                    title={
                        strokes > 0
                            ? t("collab.comments.undoStroke")
                            : t("collab.comments.nothingDrawn")
                    }
                    disabled={strokes === 0}
                    onClick={() => commentActions.undoStroke()}
                >
                    <ArrowCounterClockwiseIcon />
                </Button>
                <Button
                    variant="secondary"
                    size="compact"
                    content="icon"
                    data-testid="collab-comment-clear"
                    aria-label={t("collab.comments.clearDrawing")}
                    title={
                        strokes > 0
                            ? t("collab.comments.clearDrawing")
                            : t("collab.comments.nothingDrawn")
                    }
                    disabled={strokes === 0}
                    onClick={() => commentActions.clearStrokes()}
                >
                    <TrashIcon />
                </Button>
                <span className="flex-1" />
                <Button
                    variant="secondary"
                    size="compact"
                    content="icon"
                    aria-label={t("collab.comments.cancel")}
                    title={t("collab.comments.cancel")}
                    onClick={() => commentActions.cancel()}
                >
                    <XIcon />
                </Button>
                <Button
                    size="compact"
                    data-testid="collab-comment-submit"
                    disabled={empty || !online}
                    title={empty ? t("collab.comments.needsWords") : undefined}
                    onClick={submit}
                >
                    {t("collab.comments.submit")}
                </Button>
            </div>
            <p className="text-sub text-text-subtitle">
                {failed
                    ? t("collab.comments.offline")
                    : pen
                      ? t("collab.comments.penHint")
                      : t("collab.comments.moveHint")}
            </p>
        </>
    );
}
