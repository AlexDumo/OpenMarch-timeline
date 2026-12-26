/**
 * The Sticky notes lane (ADR 0029): when each of the show's notes on the field shows. In the show
 * while it has notes.
 *
 * - A note on a run of pages is a bar over them, a note for the whole show a bar over all of it, and
 *   a note for one count a square mark there. Each has the note's color and first words.
 * - A click selects the note, moving the playhead to where it shows if it doesn't already.
 * - Drag a mark to another count (pulled as a cue is; Alt drags free), a bar to other pages, or a
 *   bar's end to another page. Each drag is one undo step.
 * - A press on empty lane space is the timeline's, as on the cue lanes.
 */
import {
    useMemo,
    useRef,
    useState,
    type PointerEvent as ReactPointerEvent,
} from "react";
import { EyeSlashIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import clsx from "clsx";
import { Tip } from "@/components/ui/Tip";
import {
    LANE_LABEL_STICKY_CLASS,
    type TimelineBandGeometry,
} from "@/components/timeline/TimelineBand";
import { isPageSnapDisabled } from "@/components/timeline/TimelineGeometry";
import { snapEdgeBeat } from "@/components/timeline/timelineEdgeSnap";
import { fingerDragSlop } from "@/components/timeline/timelineGestures";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { editStickyNotesMutationOptions } from "@/hooks/queries/useStickyNotes";
import { runAction } from "@/shortcuts/registry";
import {
    NOTE_INK,
    NOTE_PAINT,
    noteBars,
    pageByEdge,
    sameMoment,
    type NoteBar,
    type NoteWhen,
    type StickyNote,
} from "@/stickyNotes/noteModel";
import { setStickyNotesShown } from "@/stickyNotes/stickyNotesShown";
import { useStickyNotesStore } from "@/stickyNotes/stickyNotesStore";
import { useStickyNotes } from "@/stickyNotes/useNoteCommands";
import {
    noteBeatId,
    useNoteOrder,
    useNotePages,
} from "@/stickyNotes/useNoteMoment";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { createTimelineBeatAxis } from "@/timeline/timelineViewModel";
import { useLaneShown } from "@/timeline/timelineLanes";
import { DRAG_SLOP_PX, HEADER, PAD, ROW } from "./cueLaneParts";
import { useLaneNameMenu } from "./LanesMenu";
import { useLaneBeats } from "./useLaneBeats";

/** A count's mark is this wide */
const MARK_PX = 16;
/** A bar's end takes a drag this far in */
const EDGE_PX = 8;

type Beats = readonly { id: number; duration: number; position: number }[];
type DragPart = "body" | "start" | "end";

/** The first words of a note */
const wordsOf = (html: string): string =>
    new DOMParser()
        .parseFromString(
            html.replace(/<(br|\/p|\/li)[^>]*>/g, " $&"),
            "text/html",
        )
        .body.textContent?.replace(/\s+/g, " ")
        .trim() ?? "";

/** The lane's place among the timeline's lanes: its height while it shows, and how it draws */
export function useNotesLaneParts(beats: Beats | undefined) {
    const shown = useLaneShown("notes");
    const notes = useStickyNotes();
    const [rows, setRows] = useState(1);
    return useMemo(
        () => ({
            height: shown && beats ? HEADER + rows * ROW + PAD : 0,
            render: (geometry: TimelineBandGeometry) =>
                shown && beats ? (
                    <NotesLaneView
                        geometry={geometry}
                        notes={notes}
                        beats={beats}
                        rows={rows}
                        setRows={setRows}
                    />
                ) : null,
        }),
        [shown, notes, beats, rows],
    );
}

function NotesLaneView({
    geometry,
    notes,
    beats: storedBeats,
    rows,
    setRows,
}: {
    geometry: TimelineBandGeometry;
    notes: readonly StickyNote[];
    beats: Beats;
    rows: number;
    setRows: (rows: number) => void;
}) {
    const { t } = useTranslate();
    const beats = useLaneBeats(storedBeats, geometry.beatCount);
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    const { mutate } = useMutation(
        editStickyNotesMutationOptions(useQueryClient()),
    );
    const order = useNoteOrder();
    const pages = useNotePages();
    const nameMenu = useLaneNameMenu("notes");
    const [drag, setDrag] = useState<{ id: number; when: NoteWhen } | null>(
        null,
    );
    const ppb = geometry.pixelsPerBeat;
    const axis = useMemo(() => createTimelineBeatAxis(beats), [beats]);
    const beatOrder = useMemo(
        () => ({
            ...order,
            beatIndex: new Map(beats.map((b, i) => [b.id, i])),
        }),
        [order, beats],
    );
    const bars = useMemo(
        () =>
            noteBars({
                notes: drag
                    ? notes.map((n) =>
                          n.id === drag.id ? { ...n, when: drag.when } : n,
                      )
                    : notes,
                pages,
                order: beatOrder,
                showEnd: Math.max(
                    pages[pages.length - 1]?.end ?? 0,
                    storedBeats.length - 1,
                ),
                markBeats: (MARK_PX + 4) / ppb,
            }),
        [notes, drag, pages, beatOrder, storedBeats, ppb],
    );
    // The timeline makes room for as many rows as they pack into
    const needed = Math.max(1, ...bars.map((b) => b.row + 1));
    if (needed !== rows) queueMicrotask(() => setRows(needed));

    /** Selects a note, and moves the playhead to where it shows */
    const pick = (note: StickyNote) => {
        setStickyNotesShown(true);
        useStickyNotesStore.setState({
            selected: note.id,
            editing: false,
            live: null,
            moving: null,
        });
        if (note.when.kind === "show") return;
        const { playheadBeat, seek } = useTimelineSelectionStore.getState();
        const at = Math.round(playheadBeat);
        if (note.when.kind === "count") {
            const beat = beatOrder.beatIndex.get(note.when.beatId);
            if (beat !== undefined && sameMoment(at) !== sameMoment(beat))
                seek(sameMoment(beat));
            return;
        }
        const { firstPageId, lastPageId } = note.when;
        const first = pages.find((p) => p.id === firstPageId);
        const last = pages.find((p) => p.id === lastPageId);
        if (first && last && !(at > first.start && at <= last.end))
            seek(first.end);
    };

    const press = (
        event: ReactPointerEvent<HTMLElement>,
        bar: NoteBar,
        part: DragPart,
    ) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        const { note, from, to } = bar;
        const { when } = note;
        const { pointerId, clientX } = event;
        const slop = fingerDragSlop(event.pointerType, DRAG_SLOP_PX);
        const playheadBeat = axis.toView(
            useTimelineSelectionStore.getState().playheadBeat,
        );
        let dragging = false;
        let landed: NoteWhen = when;
        const landAt = (e: PointerEvent): NoteWhen => {
            const start = axis.toView(part === "end" ? to : from);
            const beat = start + (e.clientX - clientX) / ppb;
            if (when.kind === "count") {
                const view = snapEdgeBeat({
                    beat,
                    pageBeats: geometry.pageBeats ?? geometry.snapBeats,
                    downbeats: geometry.downbeats ?? [],
                    playheadBeat,
                    pixelsPerBeat: ppb,
                    snapDisabled: isPageSnapDisabled(e),
                    from: start,
                });
                const index = Math.min(
                    beats.length - 1,
                    Math.max(0, Math.round(axis.toSpec(view))),
                );
                return { kind: "count", beatId: noteBeatId(beats, index) };
            }
            if (when.kind !== "pages") return when;
            const spec = axis.toSpec(Math.max(0, beat));
            const index = (id: number) => pages.findIndex((p) => p.id === id);
            const first = index(when.firstPageId);
            const last = index(when.lastPageId);
            const near = pageByEdge(
                pages,
                spec,
                part === "end" ? "end" : "start",
            );
            if (!near) return when;
            const at = index(near.id);
            if (part === "start")
                return {
                    ...when,
                    firstPageId: pages[Math.min(at, last)]!.id,
                };
            if (part === "end")
                return { ...when, lastPageId: pages[Math.max(at, first)]!.id };
            const moved = Math.min(at, pages.length - 1 - (last - first));
            return {
                kind: "pages",
                firstPageId: pages[moved]!.id,
                lastPageId: pages[moved + last - first]!.id,
            };
        };
        const onMove = (e: PointerEvent) => {
            if (e.pointerId !== pointerId || isPlaying) return;
            if (!dragging && Math.abs(e.clientX - clientX) < slop) return;
            dragging = true;
            landed = landAt(e);
            setDrag({ id: note.id, when: landed });
        };
        const done = (commit: boolean) => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onCancel);
            window.removeEventListener("keydown", onKey, true);
            if (commit && !isPlaying) {
                // A selected note stays in view where it's dropped
                const { selected } = useStickyNotesStore.getState();
                if (!dragging) pick(note);
                else if (selected === note.id) pick({ ...note, when: landed });
            }
            const same = JSON.stringify(landed) === JSON.stringify(when);
            if (commit && dragging && !same)
                // Held as dropped until the notes have it
                mutate(
                    { kind: "update", id: note.id, change: { when: landed } },
                    { onSettled: () => setDrag(null) },
                );
            else setDrag(null);
        };
        const onUp = (e: PointerEvent) => {
            if (e.pointerId === pointerId) done(true);
        };
        const onCancel = (e: PointerEvent) => {
            if (e.pointerId === pointerId) done(false);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            done(false);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onCancel);
        window.addEventListener("keydown", onKey, true);
    };

    return (
        <div
            data-testid="notes-lane"
            className="border-stroke absolute left-0 border-t"
            style={{
                top: geometry.top,
                width: geometry.width,
                height: HEADER + rows * ROW + PAD,
            }}
        >
            <div
                data-testid="notes-lane-header"
                onPointerDown={(e) => e.stopPropagation()}
                onContextMenu={nameMenu.onContextMenu}
                className={clsx(
                    "text-micro text-text-subtitle z-10 flex w-fit items-center gap-4 px-4",
                    LANE_LABEL_STICKY_CLASS,
                )}
                style={{ height: HEADER }}
            >
                {nameMenu.menu}
                <span className="text-text pl-4 font-medium">
                    {t("stickyNotes.lane")}
                </span>
                <button
                    type="button"
                    data-testid="notes-lane-hide"
                    aria-label={t("cues.lane.hide")}
                    title={t("cues.lane.hide")}
                    className="hover:text-text touch:before:absolute touch:before:-inset-14 touch:before:content-[''] relative flex size-16 items-center justify-center rounded-full"
                    onClick={() => runAction("toggleNotesLane")}
                >
                    <EyeSlashIcon size={12} />
                </button>
            </div>
            <div className="relative" style={{ height: rows * ROW }}>
                {bars.map((bar) => (
                    <NoteBarView
                        key={bar.note.id}
                        bar={bar}
                        left={axis.toView(bar.from) * ppb}
                        right={axis.toView(bar.to) * ppb}
                        dragging={drag?.id === bar.note.id}
                        locked={isPlaying}
                        onPress={(e, part) => press(e, bar, part)}
                    />
                ))}
            </div>
        </div>
    );
}

