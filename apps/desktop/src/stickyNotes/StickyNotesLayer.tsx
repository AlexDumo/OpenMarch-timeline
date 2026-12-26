/**
 * The sticky notes on the field (ADR 0029), over everything drawn on it: marchers, props and paths
 * included. Drawn as HTML at the field's own scale and scaled by the zoom, so a note's lines break
 * in the same places at any zoom, and upright however the field is turned.
 *
 * - A press picks a note and a drag moves it; its right edge changes its width. Its height is its
 *   text's.
 * - A double-click (or double tap) edits its text. A press elsewhere or Escape ends typing.
 * - With the Sticky note tool on, a press on the field starts one there; a drag sets its width.
 * - The view still pans and zooms over a note, and a second finger pinches.
 *
 * Preview, the Edit field mode and Record mode show none.
 */
import {
    memo,
    useEffect,
    useMemo,
    useRef,
    useState,
    type PointerEvent as ReactPointerEvent,
} from "react";
import clsx from "clsx";
import { useTranslate } from "@tolgee/react";
import type { FieldProperties } from "@openmarch/core";
import { fingerDragSlop } from "@/components/timeline/timelineGestures";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { useSelectedMarchers } from "@/context/SelectedMarchersContext";
import { stickyNoteKeys } from "@/hooks/queries/useStickyNotes";
import { queryClient } from "@/global/queryClient";
import { spotlightOpacity } from "@/field/fieldSpotlight";
import { useFieldSpotlight } from "@/field/useFieldSpotlight";
import {
    elementToField,
    fieldDirection,
    fieldToElement,
    turnOf,
    useFieldViewStore,
    type FieldViewState,
} from "@/field/three/fieldView";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import {
    clampNoteWidth,
    fieldToSteps,
    keptOnField,
    NEW_NOTE_WIDTH,
    NOTE_PAINT,
    NOTE_TEXT_STEPS,
    noteShows,
    resizedFromTopLeft,
    stepsToField,
    type NoteBox,
    type NoteContent,
} from "./noteModel";
import {
    measuredNoteHeight,
    NOTE_TEXT_CLASS,
    noteTextStyle,
    safeNoteHtml,
} from "./noteText";
import { NoteBar } from "./NoteBar";
import { NoteTextEditor } from "./NoteTextEditor";
import {
    armNoteTool,
    NEW_NOTE,
    NOTE_UI_ATTRIBUTE,
    useStickyNotesStore,
    type NoteId,
} from "./stickyNotesStore";
import { useNoteActionHandlers } from "./useNoteActionHandlers";
import { useOtherToolOn } from "./useNoteTool";
import {
    useNoteCommands,
    useStickyNotes,
    type NoteCommands,
} from "./useNoteCommands";
import { noteBeatId, useNoteMoment, useNoteOrder } from "./useNoteMoment";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import "./StickyNotes.css";

/** Two presses on a note this close together edit its text */
const DOUBLE_PRESS_MS = 400;
/** A press this far from where it went down is a drag, in CSS px */
const DRAG_SLOP_PX = 3;

type View = Pick<
    FieldViewState,
    "panX" | "panY" | "zoom" | "width" | "height" | "turn" | "angle" | "field"
>;

/** A note's top left corner on the field's element, and its zoomed size, in CSS px */
export function noteRect(view: View, field: FieldProperties, box: NoteBox) {
    const middle = stepsToField(field, box);
    const at = fieldToElement(view, middle.x, middle.y);
    const scale = view.zoom * field.pixelsPerStep;
    return {
        left: at.x - (box.width * scale) / 2,
        top: at.y - (box.height * scale) / 2,
        width: box.width * scale,
        height: box.height * scale,
    };
}

/** Follows a press until it ends, on the window, so nothing under the pointer matters */
function followPress(
    event: ReactPointerEvent,
    on: {
        move: (dx: number, dy: number) => void;
        end: (dragged: boolean, cancelled: boolean) => void;
    },
) {
    const { clientX, clientY, pointerId } = event;
    const slop = fingerDragSlop(event.pointerType, DRAG_SLOP_PX);
    let dragged = false;
    const move = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        const dx = e.clientX - clientX;
        const dy = e.clientY - clientY;
        if (!dragged && Math.hypot(dx, dy) < slop) return;
        dragged = true;
        on.move(dx, dy);
    };
    const stop = (cancelled: boolean) => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", cancel, true);
        window.removeEventListener("pointerdown", second, true);
        window.removeEventListener("keydown", key, true);
        on.end(dragged, cancelled);
    };
    const up = (e: PointerEvent) => {
        if (e.pointerId === pointerId) stop(false);
    };
    const cancel = (e: PointerEvent) => {
        if (e.pointerId === pointerId) stop(true);
    };
    // A second finger pinches the view instead
    const second = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) stop(true);
    };
    const key = (e: KeyboardEvent) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        stop(true);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("pointerdown", second, true);
    window.addEventListener("keydown", key, true);
}

export default function StickyNotesLayer({
    fieldProperties,
}: {
    fieldProperties: FieldProperties;
}) {
    const view = useFieldViewStore();
    const root = useRef<HTMLDivElement>(null);
    const commands = useNoteCommands();
    const notes = useStickyNotes();
    const shown = useUiSettingsStore((s) => s.uiSettings.stickyNotes);
    const { selected, draft, moving, placing, editing, live } =
        useStickyNotesStore();
    const moment = useNoteMoment();
    const order = useNoteOrder();
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    const spotlight = useFieldSpotlight();
    const otherTool = useOtherToolOn();

    const visible = useMemo(() => {
        const all: { id: NoteId; note: NoteContent }[] = notes.map((note) => ({
            id: note.id,
            note,
        }));
        if (draft) all.push({ id: NEW_NOTE, note: draft });
        return shown
            ? all.filter(({ note }) => noteShows(note.when, moment, order))
            : [];
    }, [notes, draft, shown, moment, order]);
    const selectedShows = visible.some(({ id }) => id === selected);

    useNoteActionHandlers(commands, selectedShows && !isPlaying);
    useEndsWithTheMoment(commands, selectedShows, isPlaying);
    usePressesElsewhere(commands);
    useRefreshOnPageEdits();

    const canEdit = !isPlaying && !otherTool && spotlight === null;
    const box = commands.note && (moving ?? commands.note);
    return (
        <div
            ref={root}
            className="pointer-events-none absolute inset-0 isolate overflow-hidden"
            style={{ opacity: spotlightOpacity(spotlight) }}
            data-testid="stickyNotes"
        >
            {visible.map(({ id, note }) => (
                <NoteOnField
                    key={id}
                    id={id}
                    note={
                        id === selected && moving
                            ? { ...note, ...moving }
                            : note
                    }
                    view={view}
                    field={fieldProperties}
                    commands={commands}
                    canEdit={canEdit && !placing}
                    selected={id === selected && !isPlaying}
                    editing={id === selected && editing}
                />
            ))}
            {placing && !isPlaying && (
                <PlaceNote field={fieldProperties} commands={commands} />
            )}
            {box && commands.note && selectedShows && canEdit && !moving && (
                <NoteBar
                    commands={commands}
                    note={commands.note}
                    editing={editing}
                    over={noteRect(view, fieldProperties, box)}
                    liveHeight={
                        live
                            ? live.height *
                              view.zoom *
                              fieldProperties.pixelsPerStep
                            : undefined
                    }
                    field={{ width: view.width, height: view.height }}
                />
            )}
        </div>
    );
}

/** Typing ends where its note stops showing, or the show starts playing */
function useEndsWithTheMoment(
    commands: NoteCommands,
    selectedShows: boolean,
    isPlaying: boolean,
) {
    const latest = useRef(commands);
    latest.current = commands;
    useEffect(() => {
        if (!selectedShows || isPlaying) latest.current.finish();
        if (isPlaying) armNoteTool(false);
    }, [selectedShows, isPlaying]);
    // Marchers and a note aren't selected at once
    const selection = useSelectedMarchers()?.selectedMarchers;
    useEffect(() => {
        if (!selection || selection.length === 0) return;
        latest.current.finish();
        latest.current.select(null);
    }, [selection]);
    // The field goes (another show, Preview): what was typed is kept, and nothing stays picked
    useEffect(
        () => () => {
            latest.current.finish();
            useStickyNotesStore.setState({
                placing: false,
                selected: null,
                editing: false,
                live: null,
                moving: null,
            });
        },
        [],
    );
}

/** A press off the note ends typing; one on the field also lets go of the note */
function usePressesElsewhere(commands: NoteCommands) {
    const latest = useRef(commands);
    latest.current = commands;
    useEffect(() => {
        const onPress = (event: PointerEvent) => {
            const { target } = event;
            if (!(target instanceof Element) || event.button !== 0) return;
            if (
                target.closest(
                    // The bar's menus open outside it
                    `[${NOTE_UI_ATTRIBUTE}], [data-radix-popper-content-wrapper], [role="listbox"]`,
                )
            )
                return;
            latest.current.finish();
            if (target.closest('[data-testid="threeField"]'))
                latest.current.select(null);
        };
        const onKey = (event: KeyboardEvent) => {
            if (
                event.key === "Escape" &&
                event.target instanceof Element &&
                event.target.closest(`.${NOTE_TEXT_CLASS}`)
            ) {
                event.preventDefault();
                event.stopPropagation();
                latest.current.finish();
                return;
            }
            // Saving keeps what was typed so far
            if (
                (event.ctrlKey || event.metaKey) &&
                event.key.toLowerCase() === "s"
            )
                latest.current.finish();
        };
        window.addEventListener("pointerdown", onPress, true);
        window.addEventListener("keydown", onKey, true);
        return () => {
            window.removeEventListener("pointerdown", onPress, true);
            window.removeEventListener("keydown", onKey, true);
        };
    }, []);
}