function NoteBarView({
    bar: { note, row },
    left,
    right,
    dragging,
    locked,
    onPress,
}: {
    bar: NoteBar;
    left: number;
    right: number;
    dragging: boolean;
    locked: boolean;
    onPress: (e: ReactPointerEvent<HTMLElement>, part: DragPart) => void;
}) {
    const selected = useStickyNotesStore((s) => s.selected === note.id);
    const words = useMemo(() => wordsOf(note.text), [note.text]);
    const { paper, edge } = NOTE_PAINT[note.color];
    const root = useRef<HTMLDivElement>(null);
    const mark = note.when.kind === "count";
    const movable = note.when.kind !== "show" && !locked;
    return (
        <Tip label={words} side="top" disabled={dragging}>
            <div
                ref={root}
                data-testid="notes-lane-bar"
                data-note-id={note.id}
                data-when={note.when.kind}
                data-timeline-interactive=""
                onPointerDown={(e) => onPress(e, "body")}
                onDoubleClick={(e) => e.stopPropagation()}
                className={clsx(
                    "text-micro rounded-4 absolute flex touch-none items-center overflow-clip border leading-none font-medium whitespace-nowrap",
                    movable ? "cursor-grab" : "cursor-pointer",
                    selected && "ring-accent ring-2",
                    dragging && "z-[6] cursor-grabbing shadow-lg",
                )}
                style={{
                    left: mark ? left - MARK_PX / 2 : left,
                    width: mark ? MARK_PX : Math.max(right - left - 1, 8),
                    top: row * ROW + 2,
                    height: mark ? MARK_PX : ROW - 4,
                    background: paper,
                    borderColor: edge,
                    color: NOTE_INK,
                }}
            >
                {!mark && (
                    <span
                        className={clsx(
                            "min-w-0 truncate px-6",
                            LANE_LABEL_STICKY_CLASS,
                        )}
                    >
                        {words}
                    </span>
                )}
                {note.when.kind === "pages" &&
                    movable &&
                    (["start", "end"] as const).map((part) => (
                        <span
                            key={part}
                            data-testid={`notes-lane-${part}`}
                            onPointerDown={(e) => onPress(e, part)}
                            className={clsx(
                                "absolute inset-y-0 cursor-ew-resize",
                                part === "start" ? "left-0" : "right-0",
                            )}
                            style={{ width: EDGE_PX }}
                        />
                    ))}
            </div>
        </Tip>
    );
}