/**
 * Deleting and splitting pages and deleting counts move their notes in the same write, wherever it
 * comes from (the timeline, an import, an agent): the notes are read again after each
 */
function useRefreshOnPageEdits() {
    const { pages, beats } = useTimingObjects();
    const key = useMemo(
        () =>
            `${pages.map((p) => p.id).join()}|${beats.length}|${beats[beats.length - 1]?.id}`,
        [pages, beats],
    );
    const read = useRef(key);
    useEffect(() => {
        if (read.current === key) return;
        read.current = key;
        void queryClient.invalidateQueries({ queryKey: stickyNoteKeys.all() });
    }, [key]);
}

const NoteText = memo(function NoteText({ html }: { html: string }) {
    const safe = useMemo(() => ({ __html: safeNoteHtml(html) }), [html]);
    return <div className={NOTE_TEXT_CLASS} dangerouslySetInnerHTML={safe} />;
});

/** When and on which note the last press was, for a double press */
let lastPress: { id: NoteId; at: number } | null = null;

function NoteOnField({
    id,
    note,
    view,
    field,
    commands,
    canEdit,
    selected,
    editing,
}: {
    id: NoteId;
    note: NoteContent;
    view: FieldViewState;
    field: FieldProperties;
    commands: NoteCommands;
    canEdit: boolean;
    selected: boolean;
    editing: boolean;
}) {
    const marchers = useSelectedMarchers();
    const pps = field.pixelsPerStep;
    const { left, top } = noteRect(view, field, note);
    const paint = NOTE_PAINT[note.color];
    // Edge and handles stay as thick on screen at any zoom
    const px = 1 / view.zoom;

    const pressNote = (event: ReactPointerEvent) => {
        // Right and middle drags pan the view, over a note too
        if (!canEdit || editing || event.button !== 0 || event.ctrlKey) return;
        event.preventDefault();
        if (document.activeElement instanceof HTMLElement)
            document.activeElement.blur();
        if ((marchers?.selectedMarchers.length ?? 0) > 0)
            marchers?.setSelectedMarchers([]);
        commands.finish();
        commands.select(id);
        followPress(event, {
            move: (dx, dy) => {
                const along = fieldDirection(view, dx, dy);
                const scale = view.zoom * pps;
                const { x, y, width, height } = keptOnField(field, {
                    ...note,
                    x: note.x + along.x / scale,
                    y: note.y - along.y / scale,
                });
                useStickyNotesStore.setState({
                    moving: { x, y, width, height },
                });
            },
            end: (dragged, cancelled) => {
                const { moving } = useStickyNotesStore.getState();
                if (dragged && moving && !cancelled)
                    latest.current.moveTo(moving);
                useStickyNotesStore.setState({ moving: null });
                if (dragged || cancelled) {
                    lastPress = null;
                    return;
                }
                const now = performance.now();
                if (
                    lastPress?.id === id &&
                    now - lastPress.at < DOUBLE_PRESS_MS
                ) {
                    lastPress = null;
                    commands.editText(id);
                } else lastPress = { id, at: now };
            },
        });
    };
    // The commands as they are when a drag ends, after the press picked this note
    const latest = useRef(commands);
    latest.current = commands;

    const pressEdge = (event: ReactPointerEvent) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const widened = (dx: number) =>
            clampNoteWidth(note.width + dx / (view.zoom * pps));
        followPress(event, {
            move: (dx) =>
                useStickyNotesStore.setState({
                    moving: resizedFromTopLeft(
                        {
                            x: note.x,
                            y: note.y,
                            width: note.width,
                            height: note.height,
                        },
                        { width: widened(dx), height: note.height },
                        turnOf(view),
                    ),
                }),
            end: (dragged, cancelled) => {
                const { moving } = useStickyNotesStore.getState();
                if (dragged && moving && !cancelled)
                    latest.current.change({ width: moving.width });
                useStickyNotesStore.setState({ moving: null });
            },
        });
    };

    return (
        <div
            data-testid="stickyNote"
            data-note-id={id}
            data-field-note=""
            {...(editing
                ? // Its text takes every press and the wheel, as any text box does
                  { "data-field-control": "", [NOTE_UI_ATTRIBUTE]: "" }
                : selected
                  ? { [NOTE_UI_ATTRIBUTE]: "" }
                  : {})}
            onPointerDown={pressNote}
            onContextMenu={(e) => {
                if (!editing) e.preventDefault();
            }}
            className={clsx(
                "absolute touch-none",
                canEdit ? "pointer-events-auto" : "pointer-events-none",
                editing ? "cursor-text" : "cursor-move",
                // Over its bar's shadow, which would gray its paper; the bar is over the other notes
                selected && "z-[2]",
            )}
            style={{
                left,
                top,
                width: note.width * pps,
                transform: `scale(${view.zoom})`,
                transformOrigin: "0 0",
                background: paint.paper,
                borderRadius: 0.35 * pps,
                boxShadow: `0 0 0 ${px}px ${paint.edge}, 0 ${2 * px}px ${6 * px}px rgb(0 0 0 / 0.22)`,
                ...noteTextStyle(note.textSize, pps),
                ...(selected
                    ? {
                          outline: `${2 * px}px solid var(--color-accent)`,
                          outlineOffset: px,
                      }
                    : {}),
            }}
        >
            {editing ? (
                <NoteTextEditor text={note.text} pixelsPerStep={pps} />
            ) : (
                <NoteText html={note.text} />
            )}
            {selected && canEdit && (
                <span
                    aria-hidden
                    data-testid="stickyNoteWidth"
                    onPointerDown={pressEdge}
                    // 12 px to hit, 24 px for a finger, at any zoom
                    className="absolute inset-y-0 cursor-ew-resize touch-none"
                    style={{ right: -9 * px, width: 14 * px }}
                >
                    <span
                        className="bg-accent absolute top-1/2 -translate-y-1/2 rounded-full"
                        style={{
                            right: 5 * px,
                            width: 4 * px,
                            height: 18 * px,
                        }}
                    />
                </span>
            )}
        </div>
    );
}

/** The Sticky note tool: the next press on the field starts a note, its top left at the pointer */
function PlaceNote({
    field,
    commands,
}: {
    field: FieldProperties;
    commands: NoteCommands;
}) {
    const { t } = useTranslate();
    const { beats } = useTimingObjects();
    const moment = useNoteMoment();
    const marchers = useSelectedMarchers();
    const root = useRef<HTMLDivElement>(null);
    /** The width being drawn, on the element */
    const [drawn, setDrawn] = useState<{
        left: number;
        top: number;
        width: number;
    } | null>(null);
    const onPress = (event: ReactPointerEvent) => {
        const rect = root.current?.getBoundingClientRect();
        if (event.button !== 0 || event.ctrlKey || !rect) return;
        event.preventDefault();
        const view = useFieldViewStore.getState();
        const scale = view.zoom * field.pixelsPerStep;
        const at = {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
        };
        let width = NEW_NOTE_WIDTH;
        followPress(event, {
            move: (dx) => {
                width = clampNoteWidth(dx / scale);
                setDrawn({ left: at.x, top: at.y, width: width * scale });
            },
            end: (_dragged, cancelled) => {
                setDrawn(null);
                if (cancelled) return;
                const height = measuredNoteHeight(
                    "",
                    width,
                    "medium",
                    field.pixelsPerStep,
                );
                const middle = elementToField(
                    view,
                    at.x + (width * scale) / 2,
                    at.y + (height * scale) / 2,
                );
                if ((marchers?.selectedMarchers.length ?? 0) > 0)
                    marchers?.setSelectedMarchers([]);
                commands.begin(
                    keptOnField(field, {
                        ...fieldToSteps(field, middle),
                        width,
                        height,
                        text: "",
                        textSize: "medium",
                        color: "yellow",
                        // Most notes are about one count (owner, 2026-12-25)
                        when: {
                            kind: "count",
                            beatId: noteBeatId(beats, moment.pausedBeat ?? 0),
                        },
                    }),
                );
            },
        });
    };
    return (
        <div
            ref={root}
            role="presentation"
            aria-label={t("stickyNotes.tool")}
            data-testid="stickyNotePlace"
            data-field-note=""
            {...{ [NOTE_UI_ATTRIBUTE]: "" }}
            onPointerDown={onPress}
            className="pointer-events-auto absolute inset-0 cursor-crosshair touch-none"
        >
            {drawn && (
                <span
                    className="border-accent absolute border-2"
                    style={{
                        ...drawn,
                        height:
                            NOTE_TEXT_STEPS.medium *
                            1.8 *
                            field.pixelsPerStep *
                            useFieldViewStore.getState().zoom,
                    }}
                />
            )}
        </div>
    );
}
